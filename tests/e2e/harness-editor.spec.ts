import { scriptedSocket } from './helpers/scriptedSocket';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { expectClean } from 'ugly-app/playwright';
import { startRealLsp, type RealLsp } from './helpers/realLsp';

// The Code tab against a REAL typescript-language-server: our installer puts it
// in a temp HOME (`lspHome`), an in-process LspPool runs it (helpers/realLsp),
// and the session page reaches the pool through its scripted UglyNative. Files
// are real files in a temp project with no node_modules, so the server runs on
// the fallback typescript@^5. Typing, completion, go to definition, references,
// diagnostics, rename and save are all real; nothing is canned but the session.
// The remote phone case (read-only, no harness-lsp) lives in remote-phone.spec.ts.

const SID = 'editor-1';
const TASK = `harness:claude:${SID}`;
const UTIL =
  'export function addNumbers(a: number, b: number): number { return a + b; }\n';
const MAIN = "import { addNumbers } from './util';\n";

let lspHome = '';
let lsp: RealLsp;
/** Temp projects, removed at the end even when a test fails. */
const projects: string[] = [];

test.describe.configure({ mode: 'serial' });
test.skip(
  ({ browserName }) => browserName !== 'chromium',
  'one engine is enough for a real language server',
);

test.beforeAll(() => {
  lspHome = fs.realpathSync(
    fs.mkdtempSync(join(tmpdir(), 'ugly-code-lsp-home-')),
  );
  lsp = startRealLsp(lspHome);
});

test.afterAll(() => {
  lsp.dispose();
  for (const d of [lspHome, ...projects])
    fs.rmSync(d, { recursive: true, force: true });
});

/** A failed run keeps the LSP traffic: which request had no answer, or a bad one. */
test.afterEach(async ({}, info) => {
  if (info.status === info.expectedStatus) return;
  const path = info.outputPath('lsp-traffic.json');
  fs.writeFileSync(
    path,
    JSON.stringify({ calls: lsp.calls, events: lsp.events }, null, 1),
  );
  await info.attach('lsp-traffic', { path });
});

/** A temp project: tsconfig + src/util.ts + src/main.ts, no node_modules. */
function makeProject(): string {
  // realpath: a macOS temp folder is a symlink into /private, and the server answers with real paths.
  const dir = fs.realpathSync(
    fs.mkdtempSync(join(tmpdir(), 'ugly-code-editor-')),
  );
  projects.push(dir);
  fs.mkdirSync(join(dir, 'src'));
  fs.writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
          noEmit: true,
        },
        include: ['src'],
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(join(dir, 'src', 'util.ts'), UTIL);
  fs.writeFileSync(join(dir, 'src', 'main.ts'), MAIN);
  return dir;
}

function snapshot(cwd: string): unknown {
  const paths = [join(cwd, 'src', 'main.ts'), join(cwd, 'src', 'util.ts')];
  return {
    sessionId: SID,
    cwd,
    harness: 'claude',
    state: 'idle',
    items: [
      { kind: 'user', id: 'u1', turn: 1, text: 'Add a helper.' },
      ...paths.map((p, i) => ({
        kind: 'tool',
        id: `t${i}`,
        turn: 1,
        name: 'Write',
        input: { file_path: p },
        status: 'done',
        paths: [p],
      })),
      { kind: 'assistant', id: 'a1', turn: 1, text: 'Done.' },
      { kind: 'turnEnd', id: 'e1', turn: 1, summary: 'helper.', paths },
    ],
    pending: [],
    streamingText: '',
    usage: {},
    slashCommands: [],
    model: 'opus',
    turn: 1,
    queued: [],
  };
}

/**
 * The session page's UglyNative: the session proxy and harness-index are
 * scripted (like the other harness specs), fs is the real disk (inside the
 * project and the temp lspHome only), and harness-lsp goes to the real pool.
 */
