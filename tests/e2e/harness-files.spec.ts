import { scriptedSocket } from './helpers/scriptedSocket';
import { expect, test, type Page } from '@playwright/test';
import { expectClean } from 'ugly-app/playwright';

// Files and Changes for a session started in a folder of repos (cwd /w is not a repo;
// /w/app and /w/lib are), against a scripted UglyNative. Files open in the editor
// popup; HTML renders, JSON shows a tree; the rail keeps each file on one line; and
// Changes picks a repo.
const SID = 'files-1';
const CWD = '/w';
const TASK = `harness:claude:${SID}`;
const SHOTS = process.env['HARNESS_SHOTS'] ?? '';

const COMMAND = CWD + '/app/Fold 1080p.command';
const LONG = `${CWD}/lib/src/a-very-long-file-name-that-would-wrap-across-lines-in-the-rail.ts`;
const OUTSIDE = '/private/tmp/scratch/canvas/project/AiMoments.dc.html';
const SPEC = `${CWD}/app/docs/spec.md`;
const DIAGRAMS = `${CWD}/app/docs/diagrams.md`;
const PATHS = [
  DIAGRAMS,
  `${CWD}/app/docs/img/logo.svg`,
  SPEC,
  `${CWD}/app/server/a.ts`,
  `${CWD}/app/page.html`,
  `${CWD}/app/data.json`,
  `${CWD}/app/bad.json`,
  LONG,
  OUTSIDE,
];

