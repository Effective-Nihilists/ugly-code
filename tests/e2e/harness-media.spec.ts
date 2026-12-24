import { readFileSync } from 'node:fs';
import { triangle } from '../fixtures/ugm';
import { expect, test, type Page } from '@playwright/test';
import { expectClean } from 'ugly-app/playwright';

// Images, video and audio in the Code tab, against a scripted UglyNative. Bytes ride as
// latin1 strings, like the real fs.readFileBytes.
const SID = 'media-1';
const CWD = '/w';
const TASK = `harness:claude:${SID}`;

const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const bin = (b: Buffer): string => b.toString('latin1');
const wav = Buffer.alloc(44 + 800);
wav.write('RIFF', 0);
wav.writeUInt32LE(36 + 800, 4);
wav.write('WAVEfmt ', 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(8000, 24);
wav.writeUInt32LE(16000, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write('data', 36);
wav.writeUInt32LE(800, 40);
// Four seconds of silent, solid blue VP8 for testing position handoff.
const clip = readFileSync('tests/fixtures/preview.webm');

const PNG = `${CWD}/app/pic.png`;
const VIDEO = `${CWD}/app/clip.webm`;
const WAV = `${CWD}/app/tone.wav`;
const SVG = `${CWD}/app/icon.svg`;
const BIG = `${CWD}/app/huge.png`;
const UGM = CWD + '/app/model.ugm';
const PATHS = [PNG, VIDEO, WAV, SVG, BIG, UGM];

const SNAPSHOT = {
  sessionId: SID,
  cwd: CWD,
  harness: 'claude',
  state: 'idle',
  items: [
    { kind: 'user', id: 'u1', turn: 1, text: 'Make the media.' },
    ...PATHS.map((p, i) => ({
      kind: 'tool',
      id: `t${i}`,
      turn: 1,
      name: 'Write',
      input: { file_path: p },
      status: 'done',
      paths: [p],
    })),
    { kind: 'assistant', id: 'a1', turn: 1, text: 'Done.' },
    { kind: 'turnEnd', id: 'e1', turn: 1, summary: 'wrote.', paths: PATHS },
  ],
  pending: [],
  streamingText: '',
  usage: {},
  slashCommands: [],
  model: 'opus',
  turn: 1,
  queued: [],
};

const FILES: Record<string, string> = {
  [PNG]: bin(Buffer.from(PNG_B64, 'base64')),
  [VIDEO]: bin(clip),
  [WAV]: bin(wav),
  [SVG]:
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#c33"/></svg>',
  [BIG]: 'x',
  [UGM]: bin(Buffer.from(triangle(2, Buffer.from(PNG_B64, 'base64')))),
};
// huge.png reports 21 MB without holding it.
const SIZES: Record<string, number> = { [BIG]: 21 * 1024 * 1024 };

async function install(page: Page): Promise<void> {
  await page.addInitScript(
    ([snapshot, taskId, files, sizes]) => {
      const w = window as unknown as Record<string, unknown>;
      w['__AUTH_TOKEN__'] =
        'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
      const calls: { channel: string; payload: unknown }[] = [];
      w['__nativeCalls'] = calls;
      const started = (): {
        id: string;
        status: string;
        entry: string;
        kind: string;
      }[] => {
        const raw = sessionStorage.getItem('tasks');
        return raw === null ? [] : JSON.parse(raw);
      };
      const fileMap = files as Record<string, string>;
      const sizeMap = sizes as Record<string, number>;
      w['UglyNative'] = {
        platform: 'desktop',
        subscribe: () => () => undefined,
        invoke: (
          channel: string,
          payload: {
            id?: string;
            method?: string;
            path?: string;
            payload?: { cwd?: string };
          },
        ) => {
          calls.push({ channel, payload });
          // No harness-lsp task in this canned host: its calls fail, as on an older Studio.
          if (channel === 'task.call' && payload.id === 'harness-lsp')
            return Promise.reject(new Error('unknown task: harness-lsp'));
          if (channel === 'permissions.query')
            return Promise.resolve({
              granted: {
                fs: 'granted',
                process: 'granted',
                terminal: 'granted',
              },
            });
          if (channel === 'fs.readFileBytes') {
            const p = payload.path ?? '';
            return p in fileMap
              ? Promise.resolve({ data: fileMap[p] })
              : Promise.reject(new Error('ENOENT'));
          }
          if (channel === 'fs.realpath')
            return Promise.resolve({ path: payload.path });
          if (channel === 'fs.stat') {
            const p = payload.path ?? '';
            // Unknown paths (the claude binary lookup) exist as small files.
            return Promise.resolve({
              size: sizeMap[p] ?? (p in fileMap ? fileMap[p].length : 1),
              isDirectory: false,
              isFile: true,
              mtimeMs: Number(sessionStorage.getItem('mtime') ?? '1'),
            });
          }
          if (channel === 'fs.readdir') return Promise.resolve({ entries: [] });
          if (channel === 'task.enum')
            return Promise.resolve({ tasks: started() });
          if (channel === 'task.start') {
            const p = payload as unknown as {
              id: string;
              entry: string;
              kind: string;
            };
            const all = started().filter((t) => t.id !== p.id);
            all.push({
              id: p.id,
              status: 'running',
              entry: p.entry,
              kind: p.kind,
            });
            sessionStorage.setItem('tasks', JSON.stringify(all));
            return Promise.resolve({ id: p.id });
          }
          if (channel === 'task.call' && payload.id === taskId) {
            if (payload.method === 'status')
              return Promise.resolve({ state: 'idle', pending: 0 });
            if (payload.method === 'attach') return Promise.resolve(snapshot);
            if (payload.method === 'recoveries') return Promise.resolve([]);
          }
          if (channel === 'task.call' && payload.id === 'harness-index')
            return Promise.resolve(
              payload.method === 'repos'
                ? { kind: 'none', partial: false, repos: [] }
                : [],
            );
          return Promise.resolve(undefined);
        },
      };
    },
    [SNAPSHOT, TASK, FILES, SIZES] as const,
  );
}

const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 800 },
];