async function installHost(page: Page, cwd: string): Promise<void> {
  const allowed = [resolve(cwd), resolve(lspHome)];
  const rp = (p: string): string => {
    const r = resolve(p);
    if (!allowed.some((a) => r === a || r.startsWith(a + '/')))
      throw new Error(`ENOENT: outside the test folders: ${p}`);
    return r;
  };
  await page.exposeFunction('__fsReadBytes', (p: string) =>
    fs.readFileSync(rp(p)).toString('latin1'),
  );
  await page.exposeFunction('__fsWrite', (p: string, c: string) => {
    fs.writeFileSync(rp(p), c);
    return true;
  });
  await page.exposeFunction('__fsStat', (p: string) => {
    const s = fs.statSync(rp(p));
    return {
      size: s.size,
      isDirectory: s.isDirectory(),
      isFile: s.isFile(),
      mtimeMs: s.mtimeMs,
    };
  });
  await page.exposeFunction('__fsReaddir', (p: string) =>
    fs.readdirSync(rp(p), { withFileTypes: true }).map((d) => ({
      name: d.name,
      isDirectory: d.isDirectory(),
      isFile: d.isFile(),
    })),
  );
  await page.exposeFunction('__fsRealpath', (p: string) =>
    fs.realpathSync(rp(p)),
  );
  await lsp.attach(page);
  await scriptedSocket(page);
  await page.addInitScript(
    ([snap, taskId]) => {
      type Fn = (...a: unknown[]) => Promise<unknown>;
      const w = window as unknown as Record<string, unknown>;
      const call = (name: string, ...a: unknown[]): Promise<unknown> =>
        (w[name] as Fn)(...a);
      w['__AUTH_TOKEN__'] =
        'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
      const calls: { channel: string; payload: unknown }[] = [];
      w['__nativeCalls'] = calls;
      const subs = new Map<string, ((d: unknown) => void)[]>();
      w['__lspEvent'] = (event: string, data: unknown): void => {
        for (const cb of subs.get('task.event:harness-lsp') ?? [])
          cb({ event, data });
      };
      const started = (): {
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
        subscribe: (channel: string, cb: (d: unknown) => void) => {
          subs.set(channel, [...(subs.get(channel) ?? []), cb]);
          return () => {
            subs.set(
              channel,
              (subs.get(channel) ?? []).filter((x) => x !== cb),
            );
          };
        },
        invoke: (
          channel: string,
          payload: {
            id?: string;
            method?: string;
            path?: string;
            content?: string;
            payload?: unknown;
          },
        ) => {
          calls.push({ channel, payload });
          if (channel === 'task.call' && payload.id === 'harness-lsp')
            return call('__lspCall', payload.method, payload.payload);
          if (channel === 'permissions.query')
            return Promise.resolve({
              granted: {
                fs: 'granted',
                process: 'granted',
                terminal: 'granted',
              },
            });
          if (channel === 'fs.readFileBytes')
            return call('__fsReadBytes', payload.path).then((data) => ({
              data,
            }));
          if (channel === 'fs.writeFile')
            return call('__fsWrite', payload.path, payload.content ?? '').then(
              () => ({}),
            );
          if (channel === 'fs.stat') return call('__fsStat', payload.path);
          if (channel === 'fs.readdir')
            return call('__fsReaddir', payload.path).then((entries) => ({
              entries,
            }));
          if (channel === 'fs.realpath')
            return call('__fsRealpath', payload.path).then((path) => ({
              path,
            }));
          if (channel === 'cli.status')
            return Promise.resolve({
              home: '/Users/u',
              platform: 'darwin',
              path: '/Users/u/.local/bin/claude',
              version: '2.1.0',
              managed: false,
            });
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
            if (payload.method === 'attach') return Promise.resolve(snap);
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

            if (payload.method === 'codeReview')
              return Promise.resolve({ kind: 'projects', projects: [] });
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
            if (payload.method === 'repos')
              return Promise.resolve({
                kind: 'single',
                root: (snap as { cwd: string }).cwd,
              });
            if (payload.method === 'diff') return Promise.resolve({ diff: '' });
            if (payload.method === 'listSeen' || payload.method === 'markSeen')
              return Promise.resolve({ since: Date.now(), seen: {} });
            if (payload.method === 'listFavorites')
              return Promise.resolve({ ids: [] });
            if (payload.method === 'aiScan')
              return Promise.resolve({
                comments: [],
                truncated: false,
                timedOut: false,
                scannedAt: 0,
                errors: [],
              });
            return Promise.resolve([]);
          }
          return Promise.resolve(undefined);
        },
      };
    },
    [snapshot(cwd), TASK] as const,
  );
}

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (
      m.type() === 'error' &&
      !/\[socket\]|fetching the script/.test(m.text())
    )
      errors.push(m.text());
  });
  return errors;
}