const SNAPSHOT = {
  sessionId: SID,
  cwd: CWD,
  harness: 'claude',
  state: 'idle',
  items: [
    {
      kind: 'user',
      id: 'u1',
      turn: 1,
      text: 'Make the page and the data file.',
    },
    ...PATHS.map((p, i) => ({
      kind: 'tool',
      id: `t${i}`,
      turn: 1,
      name: 'Write',
      input: { file_path: p },
      status: 'done',
      paths: [p],
    })),
    {
      kind: 'tool',
      id: 'walk',
      turn: 1,
      status: 'done',
      paths: [],
      name: 'mcp__ugly_files__file_explain',
      input: {
        title: 'Review the page',
        steps: [
          {
            title: 'Source',
            explanation: 'The **second** line.',
            locations: [{ file: 'app/long.ts', startLine: 60, endLine: 62 }],
          },
          {
            title: 'Illustration',
            explanation: 'A circle.',
            locations: [{ file: 'app/circle.svg', type: 'image' }],
          },
          {
            title: 'Interactive page',
            explanation: 'The rendered heading.',
            locations: [{ file: 'app/page.html', type: 'html' }],
          },
        ],
      },
    },
    {
      kind: 'assistant',
      id: 'a1',
      turn: 1,
      text: `Done. [Settings shortcut](./app/shortcut.html) [Direct settings](./app/demo.html#settings) [Launch benchmark](<${COMMAND}>)\n\n\uE200visualize\uE202{"path":"${CWD}/app/page.html","mode":"wide"}\uE201`,
    },
    {
      kind: 'turnEnd',
      id: 'e1',
      turn: 1,
      summary: 'wrote files.',
      paths: PATHS,
    },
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
  [`${CWD}/app/circle.svg`]:
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><circle cx="50" cy="50" r="30"/></svg>',
  [`${CWD}/app/long.ts`]: Array.from(
    { length: 200 },
    (_, i) => '// line ' + String(i + 1),
  ).join('\n'),
  [`${CWD}/app/shortcut.html`]: `<!doctype html><script>location.replace('demo.html#settings')</script>`,
  [`${CWD}/app/demo.html`]: `<!doctype html><h1></h1><script>
  localStorage.setItem('example','ready');
  document.querySelector('h1').textContent=location.hash+' '+localStorage.getItem('example');
  </script><a href="./page.html">Next page</a>`,
  [COMMAND]: '#!/bin/zsh\necho test\n',
  [`${CWD}/app/server/a.ts`]: 'export const a = 1;\n',
  [`${CWD}/app/page.html`]:
    '<!doctype html><html><head><script src="./support.js"></script></head><body><h1 id="t">Static title</h1><script>document.getElementById("t").textContent = window.fromSupport;</script></body></html>\n',
  [`${CWD}/app/support.js`]:
    'window.fromSupport = "Rendered with support.js";\n',
  [`${CWD}/app/data.json`]: JSON.stringify(
    {
      name: 'ugly',
      version: 3,
      private: true,
      tags: ['a', 'b'],
      nested: { deep: { deeper: null } },
    },
    null,
    2,
  ),
  [`${CWD}/app/bad.json`]: '{ "a": 1,',
  [LONG]: 'export {};\n',
  [SPEC]:
    '# Spec title\n\nSome **bold** words and a [guide](./guide.md#start).\n\n![Logo](img/logo.svg)\n\n![Parent](../img/logo.svg#icon)\n\n- one\n- two\n',
  [DIAGRAMS]:
    'Inline $x^2$\n\n```math\nx+y\n```\n\n```mermaid\nflowchart LR\nA-->B\n```\n\n<svg width="40" height="40"><circle r="10"/></svg>\n',
  [`${CWD}/app/docs/guide.md`]: '# Guide\n',
  [`${CWD}/app/docs/img/logo.svg`]:
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#c33"/></svg>',
  [`${CWD}/app/img/logo.svg`]:
    '<svg xmlns="http://www.w3.org/2000/svg" width="25" height="25"><rect id="icon" width="25" height="25"/></svg>',
  [OUTSIDE]: '<!doctype html><p>outside</p>\n',
};

const DIFFS: Record<string, string> = {
  [`${CWD}/app`]: [
    'diff --git a/page.html b/page.html',
    'new file mode 100644',
    'index 0000000..1111111',
    '--- /dev/null',
    '+++ b/page.html',
    '@@ -0,0 +1 @@',
    '+<h1>hi</h1>',
    'diff --git a/docs/spec.md b/docs/spec.md',
    '--- a/docs/spec.md',
    '+++ b/docs/spec.md',
    '@@ -1 +1 @@',
    '-# Old title',
    '+# Spec title',
    'diff --git a/docs/diagrams.md b/docs/diagrams.md',
    '--- a/docs/diagrams.md',
    '+++ b/docs/diagrams.md',
    '@@ -1 +1 @@',
    '-Old',
    '+Inline $x^2$',
    '',
  ].join('\n'),
  [`${CWD}/lib`]: [
    'diff --git a/src/x.ts b/src/x.ts',
    'index 1..2 100644',
    '--- a/src/x.ts',
    '+++ b/src/x.ts',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    '',
  ].join('\n'),
};

async function install(page: Page): Promise<void> {
  await scriptedSocket(page);
  await page.addInitScript(
    ([snapshot, taskId, files, diffs]) => {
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
      const listeners = new Set<(d: unknown) => void>();
      w['__emit'] = (e: unknown) => {
        for (const listener of listeners) listener({ event: 'proxy', data: e });
      };
      w['UglyNative'] = {
        platform: 'desktop',
        subscribe: (channel: string, cb: (d: unknown) => void) => {
          if (channel === 'task.event:' + taskId) listeners.add(cb);
          return () => listeners.delete(cb);
        },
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
          // Studio's view of Claude Code, in the shape claudeCliDetect.ts checks.
          if (channel === 'cli.status')
            return Promise.resolve({
              home: '/Users/u',
              platform: 'darwin',
              path: '/Users/u/.local/bin/claude',
              version: '2.1.0',
              managed: false,
            });
          if (channel === 'fs.stat') {
            const p = payload.path ?? '';
            // Unknown paths (the claude binary lookup) exist as small files.
            return Promise.resolve({
              size: p in fileMap ? fileMap[p].length : 1,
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
            if (payload.method === 'send')
              return Promise.resolve({ ok: true, queued: false });
            if (payload.method === 'recoveries') return Promise.resolve([]);
          }
          if (channel === 'task.call' && payload.id === 'harness-index') {
            if (payload.method === 'computer')
              return Promise.resolve({
                id: 'e2e-mac-abcd2345',
                name: 'E2E Mac',
              });
            if (payload.method === 'remoteStatus')
              return Promise.resolve({
                enabled: true,
                connected: true,
                registered: true,
                watching: 0,
              });

            if (payload.method === 'list') return Promise.resolve([]);
            if (payload.method === 'sessionWork')
              return Promise.resolve({
                files: [],
                filesOmitted: 0,
                moved: [],
                absent: [],
                absentInside: 0,
                commands: 0,
              });
            if (payload.method === 'changedSince')
              return Promise.resolve({ changes: null });
            if (payload.method === 'codeReview')
              return Promise.resolve({
                kind: 'projects',
                projects: ['/w/app', '/w/lib', '/w/keys'].map((root) => ({
                  root,
                  active: root,
                  commits: [],
                  trees: [
                    { root, label: 'main' },
                    { root: root + '-alt', label: 'alternative' },
                  ],
                })),
              });
            if (payload.method === 'repos') {
              return Promise.resolve({
                kind: 'multi',
                partial: false,
                repos: [
                  { root: '/w/app', touched: 4, dirty: 3 },
                  { root: '/w/lib', touched: 1, dirty: 1 },
                  // Dirty from other sessions only: this one never wrote there.
                  { root: '/w/keys', touched: 0, dirty: 4 },
                ],
              });
            }
            if (payload.method === 'commits') return Promise.resolve([]);
            if (payload.method === 'diff') {
              const own =
                (diffs as Record<string, string>)[payload.payload?.cwd ?? ''] ??
                '';
              // The whole repo also holds another session's edit.
              const foreign = [
                'diff --git a/not-mine.ts b/not-mine.ts',
                'index 1..2 100644',
                '--- a/not-mine.ts',
                '+++ b/not-mine.ts',
                '@@ -1 +1 @@',
                '-a',
                '+b',
                '',
              ].join('\n');
              return Promise.resolve({
                diff:
                  payload.payload?.scope?.kind === 'uncommitted'
                    ? own + foreign
                    : own,
              });
            }
            if (payload.method === 'turns') return Promise.resolve([]);
            return Promise.resolve([]);
          }
          return Promise.resolve(undefined);
        },
      };
    },
    [SNAPSHOT, TASK, FILES, DIFFS] as const,
  );
}

function callsOf(page: Page): Promise<
  {
    channel: string;
    payload: {
      path?: string;
      split?: boolean;
      method?: string;
      payload?: {
        cwd?: string;
        scope?: { kind: string; paths?: string[] };
      };
    };
  }[]
> {
  return page.evaluate(
    () => (window as unknown as { __nativeCalls: never[] }).__nativeCalls,
  );
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS !== '') await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function openFromFiles(page: Page, path: string): Promise<void> {
  if (!(await page.locator('[data-id="assets-popup"]').isVisible())) {
    await page.locator('[data-id="session-menu-open"]').click();
    await page.locator('[data-id="assets-button"]').click();
  }
  await page
    .locator(`[data-id="assets-popup"] [data-id="file-link-open-${path}"]`)
    .click();
  await expect(page.locator('[data-id="file-preview-popup"]')).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await install(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await expect(page.locator('[data-id="session-menu-open"]')).toBeVisible();
});

test('modified Markdown links distinguish Studio tabs and split panes', async ({
  page,
}) => {
  await page.locator('[data-id="session-menu-open"]').click();
  await page.locator('[data-id="assets-button"]').click();
  const link = page.locator(
    `[data-id="assets-popup"] [data-id="file-link-open-${SPEC}"]`,
  );
  const opens = async () =>
    (await callsOf(page))
      .filter((c) => c.channel === 'studio.openPath')
      .map((c) => c.payload);
  await link.click({ modifiers: ['Meta', 'Shift'] });
  await expect.poll(opens).toEqual([{ path: SPEC, split: true }]);
  // macOS turns physical Control-click into a context menu. Simulate Windows/Linux.
  await link.dispatchEvent('click', {
    button: 0,
    ctrlKey: true,
    shiftKey: true,
  });
  await link.click({ modifiers: ['Meta'] });
  await expect
    .poll(opens)
    .toEqual([
      { path: SPEC, split: true },
      { path: SPEC, split: true },
      { path: SPEC },
    ]);
  const popup = page.locator('[data-id="file-preview-popup"]');
  await expect(popup).toHaveCount(0);
  await link.click();
  await expect(popup).toBeVisible();
});

test('chat file links expose a copyable URI', async ({ page }) => {
  const link = page
    .locator('[data-id="assistant-a1"]')
    .getByRole('link', { name: 'Open ' + COMMAND });
  await expect(link).toHaveAttribute(
    'href',
    'file:///w/app/Fold%201080p.command',
  );
  await link.click({ button: 'right' });
  const popup = page.locator('[data-id="file-preview-popup"]');
  await expect(popup).toHaveCount(0);
  await link.press('Enter');
  await expect(page.locator('[data-id="file-viewer"]')).toBeVisible();
});

test('file name and path can be selected separately', async ({ page }) => {
  await openFromFiles(page, SPEC);
  const popup = page.locator('[data-id="file-preview-popup"]');
  await expect(popup.locator('.ProseMirror')).toBeVisible();
  for (const element of [
    popup.locator('h2'),
    popup.locator('[data-id="file-editor-path"] > span').first(),
  ]) {
    await page.evaluate(() => {
      window.getSelection()?.removeAllRanges();
    });
    await element.hover();
    const box = (await element.boundingBox())!;
    await page.mouse.move(box.x + 3, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 70, box.y + box.height / 2, { steps: 10 });
    await page.mouse.up();
    expect(
      await element.evaluate((el) => {
        const selection = window.getSelection();
        return selection && el.contains(selection.anchorNode)
          ? selection.toString().trim().length
          : 0;
      }),
    ).toBeGreaterThan(0);
  }
});

test('local command links preview first and reveal the file only on request', async ({
  page,
}) => {
  await page
    .locator(`[data-id="assistant-a1"] [data-id="file-link-open-${COMMAND}"]`)
    .click();
  const reveal = page.locator('[data-id="command-reveal"]');
  await expect(reveal).toBeVisible();
  const reveals = async () =>
    (await callsOf(page)).filter((c) => c.channel === 'system.revealPath');
  expect(await reveals()).toHaveLength(0);
  await reveal.click();
  expect((await reveals()).map((c) => c.payload.path)).toEqual([COMMAND]);
});

test('the files popup keeps each file on one line, tags outside files once', async ({
  page,
}) => {
  await page.locator('[data-id="session-menu-open"]').click();
  await page.locator('[data-id="assets-button"]').click();
  const rail = page.locator('[data-id="assets-popup"]');
  const row = rail.locator(`[data-id="asset-${LONG}"]`);
  await expect(row).toBeVisible();
  const h = (await row.boundingBox())!.height;
  expect(h).toBeLessThan(34);
  const out = rail.locator(`[data-id="asset-${OUTSIDE}"]`);
  await expect(out.getByText('outside repo')).toHaveCount(1);
  expect((await out.boundingBox())!.height).toBeLessThan(34);
  // Files inside one of the session's repos are not "outside repo".
  await expect(row.getByText('outside repo')).toHaveCount(0);
  await expect(rail.locator(`[data-id="file-link-${LONG}"]`)).toHaveAttribute(
    'title',
    `Open file in Ugly Code — ${LONG}`,
  );
  await expectClean(page, { allowOverlaps: true });
  await shot(page, 'files-popup');
});

test('a source file opens in an editor that saves, and asks before overwriting a disk change', async ({
  page,
}) => {
  const path = `${CWD}/app/server/a.ts`;
  await openFromFiles(page, path);
  const editor = page.locator(
    '[data-id="file-preview-popup"] [data-id="code-editor"] .cm-content',
  );
  await expect(editor).toContainText('export const a');
  await expect(page.locator('[data-id="file-editor-save"]')).toBeDisabled();
  await editor.click();
  await page.keyboard.type('// mine\n');
  await expect(page.locator('[data-id="file-editor-dirty"]')).toBeVisible();
  await shot(page, 'editor-popup');
  const writes = async (): Promise<number> =>
    (await callsOf(page)).filter((c) => c.channel === 'fs.writeFile').length;

  await page.evaluate(() => sessionStorage.setItem('mtime', '2'));
  await page.locator('[data-id="file-editor-save"]').click();
  await expect(page.locator('[data-id="code-confirm-modal"]')).toContainText(
    'changed on disk',
  );
  await page.locator('[data-id="code-confirm-cancel"]').click();
  await expect(page.locator('[data-id="code-confirm-modal"]')).toHaveCount(0);
  expect(await writes()).toBe(0);
  await expect(page.locator('[data-id="file-preview-popup"]')).toBeVisible();
  await page.locator('[data-id="file-editor-save"]').click();
  await page.locator('[data-id="code-confirm-yes"]').click();
  await expect(page.locator('[data-id="file-editor-dirty"]')).toHaveCount(0);
  expect(await writes()).toBe(1);
});

test('closing with unsaved edits asks first', async ({ page }) => {
  await openFromFiles(page, `${CWD}/app/server/a.ts`);
  await page
    .locator(
      '[data-id="file-preview-popup"] [data-id="code-editor"] .cm-content',
    )
    .click();
  await page.keyboard.type('x');
  await page
    .locator('[data-id="file-preview-popup"] [data-id="modal-close"]')
    .click();
  await expect(page.locator('[data-id="code-confirm-modal"]')).toContainText(
    'Discard',
  );
  await page.locator('[data-id="code-confirm-yes"]').click();
  await expect(page.locator('[data-id="file-preview-popup"]')).toHaveCount(0);
});

test('Codex visualization opens the interactive HTML preview', async ({
  page,
}) => {
  const message = page.locator('[data-id="assistant-a1"]');
  await expect(message).not.toContainText('"mode"');
  await message.getByText('Open visualization · page.html').click();
  await expect(
    page.frameLocator('[data-id="html-preview"]').locator('#t'),
  ).toHaveText('Rendered with support.js');
});

test('HTML renders by default with its relative script, Source shows the editor', async ({
  page,
}) => {
  await openFromFiles(page, `${CWD}/app/page.html`);
  await expect(page.locator('[data-id="file-view-preview"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const frame = page.frameLocator('[data-id="html-preview"]');
  await expect(frame.locator('#t')).toHaveText('Rendered with support.js');
  await shot(page, 'html-preview');
  await page.locator('[data-id="file-view-source"]').click();
  await expect(
    page.locator(
      '[data-id="file-preview-popup"] [data-id="code-editor"] .cm-content',
    ),
  ).toContainText('Static title');
});

for (const target of ['popup', 'code']) {
  test(
    'Markdown diagrams open in Preview without changing the file in ' + target,
    async ({ page }) => {
      if (target === 'popup') await openFromFiles(page, DIAGRAMS);
      else {
        await page.locator('[data-id="tab-code"]').click();
        await page.locator(`[data-id="code-file-${DIAGRAMS}"]`).click();
      }
      const view = page.locator(
        target === 'popup'
          ? '[data-id="file-markdown-preview"]'
          : '[data-id="code-markdown-preview"]',
      );
      await expect(view.locator('math')).toHaveCount(2);
      await expect(
        view.getByRole('img', { name: 'Mermaid diagram' }),
      ).toBeVisible();
      await expect(
        view.getByRole('img', { name: 'SVG diagram' }),
      ).toBeVisible();
      await view.getByRole('img', { name: 'SVG diagram' }).click();
      await expect(page.locator('[data-id="media-popup"]')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-id="media-popup"]')).toHaveCount(0);
      await expect(view).toBeVisible();
      await expect(
        page.locator('[data-id="file-editor-dirty"],[data-id="code-dirty"]'),
      ).toHaveCount(0);
      await page
        .locator(
          target === 'popup'
            ? '[data-id="file-view-source"]'
            : '[data-id="code-mode-raw"]',
        )
        .click();
      await expect(page.locator('[data-id="code-editor"]')).toContainText(
        '<circle r="10"/>',
      );
    },
  );
}

test('visual Markdown loads sibling and parent images without edits and closes cleanly after undo', async ({
  page,
}) => {
  await openFromFiles(page, SPEC);
  const popup = page.locator('[data-id="file-preview-popup"]');
  const rich = popup.locator('.ProseMirror');
  for (const [alt, width] of [
    ['Logo', 40],
    ['Parent', 25],
  ] as const) {
    const image = rich.locator(`img[alt="${alt}"]`);
    await expect
      .poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBe(width);
  }
  await rich.locator('h1').dblclick();
  await page.keyboard.press('ArrowRight');
  const save = popup.locator('[data-id="file-editor-save"]');
  await expect(save).toBeDisabled();
  await page.keyboard.type('!');
  await expect(save).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(save).toBeDisabled();
  await popup.locator('[data-id="modal-close"]').click();
  await expect(popup).toHaveCount(0);
  await expect(page.locator('[data-id="code-confirm-modal"]')).toHaveCount(0);
  expect(
    (await callsOf(page)).filter((c) => c.channel === 'fs.writeFile'),
  ).toHaveLength(0);
});

test('Markdown opens in the editor, supports relative links and images on Preview and saves Raw edits', async ({
  page,
}) => {
  await page.locator('[data-id="session-menu-open"]').click();
  await page.locator('[data-id="assets-button"]').click();
  const link = page.locator(
    `[data-id="assets-popup"] [data-id="file-link-open-${SPEC}"]`,
  );
  // Let the dialog finish moving before placing the pointer on the last row.
  await link.evaluate(async (el) => {
    const entering = document.getAnimations().filter((animation) => {
      const effect = animation.effect;
      return (
        effect instanceof KeyframeEffect &&
        effect.target instanceof Element &&
        effect.target.contains(el) &&
        effect.getTiming().iterations !== Infinity
      );
    });
    await Promise.allSettled(entering.map((animation) => animation.finished));
  });
  await link.hover();
  const card = page.locator('[data-id="file-hover-preview"]');
  await expect(card.locator('[data-id="file-preview-markdown"] h1')).toHaveText(
    'Spec title',
  );
  await expect(card.locator('strong')).toHaveText('bold');
  await expect(card).not.toContainText('**');
  await shot(page, 'markdown-hover');
  await page.mouse.move(5, 5);
  await expect(card).toHaveCount(0);

  await openFromFiles(page, SPEC);
  const popup = page.locator('[data-id="file-preview-popup"]');
  const rich = popup.locator('[data-id="file-markdown-editor"] .ProseMirror');
  await expect(rich.locator('h1')).toHaveText('Spec title');
  await expect(rich).toHaveAttribute('contenteditable', 'true');
  await expect(popup.locator('[data-id="file-editor-dirty"]')).toHaveCount(0);
  await popup.locator('[data-id="file-view-preview"]').click();
  await expect(popup.locator('[data-id="file-view-preview"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const view = popup.locator('[data-id="file-markdown-preview"]');
  await expect(view.locator('h1')).toHaveText('Spec title');
  await expect(view.locator('li')).toHaveCount(2);
  await expect(
    view.locator(`[data-id="file-link-open-${CWD}/app/docs/guide.md"]`),
  ).toHaveText('guide');
  await expect(
    view.locator(`[data-id="md-image-${CWD}/app/docs/img/logo.svg"] img`),
  ).toBeVisible();
  await expect(popup.locator('[data-id="code-editor"]')).toHaveCount(0);
  await expect(popup.locator('[data-id="file-editor-save"]')).toHaveCount(0);
  await shot(page, 'markdown-popup');

  await popup.locator('[data-id="file-view-source"]').click();
  const editor = popup.locator('[data-id="code-editor"] .cm-content');
  await expect(editor).toContainText('# Spec title');
  await expect(popup.locator('[data-id="file-editor-save"]')).toBeDisabled();
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('\nAdded line\n');
  await popup.locator('[data-id="file-view-preview"]').click();
  await expect(view).toContainText('Added line');
  await popup.locator('[data-id="file-editor-save"]').click();
  await expect(popup.locator('[data-id="file-editor-dirty"]')).toHaveCount(0);
  expect(
    (await callsOf(page)).filter((c) => c.channel === 'fs.writeFile').length,
  ).toBe(1);
});

test('the Code tab shares Markdown edits between visual, raw and preview modes', async ({
  page,
}) => {
  await page.getByText('Code', { exact: true }).first().click();
  await page.locator(`[data-id="code-file-${SPEC}"]`).click();
  const rich = page.locator('[data-id="file-markdown-editor"] .ProseMirror');
  await expect(rich.locator('h1')).toHaveText('Spec title');
  await expect(page.locator('[data-id="code-dirty"]')).toHaveCount(0);
  await rich.locator('li').last().click();
  await page.keyboard.press('End');
  await page.keyboard.type('Rich text edit');
  await page.locator('[data-id="code-mode-raw"]').click();
  await expect(page.locator('[data-id="code-editor"]')).toContainText(
    'Rich text edit',
  );
  await expect(
    page.locator('[data-id="code-editor-host"] [data-id="code-editor"]'),
  ).toContainText('# Spec title');
  const raw = page.locator(
    '[data-id="code-editor-host"] [data-id="code-editor"]',
  );
  await expect(raw).toContainText('![Logo](img/logo.svg)');
  await expect(raw).toContainText('![Parent](../img/logo.svg#icon)');
  await expect(raw).not.toContainText('blob:');
  await page.locator('[data-id="code-mode-preview"]').click();
  const view = page.locator('[data-id="code-markdown-preview"]');
  await expect(view.locator('h1')).toHaveText('Spec title');
  await expect(
    view.locator(`[data-id="md-image-${CWD}/app/docs/img/logo.svg"] img`),
  ).toBeVisible();
  await expect(page.locator('[data-id="code-editor"]')).toHaveCount(0);
  await shot(page, 'markdown-code-tab');
  await expect(view).toContainText('Rich text edit');
  await page.locator('[data-id="code-mode-markdown"]').click();
  await expect(rich).toContainText('Rich text edit');
  await rich.click();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.locator('[data-id="code-dirty"]')).toHaveCount(0);
  expect(
    (await callsOf(page)).filter((c) => c.channel === 'fs.writeFile'),
  ).toHaveLength(1);
});

test('a file outside the session folder opens read-only with a reason', async ({
  page,
}) => {
  await openFromFiles(page, OUTSIDE);
  await page.locator('[data-id="file-view-source"]').click();
  await expect(page.locator('[data-id="file-editor-locked"]')).toContainText(
    'outside',
  );
  await expect(page.locator('[data-id="file-editor-save"]')).toHaveCount(0);
  await expect(page.locator('[data-id="file-outside-repo"]')).toHaveCount(1);
});

test('JSON opens as a colour-coded tree that folds, with Source beside it; bad JSON falls back', async ({
  page,
}) => {
  await openFromFiles(page, `${CWD}/app/data.json`);
  const tree = page.locator('[data-id="json-tree"]');
  await expect(tree).toContainText('"name"');
  await expect(tree).toContainText('"ugly"');
  await expect(tree).toContainText('1 key');
  await page.locator('[data-id="json-toggle-root.nested.deep"]').click();
  await expect(tree).toContainText('"deeper"');
  await shot(page, 'json-tree');
  await page.locator('[data-id="json-toggle-root.tags"]').click();
  await expect(tree).toContainText('2 items');
  await page.locator('[data-id="file-view-source"]').click();
  await expect(
    page.locator(
      '[data-id="file-preview-popup"] [data-id="code-editor"] .cm-content',
    ),
  ).toContainText('"version": 3');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-id="file-preview-popup"]')).toHaveCount(0);

  await openFromFiles(page, `${CWD}/app/bad.json`);
  await expect(page.locator('[data-id="file-editor-json-note"]')).toContainText(
    'does not parse',
  );
  await expect(page.locator('[data-id="file-views"]')).toHaveCount(0);
  await expect(
    page.locator(
      '[data-id="file-preview-popup"] [data-id="code-editor"] .cm-content',
    ),
  ).toContainText('"a": 1');
});

test('Code scopes uncommitted edits to the selected checkout of each session repo', async ({
  page,
}) => {
  const at = (id: string) => page.locator('[data-id="' + id + '"]');
  await at('tab-code').click();
  await expect(at('worktree-/w/app')).toBeVisible();
  await expect(at('worktree-/w/lib')).toBeVisible();
  await expect(at('worktree-/w/keys')).toHaveCount(0);
  await expect(at('code-file-/w/app/page.html')).toBeVisible();
  await expect(at('code-file-/w/lib/src/x.ts')).toBeVisible();
  await at('worktree-picker-/w/app').click();
  await at('choose-/w/app-alt').click();
  await expect(at('code-file-/w/app-alt/not-mine.ts')).toBeVisible();
  await expect(at('code-file-/w/app/page.html')).toHaveCount(0);
  await expect(at('code-file-/w/lib/src/x.ts')).toBeVisible();
  await at('other-repos').click();
  await at('choose-/w/keys').click();
  await at('code-scope-changed').click();
  await expect(at('code-file-/w/keys/not-mine.ts')).toBeVisible();
  await page.waitForTimeout(500);
  await expectClean(page);
  await shot(page, 'changes-multi-repo');
});
test('Code wraps at phone width and opens the current patch', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-id="tab-code"]').click();
  await page.locator('[data-id="code-file-/w/app/page.html"]').click();
  await page.locator('[data-id="format-git"]').click();
  await expect(page.locator('[data-id="git-patch"]')).toContainText(
    'diff --git a/page.html',
  );
  await page.waitForTimeout(500);
  await expectClean(page);
});

test('changing session appearance preserves unsaved Code edits and undo history', async ({
  page,
}) => {
  await page.locator('[data-id="tab-code"]').click();
  await page.locator(`[data-id="code-file-${SPEC}"]`).click();
  await page.locator('[data-id="code-mode-raw"]').click();
  const host = page.locator('[data-id="code-editor-host"]');
  const editor = host.locator('.cm-content');
  await expect(editor).toHaveAttribute('contenteditable', 'true');
  await editor.click();
  await page.keyboard.type('draft');
  const dirty = page.locator('[data-id="code-dirty"]');
  await expect(dirty).toBeVisible();
  for (const mode of ['Dark', 'Light']) {
    // Simulate the theme preference changing in another window.
    await page.evaluate((value) => {
      localStorage.setItem('ugly-code:preference:theme', value);
      window.dispatchEvent(new StorageEvent('storage'));
    }, mode);
    await expect(host.locator('[data-id="code-editor"]')).toHaveAttribute(
      'data-appearance',
      mode.toLowerCase(),
    );
    await expect(host.locator('.cm-editor')).toHaveCSS(
      'background-color',
      mode === 'Dark' ? 'rgb(36, 33, 34)' : 'rgb(255, 253, 249)',
    );
    await expect(editor).toContainText('draft');
    await expect(dirty).toBeVisible();
    await shot(page, 'proof-editor-' + mode);
  }
  await page.keyboard.press('ControlOrMeta+z');
  await expect(editor).not.toContainText('draft');
  await expect(dirty).toHaveCount(0);
});

test('image previews resize, pinch around the fingers and reset to fit', async ({
  page,
  browserName,
}) => {
  await page.locator('[data-id="session-menu-open"]').click();
  await page.locator('[data-id="assets-button"]').click();
  await page
    .getByRole('button', { name: `Preview ${CWD}/app/docs/img/logo.svg` })
    .click();
  const popup = page.locator('[data-id="file-preview-popup"]');
  const image = popup.locator('[data-id="file-preview-image"]');
  await expect(image).toBeVisible();
  const width = async () => (await image.boundingBox())!.width;
  const original = await image.evaluate(
    (el) => (el as HTMLImageElement).offsetWidth,
  );
  await popup.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(width).toBeCloseTo(original * 1.25);
  await popup.getByRole('button', { name: 'Fit image' }).click();
  await page.setViewportSize({ width: 390, height: 740 });
  const area = popup.locator('[data-id="image-viewport"]');
  if (browserName === 'chromium') {
    const session = await page.context().newCDPSession(page);
    const box = (await area.boundingBox())!;
    const fingers = (distance: number) =>
      [-1, 1].map((sign, id) => ({
        id,
        x: box.x + box.width / 2 + sign * distance,
        y: box.y + box.height / 2,
      }));
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: fingers(30),
    });
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: fingers(60),
    });
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await expect(popup.getByRole('slider')).toHaveValue('200');
  } else {
    await area.dblclick();
    await expect(popup.getByRole('slider')).toHaveValue('200');
  }
  await popup.getByRole('button', { name: 'Fit image' }).click();
  await expect(popup.getByRole('slider')).toHaveValue('100');
});