for (const vp of VIEWPORTS) {
  test.describe(vp.name, () => {
    test.beforeEach(async ({ page }) => {
      await install(page);
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
      // The first load can reload once while Vite settles; click until the list shows.
      await expect(async () => {
        await page.getByText('Code', { exact: true }).first().click();
        await expect(page.locator('[data-id="code-files"]')).toBeVisible({
          timeout: 3000,
        });
      }).toPass();
    });

    async function open(page: Page, path: string): Promise<void> {
      const toggle = page.locator('[data-id="code-files-toggle"]');
      if (await toggle.isVisible()) await toggle.click();
      await page.locator(`[data-id="code-file-${path}"]`).click();
    }

    test('UGM viewer inspects the embedded mesh and supports camera controls', async ({
      page,
    }) => {
      await open(page, UGM);
      await expect(page.locator('[data-id="ugm-stats"]')).toContainText(
        'Textured',
      );
      const viewer = page.locator('[data-id="ugm-viewer"]');
      if (
        await page.evaluate(
          async () => !!(await navigator.gpu?.requestAdapter()),
        )
      ) {
        await page.locator('[data-id="ugm-in"]').click({ timeout: 6000 });
        await page.locator('[data-id="ugm-canvas"]').press('ArrowLeft');
        await page.locator('[data-id="ugm-reset"]').click();
      } else await expect(viewer).toContainText('WebGPU is unavailable');
      await page.locator('[data-id="ugm-texture-0"]').click();
      await expect(page.locator('[data-id="ugm-map"]')).toHaveJSProperty(
        'naturalWidth',
        1,
      );
      await page.locator('[data-id="ugm-level-0"]').click();
      await expect(page.locator('[data-id="ugm-stats"]')).toContainText(
        'Textured',
      );
    });

    test('an image, a video and a sound each show', async ({ page }) => {
      await open(page, PNG);
      const img = page.locator('[data-id="code-media-image"]');
      await expect(img).toBeVisible();
      await expect(img).toHaveJSProperty('complete', true);
      await expect
        .poll(() => img.evaluate((e: HTMLImageElement) => e.naturalWidth))
        .toBe(1);
      await open(page, VIDEO);
      await expect(page.locator('[data-id="code-media-video"]')).toBeVisible();
      const inline = page.locator('[data-id="code-media-video"]');
      const canPlay = await inline.evaluate(
        (el: HTMLVideoElement) => !!el.canPlayType('video/webm; codecs="vp8"'),
      );
      if (canPlay) {
        await expect
          .poll(() => inline.evaluate((el: HTMLVideoElement) => el.readyState))
          .toBeGreaterThan(0);
        await inline.evaluate((el: HTMLVideoElement) => {
          el.currentTime = 1.5;
        });
      }
      await page.locator('[data-id="video-expand"]').click();
      await expect(page.locator('[data-id="media-popup"] video')).toBeVisible();
      const large = page.locator('[data-id="media-popup"] video');
      if (canPlay) {
        await expect
          .poll(() => large.evaluate((el: HTMLVideoElement) => el.readyState))
          .toBeGreaterThan(0);
        await expect
          .poll(() => large.evaluate((el: HTMLVideoElement) => el.currentTime))
          .toBeCloseTo(1.5, 1);
        await large.evaluate((el: HTMLVideoElement) => {
          el.currentTime = 0;
        });
      }
      await page.locator('[data-id="media-close"]').click();
      if (canPlay)
        await expect
          .poll(() => inline.evaluate((el: HTMLVideoElement) => el.currentTime))
          .toBeCloseTo(0, 1);
      await open(page, WAV);
      await expect(page.locator('[data-id="code-media-audio"]')).toBeVisible();
      await expectClean(page);
    });

    test('svg shows as an image with a Source view', async ({ page }) => {
      await open(page, SVG);
      await expect(page.locator('[data-id="code-media-image"]')).toBeVisible();
      await page.locator('[data-id="code-mode-read"]').click();
      await expect(page.locator('[data-id="code-editor"]')).toContainText(
        '<svg',
      );
      await expect(page.locator('[data-id="code-media-image"]')).toHaveCount(0);
      await page.locator('[data-id="code-mode-preview"]').click();
      await expect(page.locator('[data-id="code-media-image"]')).toBeVisible();
    });

    test('a file over the cap says so and offers Open in Studio', async ({
      page,
    }) => {
      await open(page, BIG);
      await expect(page.locator('[data-id="code-media-big"]')).toContainText(
        'It is over 20 MB.',
      );
      await expect(
        page.locator('[data-id="code-media-open-in-studio"]'),
      ).toBeVisible();
      await expect(page.locator('[data-id="code-media-image"]')).toHaveCount(0);
    });
  });
}