async function openCodeFile(page: Page, path: string): Promise<void> {
  const toggle = page.locator('[data-id="code-files-toggle"]');
  if (await toggle.isVisible()) await toggle.click();
  await page.locator(`[data-id="code-file-${path}"]`).click();
  await expect(page.locator('[data-id="code-path"]')).toContainText(
    path.slice(path.lastIndexOf('/src/') + 1),
  );
}

const content = (page: Page) =>
  page.locator('[data-id="code-editor"] .cm-content');
const chip = (page: Page) => page.locator('[data-id="code-lsp-status"]');

/** The screen point inside the first `word` on line `n` (1-based). */
async function wordPoint(
  page: Page,
  n: number,
  word: string,
): Promise<{ x: number; y: number }> {
  const line = page.locator('[data-id="code-editor"] .cm-line').nth(n - 1);
  await expect(line).toContainText(word);
  const box = await line.evaluate((el, w) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t !== null; t = walker.nextNode()) {
      const i = (t.textContent ?? '').indexOf(w);
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(t, i + 2);
      r.setEnd(t, i + 3);
      const b = r.getBoundingClientRect();
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    }
    return null;
  }, word);
  if (box === null) throw new Error(`${word} is not in one text node`);
  return box;
}

/** Put the cursor inside `word` by clicking it. */
async function clickWord(page: Page, n: number, word: string): Promise<void> {
  const p = await wordPoint(page, n, word);
  await page.mouse.click(p.x, p.y);
}

async function waitReady(page: Page): Promise<void> {
  // The first run downloads typescript-language-server and typescript.
  await expect(chip(page)).toHaveAttribute('data-state', 'ready', {
    timeout: 150_000,
  });
  await expect(chip(page)).toContainText('TypeScript');
}