test('local HTML links preserve fragments, isolated storage and sibling navigation', async ({
  page,
}) => {
  const message = page.locator('[data-id="assistant-a1"]');
  for (const name of ['Settings shortcut', 'Direct settings']) {
    await message.getByText(name, { exact: true }).click();
    const frame = page.frameLocator('[data-id="html-preview"]');
    await expect(frame.getByRole('heading')).toHaveText('#settings ready');
    expect(
      await page.evaluate(() => localStorage.getItem('example')),
    ).toBeNull();
    await frame.getByText('Next page').click();
    await expect(frame.locator('#t')).toHaveText('Rendered with support.js');
    await page.locator('[data-id="view-close"]').click();
  }
});

test('a walkthrough keeps code, images and HTML beside chat', async ({
  page,
}) => {
  const at = (id: string) => page.locator('[data-id="' + id + '"]');
  await expect(at('file-viewer')).toHaveCount(0);
  await at('show-step-0').click();
  await expect(at('viewing-file')).toContainText('60–62');
  await expect(at('file-viewer').locator('.cm-content')).toContainText(
    'line 60',
  );
  await at('file-viewer')
    .locator('.cm-line')
    .filter({ hasText: /line 60$/ })
    .click();
  await expect(at('viewing-file')).toContainText('Cursor');
  await at('view-context').click();
  await expect(at('viewing-file')).toContainText('// line 60');
  await at('view-context').click();
  const y = (await at('explanation').boundingBox())!.y;
  await at('bubble-handle').press('ArrowUp');
  await expect
    .poll(async () => (await at('explanation').boundingBox())!.y)
    .toBeLessThan(y);
  const width = (await at('file-viewer').boundingBox())!.width;
  await at('file-divider').dblclick();
  await expect(at('presentation-host')).toHaveClass(/full/);
  await at('file-divider').dblclick();
  await expect(at('presentation-host')).not.toHaveClass(/full/);
  expect((await at('file-viewer').boundingBox())!.width).toBeCloseTo(width, 0);
  await at('bubble-dismiss').click();
  await expect(at('explanation')).toHaveCount(0);
  await at('view-restore').click();
  await expect(at('explanation')).toContainText('second');
  await at('view-next').click();
  await expect
    .poll(() =>
      at('file-viewer')
        .locator('img')
        .evaluate((e: HTMLImageElement) => e.naturalWidth),
    )
    .toBe(100);
  await at('view-next').click();
  await expect(
    page.frameLocator('[data-id="html-preview"]').locator('#t'),
  ).toHaveText('Rendered with support.js');
  await at('view-prev').click();
  await expect(at('viewing-file')).toContainText('circle.svg');
  await at('view-detach').click();
  await expect(at('viewing-file')).toHaveCount(0);
  await at('view-close').click();
  await expect(at('file-viewer')).toHaveCount(0);
});

