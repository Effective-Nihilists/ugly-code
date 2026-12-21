import { expect, test, type Page } from '@playwright/test';
import { scriptedSocket } from './helpers/scriptedSocket';
import { expectSessionLayout } from './helpers/sessionLayout';

// The collapsed tray floats with the header. Opening it pushes the list down.
const COMMENT = {
  absPath: '/w/app/server/rooms.ts',
  repo: '/w/app',
  relPath: 'server/rooms.ts',
  line: 44,
  endLine: 44,
  opener: '//',
  body: 'Why a Map here and not the DB?',
  rawLines: ['// @ai Why a Map here and not the DB?'],
  origin: { kind: 'uncommitted' },
  byAgent: false,
  insertedHere: false,
  inSessionChange: false,
};

async function install(page: Page): Promise<void> {
  await page.addInitScript((comment) => {
    const w = window as unknown as Record<string, unknown>;
    w['__AUTH_TOKEN__'] =
      'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
    const task = (): {
      id: string;
      status: string;
      entry: string;
      kind: string;
    }[] => {
      const raw = sessionStorage.getItem('tasks');
      return raw === null ? [] : JSON.parse(raw);
    };
    w['UglyNative'] = {
      platform: 'desktop',
      subscribe: () => () => undefined,
      invoke: (
        channel: string,
        payload: { id?: string; method?: string; payload?: unknown },
      ) => {
        // No harness-lsp task in this canned host: its calls fail, as on an older Studio.
        if (channel === 'task.call' && payload.id === 'harness-lsp')
          return Promise.reject(new Error('unknown task: harness-lsp'));
        if (channel === 'permissions.query')
          return Promise.resolve({
            granted: { fs: 'granted', process: 'granted', terminal: 'granted' },
          });
        // Studio's view of Claude Code, in the shape claudeCliDetect.ts checks.
        if (channel === 'cli.status')
          return Promise.resolve({
            home: '/Users/u',
            platform: 'darwin',
            path: '/Users/u/.local/bin/claude',
            version: '2.1.0',
            managed: false,
          });
        if (channel === 'fs.stat')
          return Promise.resolve({
            size: 1,
            isDirectory: false,
            isFile: true,
            mtimeMs: 1,
          });
        if (channel === 'task.enum')
          return Promise.resolve({
            tasks: [
              {
                id: 'harness:claude:s1',
                status: 'running',
                entry: 'x',
                kind: 'harness-proxy',
              },
              ...task(),
            ],
          });
        if (channel === 'task.start') {
          const p = payload as unknown as {
            id: string;
            entry: string;
            kind: string;
          };
          sessionStorage.setItem(
            'tasks',
            JSON.stringify(
              task().concat([
                { id: p.id, status: 'running', entry: p.entry, kind: p.kind },
              ]),
            ),
          );
          return Promise.resolve({ id: p.id });
        }
        if (channel === 'task.call' && payload.id === 'harness:claude:s1') {
          if (payload.method === 'status')
            return Promise.resolve({ state: 'idle', pending: 0 });
          if (payload.method === 'ping') return Promise.resolve({ ok: true });
          if (payload.method === 'attach')
            return Promise.resolve({
              sessionId: 's1',
              cwd: '/w/app',
              harness: 'claude',
              state: 'idle',
              items: [{ kind: 'user', id: 'u', turn: 1, text: 'Hi.' }],
              pending: [],
              streamingText: '',
              usage: {},
              slashCommands: [],
              model: 'opus',
              turn: 1,
              queued: [],
            });
        }
        if (channel === 'task.call' && payload.id === 'harness-index') {
          if (payload.method === 'aiScan')
            return Promise.resolve({
              comments: [comment],
              truncated: false,
              timedOut: false,
              scannedAt: 0,
              errors: [],
            });
          if (payload.method === 'listFavorites')
            return Promise.resolve({ ids: [] });
          if (payload.method === 'listSeen')
            return Promise.resolve({ since: 0, seen: {} });
          if (payload.method === 'repos')
            return Promise.resolve({ kind: 'single', root: '/w/app' });
          return Promise.resolve([]);
        }
        return Promise.resolve(undefined);
      },
    };
  }, COMMENT);
}

const overlap = (
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;

for (const [name, size] of [
  ['phone', { width: 390, height: 800 }],
  ['narrow desktop', { width: 800, height: 700 }],
] as const) {
  test(`the @ai pill and panel stay clear of the composer (${name})`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await scriptedSocket(page);
    await install(page);
    await page.goto(`/s/s1?cwd=${encodeURIComponent('/w/app')}`);
    const pill = page.locator('[data-id="ai-tray-pill"]');
    await expect(pill).toHaveText('1 @ai');
    const composer = page.locator('[data-id="composer"], textarea').last();
    await expect(composer).toBeVisible();
    const header = page.locator('[data-id="session-header"]');
    const list = page.locator('[data-id="chat-list"]');
    await expect(header).toHaveCSS('border-bottom-width', '0px');
    const top = async () => (await list.boundingBox())!.y;
    await expect.poll(top).toBeLessThanOrEqual((await header.boundingBox())!.y);
    const first = page.locator('[data-id="user-u"]');
    const pillBox = (await pill.boundingBox())!;
    await expect
      .poll(async () => (await first.boundingBox())!.y)
      .toBeGreaterThanOrEqual(pillBox.y + pillBox.height);
    const cb = (await composer.boundingBox())!;
    expect(overlap((await pill.boundingBox())!, cb)).toBe(false);
    // Closed, then open: the panel is in the page flow and pushes the chat down.
    await expectSessionLayout(page);
    await pill.click();
    const panel = page.locator('[data-id="ai-tray"]');
    await expect(panel).toBeVisible();
    await expect(
      page.locator('[data-id="ai-row-server/rooms.ts:44"]'),
    ).toBeVisible();
    expect(overlap((await panel.boundingBox())!, cb)).toBe(false);
    const tray = (await panel.boundingBox())!;
    expect(await top()).toBeGreaterThanOrEqual(tray.y + tray.height);
    await pill.click();
    await expect.poll(top).toBeLessThanOrEqual((await header.boundingBox())!.y);
    await expectSessionLayout(page);
  });
}