test('desktop: completion, undo, references, go to definition, diagnostics, rename and save against a real TypeScript server', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const dir = makeProject();
  const main = join(dir, 'src', 'main.ts');
  const util = join(dir, 'src', 'util.ts');
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await installHost(page, dir);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(dir)}`);
  await page.getByText('Code', { exact: true }).first().click();
  await expect(page.locator('[data-id="code-view"]')).toBeVisible();
  await openCodeFile(page, main);
  await expect(content(page)).toContainText('import { addNumbers }');
  // Highlighted in the light theme too (token spans carry a class).
  await expect(
    page.locator('[data-id="code-editor"] .cm-line span[class]').first(),
  ).toBeVisible();
  await waitReady(page);
  // Installed into the temp HOME, not the project.
  expect(fs.existsSync(join(lspHome, '.ugly-code', 'lsp', 'typescript'))).toBe(
    true,
  );
  expect(fs.existsSync(join(dir, 'node_modules'))).toBe(false);

  // Completion from the server, accepted with Enter, then save with Mod-S.
  await content(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('addNu');
  const complete = page.locator('.cm-tooltip-autocomplete');
  await expect(complete.locator('[aria-selected="true"]')).toContainText(
    'addNumbers',
  );
  // CodeMirror ignores an accept in the first 75 ms after the list opens
  // (interactionDelay), so a list that pops up mid-typing never eats an Enter.
  await page.waitForTimeout(250);
  await page.keyboard.press('Enter');
  await expect(complete).toHaveCount(0);
  await expect(content(page)).toContainText(/^.*\baddNumbers$/m);
  await page.keyboard.type('(1, 2);');
  await expect(page.locator('[data-id="code-dirty"]')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+s');
  await expect(page.locator('[data-id="code-dirty"]')).toHaveCount(0);
  await expect
    .poll(() => fs.readFileSync(main, 'utf8'))
    .toBe(`${MAIN}addNumbers(1, 2);`);

  // Mod-z takes back what was typed.
  await page.keyboard.type('\nconst y = 2;');
  await expect(page.locator('[data-id="code-dirty"]')).toBeVisible();
  for (let i = 0; i < 4; i++) {
    if ((await page.locator('[data-id="code-dirty"]').count()) === 0) break;
    await page.keyboard.press('ControlOrMeta+z');
  }
  await expect(page.locator('[data-id="code-dirty"]')).toHaveCount(0);
  await expect(content(page)).not.toContainText('const y');

  // Find references (Shift-F12) lists the other file too. tsserver may still be
  // loading the project, so ask again until it knows util.ts.
  const refs = page.locator('.cm-lsp-reference-panel');
  await expect(async () => {
    await clickWord(page, 2, 'addNumbers');
    await page.keyboard.press('Shift+F12');
    await expect(refs).toContainText('util.ts', { timeout: 4000 });
  }).toPass({ timeout: 60_000 });
  await expect(refs).toContainText('main.ts');
  await page.keyboard.press('Escape');
  await expect(refs).toHaveCount(0);

  // Hover shows the signature, all of it inside the pane: a popup that opened
  // upwards from line 2 was cut off by the header.
  await page.mouse.move(5, 5);
  const hover = page.locator('.cm-tooltip-hover');
  await expect(async () => {
    // CodeMirror asks once per mouse event, so move a little, as a hand does.
    const at = await wordPoint(page, 2, 'addNumbers');
    await page.mouse.move(at.x, at.y);
    await page.mouse.move(at.x + 1, at.y);
    await expect(hover).toContainText('addNumbers(a: number, b: number)', {
      timeout: 4000,
    });
  }).toPass({ timeout: 30_000 });
  await expect
    .poll(async () => {
      const pane = await page.locator('[data-id="code-editor"]').boundingBox();
      const tip = await hover.boundingBox();
      return pane !== null && tip !== null && tip.y >= pane.y;
    })
    .toBe(true);
  await page.mouse.move(5, 5);
  await expect(hover).toHaveCount(0);

  // Go to definition (F12) opens util.ts in the same editor.
  await expect(async () => {
    await clickWord(page, 2, 'addNumbers');
    await page.keyboard.press('F12');
    await expect(page.locator('[data-id="code-path"]')).toContainText(
      'src/util.ts',
      { timeout: 4000 },
    );
  }).toPass({ timeout: 60_000 });
  await expect(content(page)).toContainText('export function addNumbers');
  await expect(content(page)).toHaveAttribute('contenteditable', 'true');

  // A type error shows inline and in the problems count.
  await content(page).focus();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('const x: string = 1;');
  await expect(page.locator('.cm-lintRange-error')).toHaveCount(1, {
    timeout: 30_000,
  });
  await expect(page.locator('[data-id="code-lsp-problems"]')).toHaveText(
    '1 error',
  );

  // Rename (F2) in util.ts changes both files; main.ts is written at once.
  await clickWord(page, 1, 'addNumbers');
  await page.keyboard.press('F2');
  const name = page.locator('.cm-lsp-rename-panel input[name="name"]');
  await expect(name).toBeVisible();
  await name.fill('sum');
  await page.keyboard.press('Enter');
  const confirm = page.locator('[data-id="code-rename-modal"]');
  await expect(confirm).toContainText('Rename in 2 files?');
  await page.locator('[data-id="code-rename-yes"]').click();
  await expect(confirm).toHaveCount(0);
  await expect
    .poll(() => fs.readFileSync(main, 'utf8'))
    .toBe("import { sum } from './util';\nsum(1, 2);");
  await expect(content(page)).toContainText('export function sum(');
  await page.locator('[data-id="code-save"]').click();
  await expect(page.locator('[data-id="code-dirty"]')).toHaveCount(0);
  await expect
    .poll(() => fs.readFileSync(util, 'utf8'))
    .toBe(
      'export function sum(a: number, b: number): number { return a + b; }\nconst x: string = 1;',
    );
  await expectClean(page);
  expect(errors).toEqual([]);
});

test('a narrow desktop window (390 wide) still completes from the server', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const dir = makeProject();
  const main = join(dir, 'src', 'main.ts');
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await installHost(page, dir);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(dir)}`);
  await page.getByText('Code', { exact: true }).first().click();
  await expect(page.locator('[data-id="code-files"]')).toBeVisible();
  await openCodeFile(page, main);
  await expect(content(page)).toContainText('import { addNumbers }');
  await waitReady(page);
  await content(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('addNu');
  await expect(page.locator('.cm-tooltip-autocomplete')).toContainText(
    'addNumbers',
  );
  await page.keyboard.press('Escape');
  await expect(page.locator('.cm-tooltip-autocomplete')).toHaveCount(0);
  await expectClean(page);
  expect(errors).toEqual([]);
});