test('live file_show follows completion, shares the displayed line and respects manual navigation', async ({
  page,
}) => {
  const at = (id: string) => page.locator('[data-id="' + id + '"]');
  await expect(at('composer-input')).toBeVisible();
  const emit = async (id: string, status: string) =>
    page.evaluate(
      ({ id, status }) => {
        (window as unknown as { __emit: (e: unknown) => void }).__emit({
          type: 'items',
          items: [
            {
              id,
              kind: 'tool',
              turn: 1,
              name: 'mcp__ugly_files__file_show',
              input: { file: 'app/long.ts', startLine: 89 },
              status,
              paths: [],
            },
          ],
        });
      },
      { id, status },
    );
  await emit('new', 'running');
  await expect(at('file-viewer')).toHaveCount(0);
  await emit('new', 'done');
  await expect(at('viewing-file')).toContainText('89');
  await expect(
    at('file-viewer')
      .locator('.cm-line')
      .filter({ hasText: /line 89$/ }),
  ).toBeInViewport({ timeout: 5000 });
  await at('composer-input').fill('Why here?');
  await at('composer-send').click();
  await expect
    .poll(async () =>
      JSON.stringify(
        (await callsOf(page)).filter((c) => c.payload?.method === 'send'),
      ),
    )
    .toContain('// line 89');
  await at('assistant-a1').getByText('Direct settings').click();
  await expect(at('viewing-file')).toContainText('demo.html');
  await emit('more', 'done');
  await expect(at('file-presentation')).toHaveCount(3);
  await expect(at('viewing-file')).toContainText('demo.html');
  await at('view-close').click();
  await emit('more', 'done');
  await expect(at('file-viewer')).toHaveCount(0);
});