test('hover: HTML in a doc comment of the repo never runs', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const dir = makeProject();
  const main = join(dir, 'src', 'main.ts');
  fs.writeFileSync(
    main,
    '/** Docs <img src=x onerror="window.__xss=1"> <svg onload="window.__xss=2"></svg> **end** */\nexport const hostile = 1;\n',
  );
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await installHost(page, dir);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(dir)}`);
  await page.getByText('Code', { exact: true }).first().click();
  await openCodeFile(page, main);
  await expect(content(page)).toContainText('hostile');
  await waitReady(page);
  const hover = page.locator('.cm-lsp-hover-tooltip');
  await expect(async () => {
    const at = await wordPoint(page, 2, 'hostile');
    await page.mouse.move(at.x, at.y);
    await page.mouse.move(at.x + 1, at.y);
    await expect(hover).toContainText('Docs', { timeout: 4000 });
  }).toPass({ timeout: 60_000 });
  // The markdown rendered (so the comment did arrive as HTML), without the hostile part.
  await expect(hover.locator('strong')).toHaveText('end');
  await expect(hover.locator('img, svg, script')).toHaveCount(0);
  // Code in the docs keeps its colors.
  await expect(hover.locator('pre code span[class]').first()).toBeVisible();
  // Long enough for a failed image load to have fired its handler.
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => '__xss' in window)).toBe(false);
  expect(errors).toEqual([]);
});

test('one file in the hidden Code tab and the popup: the popup types, sees errors, renames, and follows the disk', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const dir = makeProject();
  const main = join(dir, 'src', 'main.ts');
  const util = join(dir, 'src', 'util.ts');
  fs.writeFileSync(main, `${MAIN}addNumbers(1, 2);\n`);
  const errors = watchErrors(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await installHost(page, dir);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(dir)}`);
  const tab = (name: string) => page.getByText(name, { exact: true }).first();
  await tab('Code').click();
  await openCodeFile(page, util);
  await expect(content(page)).toContainText('addNumbers');
  await waitReady(page);

  const popup = page.locator('[data-id="file-preview-popup"]');
  const text = popup.locator('[data-id="code-editor"] .cm-content');
  const openPopup = async (): Promise<void> => {
    await tab('Chat').click();
    await page.locator('[data-id="session-menu-open"]').click();
    await page.locator('[data-id="assets-button"]').click();
    await page
      .locator(`[data-id="assets-popup"] [data-id="file-link-open-${util}"]`)
      .click();
    await expect(popup.locator('[data-id="code-lsp-status"]')).toHaveAttribute(
      'data-state',
      'ready',
    );
  };
  /** F2 on `addNumbers` or its new name, on the popup's first line. */
  const rename = async (word: string, to: string): Promise<void> => {
    await text.click();
    await page.keyboard.press('ControlOrMeta+Home');
    const at = 'export function '.length + 1;
    for (let i = 0; i < at; i++) await page.keyboard.press('ArrowRight');
    await expect(text).toContainText(`function ${word}(`);
    await page.keyboard.press('F2');
    const name = popup.locator('.cm-lsp-rename-panel input[name="name"]');
    await expect(name).toHaveValue(word);
    await name.fill(to);
    await page.keyboard.press('Enter');
  };
  await openPopup();

  // Escape is for the completion list first, then for the rename box; the popup stays.
  await text.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('addNu');
  const list = popup.locator('.cm-tooltip-autocomplete');
  await expect(list).toContainText('addNumbers');
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(popup).toBeVisible();
  for (let i = 0; i < 'addNu'.length; i++)
    await page.keyboard.press('Backspace');

  // What is typed here reaches the server, though the Code tab opened the file first.
  await page.keyboard.type('const x: string = 1;');
  await expect(popup.locator('.cm-lintRange-error')).toHaveCount(1);
  await expect(popup.locator('[data-id="code-lsp-problems"]')).toHaveText(
    '1 error',
  );
  for (let i = 0; i < 'const x: string = 1;'.length; i++)
    await page.keyboard.press('Backspace');
  await expect(popup.locator('.cm-lintRange-error')).toHaveCount(0);
  await expect(popup.locator('[data-id="file-editor-dirty"]')).toHaveCount(0);

  await rename('addNumbers', 'sum');
  await expect(page.locator('[data-id="code-rename-modal"]')).toContainText(
    'Rename in 2 files?',
  );
  await page.locator('[data-id="code-rename-yes"]').click();
  // It keeps the focus until it is off the page: keys typed before that go to its button.
  await expect(page.locator('[data-id="code-rename-modal"]')).toHaveCount(0);
  await expect
    .poll(() => fs.readFileSync(main, 'utf8'))
    .toBe("import { sum } from './util';\nsum(1, 2);\n");
  await expect(text).toContainText('function sum(');
  await popup.locator('[data-id="file-editor-save"]').click();
  await expect(popup.locator('[data-id="file-editor-dirty"]')).toHaveCount(0);
  expect(fs.readFileSync(util, 'utf8')).toContain('function sum(');

  // The file changes on disk under unsaved text: Keep mine, then Reload.
  const saved = fs.readFileSync(util, 'utf8');
  const notice = popup.locator('[data-id="file-editor-disk-changed"]');
  await text.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('// mine');
  await expect(text).toContainText('// mine');
  await expect(popup.locator('[data-id="file-editor-dirty"]')).toBeVisible();
  fs.writeFileSync(util, `${saved}// agent 1\n`);
  await expect(notice).toBeVisible();
  await popup.locator('[data-id="file-editor-disk-keep"]').click();
  await expect(notice).toHaveCount(0);
  await expect(text).toContainText('// mine');
  fs.writeFileSync(util, `${saved}// agent 2\n`);
  await expect(notice).toBeVisible();
  await popup.locator('[data-id="file-editor-disk-reload"]').click();
  await expect(notice).toHaveCount(0);
  await expect(text).toContainText('// agent 2');
  await expect(text).not.toContainText('// mine');
  await page.keyboard.press('Escape');
  await expect(popup).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(page.locator('[data-id="assets-popup"]')).toHaveCount(0);
  // The Code tab follows, and its unsaved text in main.ts stops a rename from the popup.
  await tab('Code').click();
  await expect(content(page)).toContainText('// agent 2');
  await openCodeFile(page, main);
  await expect(content(page)).toContainText('sum(1, 2)');
  await content(page).click();
  await page.keyboard.press('ControlOrMeta+Home');
  await page.keyboard.type('// not saved\n');
  const before = fs.readFileSync(main, 'utf8');
  await openPopup();
  await rename('sum', 'total');
  await expect(popup.locator('.cm-lsp-message')).toContainText(
    'main.ts has unsaved changes. Nothing was renamed.',
  );
  await expect(text).toContainText('function sum(');
  expect(fs.readFileSync(main, 'utf8')).toBe(before);
  expect(errors).toEqual([]);
});
