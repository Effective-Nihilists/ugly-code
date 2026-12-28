import { triangle } from '../fixtures/ugm';
import { expect, test, type Page } from '@playwright/test';
import { expectClean } from 'ugly-app/playwright';
import { scriptedSocket } from './helpers/scriptedSocket';

test.beforeEach(async ({ page }) => {
  await scriptedSocket(page);
});

// Home page against a scripted UglyNative (the same window.UglyNative seam the
// native-gate spec drives): the harness-index task answers `list`/`deleteSession`,
// and one harness proxy task reports a pending approval.
const NOW = Date.now();
const MB = 1024 * 1024;
const ROWS = [
  {
    sessionId: 'live-1',
    harness: 'claude',
    title: 'Lead form: dedupe Meta leads',
    cwd: '/w/overhaul',
    branch: 'main',
    lastActive: NOW - 4 * 60_000,
    diskBytes: 212 * MB,
    status: 'idle',
  },
  {
    sessionId: 'big-2',
    harness: 'claude',
    title: 'Voxel water shader pass',
    cwd: '/w/all-mine-sky',
    branch: 'main',
    lastActive: NOW - 5 * 86_400_000,
    diskBytes: 2200 * MB,
    status: 'not_running',
  },
  // Started outside ugly-code (a terminal): on disk, no proxy of ours.
  {
    sessionId: 'term-3',
    harness: 'claude',
    title: 'Studio sync conflicts',
    cwd: '/w/ugly-studio',
    lastActive: NOW - 60_000,
    diskBytes: 96 * MB,
    status: 'not_running',
  },
];

async function installScriptedNative(
  page: Page,
  deleteOk: boolean,
  localFiles: Record<string, string> = {},
): Promise<void> {
  await page.addInitScript(
    ([rows, ok, files]) => {
      const w = window as unknown as Record<string, unknown>;
      w['__AUTH_TOKEN__'] =
        'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
      const started: {
        id: string;
        status: string;
        entry: string;
        kind: string;
      }[] = [];
      const calls: { channel: string; payload: unknown }[] = [];
      w['__nativeCalls'] = calls;
      let login = '';
      const liveTask = {
        id: 'harness:claude:live-1',
        status: 'running',
        entry: 'x',
        kind: 'harness-proxy',
      };
      // A live Codex session that heard the account's rate-limit windows.
      const codexTask = {
        id: 'harness:codex:thr-9',
        status: 'running',
        entry: 'x',
        kind: 'harness-proxy',
      };
      w['UglyNative'] = {
        platform: 'desktop',
        subscribe: () => () => undefined,
        invoke: (
          channel: string,
          payload: { id?: string; method?: string; path?: string },
        ) => {
          calls.push({ channel, payload });
          if (channel === 'terminal.run') {
            const { args } = payload as unknown as { args: string[] };
            if (args[1] === 'login') login = 'reviewer';
            if (args[1] === 'switch') login = args[args.length - 1];
            if (args[1] === 'logout') login = '';
            return Promise.resolve({ id: 'gh-dialog', exitCode: 0 });
          }
          if (channel === 'terminal.close') return Promise.resolve();
          if (channel === 'permissions.query' && Object.keys(files).length)
            return Promise.resolve({
              granted: {
                fs: 'granted',
                process: 'granted',
                terminal: 'granted',
              },
            });
          if (channel.startsWith('fs.') && Object.keys(files).length) {
            const path = payload.path ?? '';
            if (channel === 'fs.readdir')
              return Promise.resolve({
                entries: Object.keys(files).map((name) => ({
                  name,
                  isDirectory: false,
                })),
              });
            if (channel === 'fs.realpath') return Promise.resolve({ path });
            const text = files[path.slice(path.lastIndexOf('/') + 1)];
            if (channel === 'fs.stat')
              return Promise.resolve({
                isDirectory: false,
                isFile: true,
                size: text?.length ?? 0,
                mtimeMs: 1,
              });
            if (channel === 'fs.readFileBytes')
              return Promise.resolve({ data: text });
          }
          if (channel === 'task.enum')
            return Promise.resolve({
              tasks: [liveTask, codexTask, ...started],
            });
          if (channel === 'task.start') {
            const p = payload as unknown as {
              id: string;
              entry: string;
              kind: string;
            };
            started.push({
              id: p.id,
              status: 'running',
              entry: p.entry,
              kind: p.kind,
            });
            return Promise.resolve({ id: p.id });
          }
          if (channel === 'task.stop') return Promise.resolve(undefined);
          if (channel === 'task.call') {
            if (payload.id === 'harness:claude:live-1')
              return Promise.resolve({ state: 'needs_you', pending: 1 });
            if (payload.id === 'harness:codex:thr-9')
              return Promise.resolve({
                state: 'idle',
                pending: 0,
                sessionId: 'thr-9',
                limits: { fiveHourPct: 42, weekPct: 61, at: 1 },
              });
            if (payload.method === 'pickerStart')
              return Promise.resolve({ home: '/w', start: '/w' });
            if (payload.method === 'listDir')
              return Promise.resolve({
                path: '/w',
                parent: '/',
                entries: [],
                isRepo: false,
              });
            if (payload.method === 'githubAuth') {
              if (login)
                return Promise.resolve({
                  state: 'connected',
                  login,
                  accounts: ['reviewer', 'other'],
                });
              const { op } = (payload as unknown as { payload: { op: string } })
                .payload;
              return Promise.resolve(
                op === 'start'
                  ? { state: 'pending', code: 'ABCD-1234' }
                  : op === 'poll'
                    ? { state: 'connected', login: 'reviewer' }
                    : { state: 'disconnected' },
              );
            }
            if (payload.method === 'gitSearch')
              return Promise.resolve({
                items: [{ name: 'demo/relay', private: true }],
              });
            if (payload.method === 'findRepos')
              return Promise.resolve({
                repos: [
                  { path: '/w', name: 'w', lastUsed: 10 },
                  { path: '/w/detached', name: 'detached', mtime: 0 },
                ],
                scannedAt: 1,
                refreshing: false,
              });
            if (payload.method === 'gitWorkspace') {
              const { op, remote } = (
                payload as unknown as {
                  payload: { op: string; remote?: string };
                }
              ).payload;
              if (op === 'changes') return Promise.resolve({ diff: '' });
              if (op === 'history')
                return Promise.resolve({
                  items: [
                    { number: 0, sha: '1'.repeat(40), title: 'First commit' },
                    { number: 1, sha: 'f'.repeat(40), title: 'Second commit' },
                  ],
                });
              if (op === 'list')
                return Promise.resolve({
                  paths: [
                    '/w/relay',
                    '/w/scratchpad',
                    '/w/overhaul',
                    '/w/very-long-parent-folder/and-another-long-folder/nested/final-repo',
                  ],
                });
              if (
                op === 'inspect' &&
                (payload as unknown as { payload: { path: string } }).payload
                  .path === '/w/overhaul'
              )
                return Promise.resolve({
                  path: '/w/overhaul',
                  host: 'Local only',
                  branches: '* main\n  next',
                  worktrees: [
                    { root: '/w/overhaul', label: 'main' },
                    { root: '/w/second checkout', label: 'other' },
                  ],
                  head: '1'.repeat(40),
                  branch: 'main',
                });
              if (op === 'inspect')
                return Promise.resolve({
                  path: '/w/relay',
                  github: remote === 'upstream' ? 'base/relay' : 'demo/relay',
                  selectedRemote: remote ?? 'origin',
                  remotes: [
                    {
                      name: 'origin',
                      host: 'github.com',
                      github: 'demo/relay',
                    },
                    {
                      name: 'upstream',
                      host: 'github.com',
                      github: 'base/relay',
                    },
                  ],
                  host: 'github.com',
                  branch: 'retry',
                });
              if (op === 'compare')
                return Promise.resolve({
                  user: 'reviewer',
                  head: 'a'.repeat(40),
                  baseSha: 'b'.repeat(40),
                  base: 'main',
                  branch: 'retry',
                  diff: 'diff --git a/retry.ts b/retry.ts\n--- a/retry.ts\n+++ b/retry.ts\n@@ -1 +1 @@\n-old\n+new\n',
                });
              if (op === 'pulls')
                return Promise.resolve({
                  items: [{ number: 248, title: 'Check retry state' }],
                });
              if (op === 'pull')
                return Promise.resolve({
                  title: 'Check retry state',
                  user: 'reviewer',
                  head: 'a'.repeat(40),
                  base: 'main',
                  baseSha: 'b'.repeat(40),
                  branch: 'retry',
                  state: 'open · clean',
                  diff: 'diff --git a/retry.ts b/retry.ts\n--- a/retry.ts\n+++ b/retry.ts\n@@ -1 +1 @@\n-old\n+new\n',
                });
              return Promise.resolve({});
            }
            if (payload.method === 'list') return Promise.resolve(rows);
            if (payload.method === 'deleteSession')
              return Promise.resolve({ ok });
            if (payload.method === 'renameSession') {
              const p = (
                payload as unknown as {
                  payload: { sessionId: string; title: string };
                }
              ).payload;
              for (const r of rows)
                if (r.sessionId === p.sessionId) r.title = p.title;
              return Promise.resolve({ ok: true, title: p.title });
            }
            // Phone access: this computer and its link to code.ugly.bot.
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
            // Favorites persist in localStorage, standing in for ~/.ugly-code/favorites.json.
            const favs = (): string[] =>
              JSON.parse(localStorage.getItem('favs') ?? '[]') as string[];
            if (payload.method === 'listFavorites')
              return Promise.resolve({ ids: favs() });
            // Seen-tracking began before every row finished, so nothing reads as New here.
            if (payload.method === 'listSeen' || payload.method === 'markSeen')
              return Promise.resolve({ since: Date.now(), seen: {} });
            if (payload.method === 'setFavorite') {
              const p = (
                payload as unknown as {
                  payload: { sessionId: string; favorite: boolean };
                }
              ).payload;
              const next = p.favorite
                ? [p.sessionId, ...favs().filter((x) => x !== p.sessionId)]
                : favs().filter((x) => x !== p.sessionId);
              localStorage.setItem('favs', JSON.stringify(next));
              return Promise.resolve({ ids: next });
            }
          }
          return Promise.resolve(undefined);
        },
      };
    },
    [ROWS, deleteOk, localFiles] as const,
  );
}

test('Home shows the live inbox and the session table', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    // The scripted token is not a real session (the dev server closes the socket
    // with 4001) and the dev server has no service-worker script: both are test
    // scaffolding, not Home errors.
    if (
      m.type() === 'error' &&
      !/\[socket\]|fetching the script/.test(m.text())
    )
      errors.push(m.text());
  });
  await installScriptedNative(page, true);
  await page.goto('/');

  await expect(page.locator('[data-id="inbox-row-live-1"]')).toBeVisible();
  await expect(
    page.locator('[data-id="inbox"] [data-id^="inbox-row-"]'),
  ).toHaveCount(1);
  await expect(page.locator('[data-id^="session-row-"]')).toHaveCount(3);
  await expect(page.locator('[data-id="disk-big-2"]')).toHaveText('2.1 GB');
  await expect(page.locator('[data-id="session-row-live-1"]')).toContainText(
    'Needs you',
  );
  await expect(page.locator('[data-id="session-row-term-3"]')).toContainText(
    'Not running',
  );
  await expect(
    page.locator('[data-id="session-row-term-3"]'),
  ).not.toContainText('terminal');
  await expect(page.locator('[data-id="home-footer"]')).toContainText(
    'Claude keeps',
  );
  await expect(page.locator('[data-id="home-footer"]')).toContainText(
    '3 sessions are over 50 MB',
  );
  // The account's windows a live Codex session reported; Claude reported none.
  await expect(page.locator('[data-id="home-budget-codex"]')).toHaveText(
    'Codex: 42% of 5-hour · 61% of week',
  );
  await expect(page.locator('[data-id="home-budget-claude"]')).toHaveCount(0);
  await expect(page.locator('[data-id="phone-access-status"]')).toContainText(
    'E2E Mac',
  );
  await expect(page.locator('[data-id="phone-access-status"]')).toContainText(
    'Phone access is on',
  );
  await expect(page.locator('[data-id="phone-access-toggle"]')).toHaveText(
    'Phone access: On',
  );

  // Who can use it, said plainly next to the switch (there is no per-phone pairing).
  await expect(page.locator('[data-id="phone-access-note"]')).toHaveText(
    "Anyone signed in to your ugly.bot account can use this computer's sessions from a browser while this is on.",
  );
  await expect(page.locator('[data-id^="phone-request"]')).toHaveCount(0);
  await page
    .locator('[data-id="phone-access"]')
    .screenshot({ path: info.outputPath('desktop-phone-access.png') });

  await expectClean(page);
  expect(errors).toEqual([]);
});

test('at phone width the table headers do not overlap and Active/Disk step aside', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.setViewportSize({ width: 428, height: 926 });
  await page.goto('/');
  await expect(page.locator('[data-id="session-row-live-1"]')).toBeVisible();
  const headers = page.locator(
    '[data-id="session-table"] [role="columnheader"]:visible',
  );
  await expect(headers).toHaveText(['Session', 'Status']);
  const [session, status] = await Promise.all([
    headers.nth(0).boundingBox(),
    headers.nth(1).boundingBox(),
  ]);
  expect(session).not.toBeNull();
  expect(status).not.toBeNull();
  if (session === null || status === null) return;
  // The bug: Session shrank to 0 px and printed over Status ("SeStatus").
  expect(session.width).toBeGreaterThan(60);
  expect(session.x + session.width).toBeLessThanOrEqual(status.x);
  await expect(page.locator('[data-id="disk-big-2"]')).toBeHidden();
});

test('clicking a row opens the session route with its cwd', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.goto('/');
  await page.locator('[data-id="open-big-2"]').click();
  await expect(page).toHaveURL(/\/s\/big-2\?.*cwd=%2Fw%2Fall-mine-sky/);
});

test('a session started outside ugly-code opens like any other', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.goto('/');
  await expect(page.locator('[data-id="open-term-3"]')).toHaveAttribute(
    'aria-label',
    'Open Studio sync conflicts',
  );
  await page.locator('[data-id="open-term-3"]').click();
  await expect(page).toHaveURL(/\/s\/term-3\?.*cwd=%2Fw%2Fugly-studio/);
});

test('delete confirms with the size and reports a running session', async ({
  page,
}) => {
  await installScriptedNative(page, false);
  await page.goto('/');
  await expect(page.locator('[data-id="menu-live-1"]')).toBeVisible();

  // Only a session our own proxy runs is refused.
  await page.locator('[data-id="menu-live-1"]').click();
  await expect(page.locator('[data-id="session-menu-delete"]')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-id="session-menu"]')).toHaveCount(0);

  // A session with no proxy of ours (started in a terminal) can be deleted.
  await page.locator('[data-id="menu-term-3"]').click();
  await expect(page.locator('[data-id="session-menu-delete"]')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-id="session-menu"]')).toHaveCount(0);

  await page.locator('[data-id="menu-big-2"]').click();
  await page.locator('[data-id="session-menu-delete"]').click();
  await expect(page.locator('[data-id="delete-session-size"]')).toHaveText(
    '2.1 GB',
  );
  await page.locator('[data-id="delete-session-confirm"]').click();
  await expect(page.locator('[data-id="delete-session-error"]')).toHaveText(
    "This session is running, so it can't be deleted.",
  );
});

test('the old studio shell stays reachable at /classic', async ({ page }) => {
  await installScriptedNative(page, true);
  await page.goto('/classic');
  await expect(page.locator('[data-id="harness-home"]')).toHaveCount(0);
});

test('a long session list scrolls under a fixed header', async ({ page }) => {
  const many = Array.from({ length: 40 }, (_, i) => ({
    ...ROWS[2],
    sessionId: `many-${i}`,
    title: `Session ${i}`,
  }));
  await page.addInitScript((rows) => {
    (window as unknown as Record<string, unknown>)['__rows'] = rows;
  }, many);
  await installScriptedNative(page, true);
  await page.addInitScript(() => {
    const w = window as unknown as {
      UglyNative: {
        invoke: (c: string, p: { method?: string }) => Promise<unknown>;
      };
      __rows: unknown;
    };
    const inner = w.UglyNative.invoke;
    w.UglyNative.invoke = (c, p) =>
      c === 'task.call' && p.method === 'list'
        ? Promise.resolve(w.__rows)
        : inner(c, p);
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  await expect(page.locator('[data-id="session-row-many-39"]')).toBeAttached();

  // The scroller is ScrollView's inner overflow container; tag it to address it.
  await page.locator('[data-id="home-scroll"]').evaluate((root) => {
    const el = [...root.querySelectorAll('div')].find(
      (d) => getComputedStyle(d).overflowY === 'auto',
    );
    el?.setAttribute('data-test-scroller', '1');
  });
  const scroller = page.locator('[data-test-scroller]');
  const m = await scroller.evaluate((el) => ({
    sh: el.scrollHeight,
    ch: el.clientHeight,
  }));
  expect(m.sh).toBeGreaterThan(m.ch);
  expect(m.ch).toBeLessThanOrEqual(720);
  await scroller.hover();
  await page.mouse.wheel(0, 4000);
  await expect
    .poll(() => scroller.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  await expect(
    page.locator('[data-id="session-row-many-39"]'),
  ).toBeInViewport();
  // The search field and New session stay usable at the top of the page.
  await page.mouse.wheel(0, -8000);
  await page.locator('[data-id="home-search"] input').fill('Session 39');
  await expect(page.locator('[data-id^="session-row-"]')).toHaveCount(1);
  await expect(page.locator('[data-id="home-filters"]')).toHaveAttribute(
    'role',
    'tablist',
  );
  await page.locator('[data-id="filter-largest"]').click();
  await expect(page.locator('[data-id="filter-largest"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('a session is renamed from its row, and a star set elsewhere shows up', async ({
  page,
}, info) => {
  await installScriptedNative(page, true);
  await page.goto('/');
  await page.locator('[data-id="menu-big-2"]').click();
  await page.locator('[data-id="session-menu-rename"]').click();
  const popup = page.locator('[data-id="rename-popup"]');
  await popup.locator('input').fill('Login fix');
  await page.screenshot({ path: info.outputPath('rename.png') });
  await popup.locator('input').press('Enter');
  await expect(popup).toHaveCount(0);
  await expect(page.locator('[data-id="session-row-big-2"]')).toContainText(
    'Login fix',
  );
  // The phone wrote to the same list.
  await page.evaluate(() => {
    localStorage.setItem('favs', JSON.stringify(['big-2']));
  });
  await expect(page.locator('[data-id="favorite-big-2"]')).toHaveAttribute(
    'aria-pressed',
    'true',
    { timeout: 10_000 },
  );
});

test('starring a session moves it into Favorites, and it stays there after a reload', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await installScriptedNative(page, true);
  await page.goto('/');
  const rows = page.locator(
    '[data-id="session-table"] [data-id^="session-row-"]',
  );
  await expect(rows).toHaveCount(3);
  await expect(page.locator('[data-id="group-favorites"]')).toHaveCount(0);

  const star = page.locator('[data-id="favorite-big-2"]');
  await expect(star).toHaveAttribute('aria-pressed', 'false');
  await expect(star).toHaveAttribute('aria-label', 'Add to favorites');
  await page.locator('[data-id="session-row-big-2"]').hover();
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await expect(star).toHaveAttribute('aria-label', 'Remove from favorites');
  await expect(page.locator('[data-id="group-favorites"]')).toBeVisible();
  await expect(rows.first()).toHaveAttribute('data-id', 'session-row-big-2');

  await page.reload();
  await expect(page.locator('[data-id="group-favorites"]')).toBeVisible();
  await expect(rows.first()).toHaveAttribute('data-id', 'session-row-big-2');
  await expect(page.locator('[data-id="favorite-big-2"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // The Favorites filter keeps only starred sessions.
  await page.locator('[data-id="filter-favorites"]').click();
  await expect(rows).toHaveCount(1);
  await page.locator('[data-id="filter-all"]').click();

  // Unstar: back to one plain list.
  await page.locator('[data-id="favorite-big-2"]').click();
  await expect(page.locator('[data-id="group-favorites"]')).toHaveCount(0);
  await expectClean(page);
  expect(errors).toEqual([]);
});

// A fork whose live proxy finished a turn nobody has looked at yet.
const FORK_CWD = '/Users/me/.ugly-code/forks/7715ca53-dab6-4b2f';
const FORK_ROWS = [
  {
    sessionId: 'src-1',
    harness: 'claude',
    title: 'Add a login page',
    cwd: '/w/app',
    lastActive: NOW - 10 * 60_000,
    diskBytes: MB,
    status: 'not_running',
  },
  {
    sessionId: 'fork-7',
    harness: 'claude',
    title: 'Add a login page (fork)',
    cwd: FORK_CWD,
    lastActive: NOW - 60_000,
    diskBytes: MB,
    status: 'not_running',
    fork: {
      sourceSessionId: 'src-1',
      rootSessionId: 'src-1',
      status: 'active',
      sourceTitle: 'Add a login page',
      repoRoot: '/w/app',
    },
  },
  {
    sessionId: 'fork-8',
    harness: 'claude',
    title: 'Login with a passkey instead of a password (fork)',
    cwd: '/w/app',
    lastActive: NOW - 20 * 60_000,
    diskBytes: MB,
    status: 'not_running',
    fork: {
      sourceSessionId: 'src-1',
      rootSessionId: 'src-1',
      status: 'discarded',
      sourceTitle: 'Add a login page',
      repoRoot: '/w/app',
    },
  },
];

async function installForkNative(page: Page): Promise<void> {
  await page.addInitScript(
    ([rows, now, forkCwd]) => {
      const w = window as unknown as Record<string, unknown>;
      w['__AUTH_TOKEN__'] =
        'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
      const calls: { channel: string; payload: unknown }[] = JSON.parse(
        sessionStorage.getItem('calls') ?? '[]',
      );
      w['__nativeCalls'] = calls;
      const seen = (): Record<string, number> =>
        JSON.parse(sessionStorage.getItem('seen') ?? '{}') as Record<
          string,
          number
        >;
      const forkTask = {
        id: 'harness:claude:fork-7',
        status: 'running',
        entry: 'x',
        kind: 'harness-proxy',
      };
      w['UglyNative'] = {
        platform: 'desktop',
        subscribe: () => () => undefined,
        invoke: (
          channel: string,
          payload: { id?: string; method?: string; payload?: unknown },
        ) => {
          calls.push({ channel, payload });
          sessionStorage.setItem('calls', JSON.stringify(calls));
          // Tasks this page started (the index task) stay listed across reloads.
          const started = JSON.parse(
            sessionStorage.getItem('started') ?? '[]',
          ) as { id: string; status: string; entry: string; kind: string }[];
          if (channel === 'task.enum')
            return Promise.resolve({ tasks: [forkTask, ...started] });
          if (channel === 'task.start') {
            const p = payload as unknown as {
              id: string;
              entry: string;
              kind: string;
            };
            started.push({
              id: p.id,
              status: 'running',
              entry: p.entry,
              kind: p.kind,
            });
            sessionStorage.setItem('started', JSON.stringify(started));
            return Promise.resolve({ id: p.id });
          }
          if (channel === 'task.stop') return Promise.resolve(undefined);
          if (channel !== 'task.call') return Promise.resolve(undefined);
          if (payload.id === forkTask.id)
            return Promise.resolve({
              state: 'idle',
              pending: 0,
              lastTurnEndedAt: Number(
                sessionStorage.getItem('ended') ?? now - 30_000,
              ),
            });
          if (payload.method === 'list') return Promise.resolve(rows);
          if (payload.method === 'listFavorites')
            return Promise.resolve({ ids: [] });
          if (payload.method === 'listSeen')
            return Promise.resolve({ since: now - 3_600_000, seen: seen() });
          if (payload.method === 'markSeen') {
            const p = payload.payload as { sessionId: string; at: number };
            const next = { ...seen(), [p.sessionId]: p.at };
            sessionStorage.setItem('seen', JSON.stringify(next));
            return Promise.resolve({ since: now - 3_600_000, seen: next });
          }
          if (payload.method === 'forkList')
            return Promise.resolve([
              {
                forkId: 'fork-7',
                harness: 'claude',
                sourceSessionId: 'src-1',
                rootSessionId: 'src-1',
                sourceTurn: 1,
                repoRoot: '/w/app',
                sourceCwd: '/w/app',
                cwd: forkCwd,
                worktree: forkCwd,
                baseCommit: 'abc123',
                baseIsTurnEnd: true,
                title: 'Add a login page (fork)',
                createdAt: now - 120_000,
                status: 'active',
              },
            ]);
          if (payload.method === 'forkCompare')
            return Promise.resolve({ error: 'Not in this test' });
          if (payload.method === 'computer')
            return Promise.resolve({ id: 'e2e-mac-abcd2345', name: 'E2E Mac' });
          if (payload.method === 'remoteStatus')
            return Promise.resolve({
              enabled: false,
              connected: false,
              registered: false,
              watching: 0,
            });
          return Promise.resolve(undefined);
        },
      };
    },
    [FORK_ROWS, NOW, FORK_CWD] as const,
  );
}

test('home shows Fork finished and opens compare', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await installForkNative(page);
  await page.goto('/');

  const item = page.locator('[data-id="inbox-fork-fork-7"]');
  await expect(item).toBeVisible();
  await expect(item).toContainText('Fork finished');
  await expect(item).toContainText('Add a login page (fork)');
  // Accent, never the amber of a question.
  const dot = item.locator('span[aria-hidden="true"]').first();
  await expect(dot).toHaveAttribute('style', /--h-accent\)/);
  await expect(dot).not.toHaveAttribute('style', /--h-warn/);
  await expect(page.locator('[data-id^="inbox-row-"]')).toHaveCount(0);
  await page
    .locator('[data-id="inbox"]')
    .screenshot({ path: info.outputPath('home-fork-finished.png') });

  await item.click();
  await expect(page).toHaveURL(
    new RegExp(
      `/compare/src-1/fork-7\\?.*acwd=${encodeURIComponent('/w/app')}.*bcwd=${encodeURIComponent(FORK_CWD)}`,
    ),
  );
  // Opening compare marks the fork seen, so Home no longer lists it.
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (
            JSON.parse(sessionStorage.getItem('seen') ?? '{}') as Record<
              string,
              number
            >
          )['fork-7'] !== undefined,
      ),
    )
    .toBe(true);
  // A side that finishes while compare is watched is marked seen again.
  const ended = await page.evaluate(() => {
    const at = Date.now();
    sessionStorage.setItem('ended', String(at));
    return at;
  });
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (
            JSON.parse(sessionStorage.getItem('seen') ?? '{}') as Record<
              string,
              number
            >
          )['fork-7'] ?? 0,
      ),
    )
    .toBeGreaterThan(ended);
  await page.goto('/');
  await expect(page.locator('[data-id="session-row-fork-7"]')).toBeVisible();
  await expect(page.locator('[data-id="inbox-fork-fork-7"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['390 px', { width: 390, height: 844 }],
] as const)
  test(`home names what a fork came from and its repo (${name})`, async ({
    page,
  }, info) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize(viewport);
    await installForkNative(page);
    await page.goto('/');
    const fork = page.locator('[data-id="session-row-fork-7"]');
    await expect(fork.locator('[data-id="fork-of-fork-7"]')).toHaveText(
      'Fork of Add a login page',
    );
    // The repo's folder, not the worktree's id: in the row and under "Waiting on you".
    await expect(fork).toContainText('app');
    await expect(fork).not.toContainText('7715ca53');
    const inbox = page.locator('[data-id="inbox-fork-fork-7"]');
    await expect(inbox).toContainText('app ·');
    await expect(inbox).not.toContainText('7715ca53');
    await expect(page.locator('[data-id="fork-of-fork-8"]')).toHaveText(
      'Discarded fork of Add a login page',
    );
    // The filter tabs stay inside their card; those that do not fit scroll.
    const card = await page.locator('[data-id="home-card"]').boundingBox();
    const tabs = await page
      .locator('[data-id="home-filters-box"]')
      .boundingBox();
    if (card === null || tabs === null) throw new Error('no tabs');
    expect(tabs.x).toBeGreaterThanOrEqual(card.x);
    expect(tabs.x + tabs.width).toBeLessThanOrEqual(card.x + card.width);
    const last = page.locator('[data-id="filter-largest"]');
    await last.click();
    await expect(last).toBeInViewport({ ratio: 0.9 });
    await page.screenshot({ path: info.outputPath('home-tabs.png') });
    await page.locator('[data-id="filter-all"]').click();
    // A session that is no fork has no such line.
    await expect(page.locator('[data-id="fork-of-src-1"]')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('home-forks.png') });
    await expectClean(page);
    // Deleting an active fork deletes its folder: said first. A settled one has none.
    const askDelete = async (id: string): Promise<void> => {
      await page.locator(`[data-id="menu-${id}"]`).click();
      await page.locator('[data-id="session-menu-delete"]').click();
      await expect(
        page.locator('[data-id="delete-session-modal"]'),
      ).toBeVisible();
    };
    await askDelete('fork-8');
    await expect(page.locator('[data-id="delete-session-fork"]')).toHaveCount(
      0,
    );
    await page.locator('[data-id="delete-session-cancel"]').click();
    await expect(page.locator('[data-id="delete-session-modal"]')).toHaveCount(
      0,
    );
    expect(errors).toEqual([]);
  });

test('app settings search across sections and persist on this device', async ({
  page,
}, info) => {
  await installScriptedNative(page, true);
  await page.goto('/');
  const byId = (id: string) => page.locator(`[data-id="${id}"]`);
  await byId('home-settings').click();
  await expect(byId('preference-theme-Auto')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.screenshot({
    path: info.outputPath('appearance.png'),
    animations: 'disabled',
  });
  await byId('preference-theme-Dark').click();
  const search = byId('settings-search').locator('input');
  await search.fill('chat');
  await expect(byId('preference-enter-Send')).toBeVisible();
  await expect(byId('preference-text-17')).toBeVisible();
  await search.fill('unmatched query');
  await expect(
    page.getByText('No matching settings.', { exact: false }),
  ).toBeVisible();
  await byId('settings-section-Sessions').click();
  await expect(search).toHaveValue('');
  await byId('preference-agent-Codex').click();
  await byId('preference-filter-Largest').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: info.outputPath('settings-mobile.png'),
    animations: 'disabled',
  });
  await byId('app-settings-close').click();
  await page.reload();
  await expect(byId('filter-largest')).toHaveAttribute('aria-selected', 'true');
  await byId('home-settings').click();
  await byId('settings-section-Appearance').click();
  await expect(byId('preference-theme-Dark')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.screenshot({
    path: info.outputPath('appearance-mobile.png'),
    animations: 'disabled',
  });
  await byId('app-settings-close').click();
  await byId('new-session').click();
  await expect(byId('new-session-harness-codex')).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('phone Home opens app settings even before a computer connects', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>)['__AUTH_TOKEN__'] =
      'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
  });
  await page.goto('/remote');
  await page.locator('[data-id="remote-home-settings"]').click();
  const popup = page.locator('[data-id="app-settings"]');
  await expect(popup).toBeVisible();
  await expect(popup.getByText('Default agent')).toHaveCount(0);
  await page.getByRole('button', { name: 'Sessions', exact: true }).click();
  await expect(popup.getByText('Default agent')).toBeVisible();
  await expect(popup.getByText('Sessions filter')).toHaveCount(0);
  await popup.locator('[data-id="settings-back"]').click();
  await expect(
    popup.getByRole('button', { name: 'Plugins & hooks' }),
  ).toBeVisible();
  await expect(
    popup.getByRole('button', { name: 'Context & memory' }),
  ).toBeVisible();
  expect(await popup.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await page.screenshot({
    path: info.outputPath('remote-settings.png'),
    animations: 'disabled',
  });
});

test('Proof appearance persists across reloads and keeps session actions visible', async ({
  page,
}, info) => {
  await installScriptedNative(page, true);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  const home = page.locator('[data-id="harness-home"]');
  const toggle = page.locator('[data-id="proof-theme"]');
  await expect(page.locator('[data-id="session-row-live-1"]')).toBeVisible();
  await expect(home).toHaveCSS('color-scheme', 'light');
  await page.screenshot({ path: info.outputPath('light.png') });
  await toggle.click();
  await expect(page.locator('[data-id="theme-Auto"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.locator('[data-id="theme-Dark"]').click();
  await page.reload();
  await expect(home).toHaveCSS('color-scheme', 'dark');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('[data-id="inbox-row-live-1"]')).toBeVisible();
  await expect(page.locator('[data-id="new-session"]')).toBeInViewport();
  await page.screenshot({ path: info.outputPath('dark.png') });
  await toggle.click();
  const dialog = page.locator('.proof-theme-dialog');
  await expect(dialog).toHaveCSS('background-color', 'rgb(36, 33, 34)');
  await expect(dialog.getByRole('heading')).toHaveCSS(
    'color',
    'rgb(247, 234, 222)',
  );
  for (const choice of ['Auto', 'Light', 'Dark']) {
    await expect(dialog.locator(`[data-id="theme-${choice}"]`)).toHaveCSS(
      'color',
      'rgb(247, 234, 222)',
    );
  }
  await page.screenshot({
    path: info.outputPath('theme-picker-dark.png'),
    animations: 'disabled',
  });
  await page.locator('[data-id="theme-Auto"]').click();
  await expect(home).toHaveCSS('color-scheme', 'light');
});

test('phone keeps the last list during a failed refresh and retries on reconnect', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>)['__AUTH_TOKEN__'] =
      'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
  });
  const computerId = 'desktop-123';
  await page.route('**/api/remoteComputers', (route) =>
    route.fulfill({
      json: {
        result: {
          computers: [
            {
              computerId,
              name: 'Desktop',
              lastSeen: Date.now(),
              status: 'online',
            },
          ],
        },
      },
    }),
  );
  let calls = 0;
  await page.route('**/api/remoteCall', async (route) => {
    const { input } = route.request().postDataJSON() as {
      input: { callId: string; viewerId: string; method: string };
    };
    if (input.method !== 'list')
      return route.fulfill({ json: { result: { delivered: 0 } } });
    calls++;
    if (calls === 2)
      return route.fulfill({ json: { result: { delivered: 0 } } });
    await route.fulfill({ json: { result: { delivered: 1 } } });
    const reply = {
      r: 'ugly-code/1',
      kind: 'reply',
      computerId,
      callId: input.callId,
      viewerId: input.viewerId,
      ok: true,
      result: {
        computer: { id: computerId, name: 'Desktop' },
        sessions: [
          {
            sessionId: 'abc',
            title: calls === 1 ? 'Original' : 'Updated',
            repo: 'project',
            lastActive: Date.now(),
            status: 'idle',
            pending: 0,
          },
        ],
      },
    };
    await page.evaluate((detail) => {
      window.dispatchEvent(
        new CustomEvent('push-notification-received', { detail }),
      );
    }, reply);
  });
  await page.goto('/remote');
  const row = page.locator('[data-id=remote-session-abc]');
  await expect(row).toContainText('Original');
  await page.locator('[data-id=remote-refresh]').click();
  await expect(page.locator('[data-id=remote-computer-state]')).toContainText(
    'Reconnecting',
  );
  await expect(row).toContainText('Original');
  await page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
  });
  await expect(row).toContainText('Updated');
});

test('Git search and inline review keep feedback private until confirmation', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.goto('/');
  const byId = (id: string) => page.locator('[data-id="' + id + '"]');
  await expect(byId('git-repo-/w/scratchpad')).toBeVisible();
  await expect(byId('git-repo-/w/detached')).toBeVisible();
  await expect(byId('git-repo-/w')).toHaveCount(0);
  await byId('home-search').locator('input').fill('relay');
  await expect(byId('git-repo-/w/scratchpad')).toHaveCount(0);
  await byId('git-repo-/w/relay').click();
  await byId('git-tab-Pull requests').click();
  await byId('git-item-248').click();
  await byId('git-line').last().click();
  await page.getByLabel('Line comment').fill('Retry after reconnect');
  await byId('git-back-to-pull-requests').click();
  await byId('git-item-248').click();
  await expect(page.getByLabel('Line comment')).toHaveValue(
    'Retry after reconnect',
  );
  await byId('git-preview-review').click();
  await expect(byId('git-workspace')).toContainText('Retry after reconnect');
  const reviews = () =>
    page.evaluate(() =>
      (
        window as unknown as {
          __nativeCalls: { payload?: { payload?: { op: string } } }[];
        }
      ).__nativeCalls.filter((c) => c.payload?.payload?.op === 'review'),
    );
  expect(await reviews()).toHaveLength(0);
  await byId('git-confirm-review').click();
  await expect(byId('git-workspace')).toContainText('Review submitted.');
  expect(await reviews()).toMatchObject([
    {
      payload: {
        payload: {
          head: 'a'.repeat(40),
          comments: [
            {
              path: 'retry.ts',
              side: 'RIGHT',
              line: 1,
              body: 'Retry after reconnect',
            },
          ],
        },
      },
    },
  ]);
});

test('Git creation on narrow displays invalidates comparison after a base change', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installScriptedNative(page, true);
  await page.goto('/');
  const byId = (id: string) => page.locator('[data-id="' + id + '"]');
  await byId('git-repo-/w/relay').click();
  await byId('git-tab-Pull requests').click();
  await byId('git-new-pull-request').click();
  await byId('git-title').locator('input').fill('Fix retries');
  await byId('git-compare-branches').click();
  await expect(byId('git-file-0')).toContainText('retry.ts');
  await byId('git-create-draft').click();
  await expect(byId('git-workspace')).toContainText('Publish retry → main');
  await byId('git-cancel').click();
  await byId('git-base').locator('input').fill('release');
  await expect(byId('git-file-0')).toHaveCount(0);
  await expect(byId('git-create-draft')).toBeDisabled();
});

test('Git local overview resumes the linked session without GitHub tabs', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const favorite = page.locator('[data-id="git-favorite-/w/overhaul"]');
  await favorite.click();
  await page.reload();
  await expect(favorite).toHaveAttribute('aria-pressed', 'true');
  const link = page.locator('[data-id^="git-repo-"]').first();
  await expect(link).toHaveAttribute('href', '/git?path=%2Fw%2Foverhaul');
  await link.click();
  await expect(page).toHaveURL(/\/git\?path=/);
  await page.reload();
  await expect(page.locator('[data-id="git-page"]')).toBeVisible();
  const repo = page.locator('[data-id="git-workspace"]');
  const panel = page.locator('[data-id="session-panel"]');
  await expect(panel).toBeVisible();
  await expect(
    panel.locator('[data-id="git-repo-/w/overhaul"]'),
  ).toHaveAttribute('aria-current', 'page');
  const sidebar = await panel.elementHandle();
  const entries = await page.evaluate(() => history.length);
  const other = panel.locator('[data-id="git-repo-/w/relay"]');
  await other.click();
  await expect(other).toHaveAttribute('aria-current', 'page');
  await expect(page).toHaveURL(/path=%2Fw%2Frelay/);
  await panel.locator('[data-id="git-repo-/w/overhaul"]').click();
  expect(await sidebar?.evaluate((el) => el.isConnected)).toBe(true);
  expect(await page.evaluate(() => history.length)).toBe(entries);
  const star = page.locator('[data-id="git-header-favorite-/w/overhaul"]');
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await star.click();
  await expect(favorite).toHaveAttribute('aria-pressed', 'false');
  await page.screenshot({ path: test.info().outputPath('git-page.png') });
  await panel.locator('[data-id="panel-collapse"]').click();
  await expect(panel).toBeHidden();
  await page.locator('[data-id="panel-toggle"]').click();
  await expect(panel).toBeVisible();
  await expect(repo).toContainText('Local only');
  await expect(repo.locator('[data-id="git-tab-Pull requests"]')).toHaveCount(
    0,
  );
  await repo.locator('[data-id="git-resume-live-1"]').click();
  await expect(page).toHaveURL(/\/s\/live-1/);
});

test('Git compares a fork against the selected upstream before creating a draft', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.goto('/');
  const id = (name: string) => page.locator('[data-id="' + name + '"]');
  await id('git-repo-/w/relay').click();
  await id('git-remote-upstream').click();
  await expect(id('git-workspace')).toContainText('base/relay');
  await id('git-tab-Pull requests').click();
  await id('git-new-pull-request').click();
  await id('git-source-origin').click();
  await id('git-title').locator('input').fill('Fix reconnect');
  await id('git-compare-branches').click();
  await expect(id('git-file-0')).toContainText('retry.ts');
  await id('git-create-draft').click();
  await expect(id('git-workspace')).toContainText('demo/relay → base/relay');
  await id('git-confirm-create').click();
  const calls = await page.evaluate(() =>
    (
      window as unknown as {
        __nativeCalls: { payload?: { payload?: { op: string } } }[];
      }
    ).__nativeCalls
      .map((c) => c.payload?.payload)
      .filter((p) => p?.op === 'compare' || p?.op === 'create'),
  );
  const refs = {
    remote: 'upstream',
    github: 'base/relay',
    headRemote: 'origin',
    headGithub: 'demo/relay',
  };
  expect(calls).toMatchObject([
    { ...refs, op: 'compare' },
    { ...refs, op: 'create', expectedUser: 'reviewer', draft: true },
  ]);
});

test('GitHub terminal connects, switches and confirms credential changes in searchable settings', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.goto('/');
  const id = (name: string) => page.locator('[data-id="' + name + '"]');
  await id('git-accounts').click();
  await id('github-sign-in').click();
  await expect(id('github-account')).toContainText('@reviewer');
  await page.keyboard.press('Escape');
  await id('home-settings').click();
  await id('settings-search').locator('input').fill('github');
  await id('github-reauth').click();
  await id('github-switch-other').click();
  await expect(id('github-account')).toContainText('@other');
  await id('github-setup').click();
  await id('github-confirm').click();
  await expect(id('github-account')).toContainText('Git now uses');
  await id('github-logout').click();
  await id('github-back').click();
  await id('github-logout').click();
  await id('github-confirm').click();
  await expect(id('github-sign-in')).toBeVisible();
  const calls = await page.evaluate(() =>
    (
      window as unknown as {
        __nativeCalls: {
          channel: string;
          payload: { cmd: string; args: string[] };
        }[];
      }
    ).__nativeCalls.filter((c) => c.channel.startsWith('terminal.')),
  );
  expect(calls.filter((c) => c.channel === 'terminal.close')).toHaveLength(5);
  expect(
    calls
      .filter((c) => c.channel === 'terminal.run')
      .map((c) => [c.payload.cmd, ...c.payload.args]),
  ).toEqual([
    ['gh', 'auth', 'login', '--hostname', 'github.com', '--clipboard'],
    ['gh', 'auth', 'refresh', '--hostname', 'github.com', '--clipboard'],
    ['gh', 'auth', 'switch', '--hostname', 'github.com', '--user', 'other'],
    ['gh', 'auth', 'setup-git', '--hostname', 'github.com'],
    ['gh', 'auth', 'logout', '--hostname', 'github.com', '--user', 'other'],
  ]);
});

test('GitHub sign-in allows cancellation and loads private repositories after authorization', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.goto('/');
  const id = (name: string) => page.locator('[data-id="' + name + '"]');
  await id('git-add').click();
  await id('git-clone').click();
  await id('github-use-code').click();
  await expect(id('github-device-code')).toHaveText('ABCD-1234');
  await expect(id('github-device-link')).toHaveAttribute(
    'href',
    'https://github.com/login/device',
  );
  await id('github-cancel').click();
  await id('github-use-code').click();
  await expect(id('github-account')).toContainText('@reviewer');
  await expect(id('git-search-result-demo/relay')).toContainText('Private');
});

test('GitHub picker fills the clone URL and waits for confirmation', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.goto('/');
  const id = (name: string) => page.locator('[data-id="' + name + '"]');
  await id('git-add').click();
  const dialog = page.locator('.git-add-dialog');
  await expect(dialog).toBeVisible();
  const size = () => dialog.evaluate((el) => [el.clientWidth, el.clientHeight]);
  const initial = await size();
  await id('git-clone').click();
  await expect(id('git-choose-folder')).toBeDisabled();
  expect(await size()).toEqual(initial);
  expect(
    await id('git-choose-folder').evaluate((el: HTMLElement) => el.offsetTop),
  ).toBe(
    await id('git-clone-submit').evaluate((el: HTMLElement) => el.offsetTop),
  );
  await page.screenshot({
    path: test.info().outputPath('git-add.png'),
    animations: 'disabled',
  });
  await id('git-search-toggle').click();
  await id('git-search-query').locator('input').fill('demo/relay');
  await id('git-search-submit').click();
  await id('git-search-result-demo/relay').click();
  await expect(id('git-url').locator('input')).toHaveValue(
    'https://github.com/demo/relay.git',
  );
  await id('git-choose-folder').click();
  await expect(id('new-session-start')).toBeVisible();
  expect(await size()).toEqual(initial);
  await id('new-session-start').click();
  await expect(id('clone-popup')).toContainText('/w/relay');
  await expect(id('git-clone-submit')).toBeEnabled();
  expect(
    await page.evaluate(() =>
      (
        window as unknown as {
          __nativeCalls: { payload?: { payload?: { op: string } } }[];
        }
      ).__nativeCalls.some((c) => c.payload?.payload?.op === 'clone'),
    ),
  ).toBe(false);
});

test('Git aligns commit subjects and gives the branch field a full row on phones', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/git?path=%2Fw%2Foverhaul');
  const id = (key: string) => page.locator('[data-id="' + key + '"]');
  await expect(id('git-tab-History')).toHaveCount(0);
  await id('git-tab-Changes').click();
  const first = page.getByText('First commit', { exact: true });
  const second = page.getByText('Second commit', { exact: true });
  await expect(first).toBeVisible();
  expect((await first.boundingBox())?.x).toEqual(
    (await second.boundingBox())?.x,
  );
  await expect(id('git-tab-Branches')).toHaveCount(0);
  await id('git-branches').click();
  await expect(id('git-branch-menu')).toContainText('Worktrees');
  const input = page.getByLabel('Local branch', { exact: true });
  await expect(input).toBeVisible();
  expect((await input.boundingBox())!.width).toBeGreaterThan(300);
  await id('git-local-next').click();
  await expect(input).toHaveValue('next');
  await expect(id('git-tree-/w/second checkout')).toHaveAttribute(
    'href',
    /git\?path=/,
  );
  await input.fill('feature/test');
  await expect(id('git-operation-create')).toBeEnabled();
  await page.keyboard.press('Escape');
  await id('navigation-menu').click();
  await expect(id('panel-manage')).toHaveAttribute('href', '/');
  await id('git-repo-/w/relay').click();
  await expect(page).toHaveURL(/path=%2Fw%2Frelay/);
  await expect(id('session-panel')).toHaveCount(0);
  await page.screenshot({
    path: test.info().outputPath('git-mobile.png'),
    animations: 'disabled',
  });
});

test('Git fills the available code pane below the safe area', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/git?path=%2Fw%2Foverhaul');
  await page.addStyleTag({
    content:
      ':root{--safe-area-inset-top:24px!important;--safe-area-inset-bottom:10px!important}',
  });
  const id = (key: string) => page.locator('[data-id="' + key + '"]');
  await expect(id('proof-theme')).toHaveCount(0);
  await id('git-tab-Code').click();
  await expect(id('git-branches')).toBeVisible();
  await expect(id('git-code-pane')).toBeVisible();
  const pane = (await id('git-code-pane').boundingBox())!;
  const content = (await id('git-page').boundingBox())!;
  expect(content.y).toBeGreaterThanOrEqual(24);
  expect(pane.width).toEqual(content.width);
  expect(pane.y + pane.height).toBeCloseTo(834, 0);
});

test('Git and session selections share a sidebar and highlight', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/s/live-1?cwd=%2Fw%2Foverhaul');
  const id = (key: string) => page.locator('[data-id="' + key + '"]');
  const panel = id('session-panel');
  const session = id('panel-row-live-1');
  const repo = id('git-repo-/w/overhaul');
  await expect(session).toHaveAttribute('aria-current', 'page');
  const sidebar = await panel.elementHandle();
  const historyLength = await page.evaluate(() => history.length);
  const marker = panel.locator('.h-selection');
  const rect = await marker.elementHandle();
  await expect(repo).toHaveAttribute('href', '/git?path=%2Fw%2Foverhaul');
  const path = panel.locator('span[title$="/final-repo"]');
  await expect(path).toHaveText(/^\/w\/.+….*final-repo$/);
  const star = id('git-favorite-/w/overhaul').locator('svg');
  await expect(star).toHaveCSS('opacity', '0');
  await repo.hover();
  await expect(star).toHaveCSS('opacity', '1');
  await expect(repo.locator('..')).toHaveCSS('border-bottom-width', '0px');
  const padding = await session.evaluate((el) => getComputedStyle(el).padding);
  await expect(repo).toHaveCSS('padding', padding);
  await repo.click();
  await expect(id('git-page')).toBeVisible();
  await expect(repo).toHaveAttribute('aria-current', 'page');
  await expect
    .poll(async () =>
      Math.abs(
        (await marker.boundingBox())!.y -
          (await repo.locator('..').boundingBox())!.y,
      ),
    )
    .toBeLessThan(1);
  await session.click();
  await expect(page).toHaveURL(/\/s\/live-1/);
  await expect(session).toHaveAttribute('aria-current', 'page');
  await expect
    .poll(async () =>
      Math.abs(
        (await marker.boundingBox())!.y - (await session.boundingBox())!.y,
      ),
    )
    .toBeLessThan(1);
  expect(await sidebar?.evaluate((el) => el.isConnected)).toBe(true);
  expect(await rect?.evaluate((el) => el.isConnected)).toBe(true);
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
});
test('Git header and tabs keep their bounds while switching views', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/git?path=%2Fw%2Frelay');
  const id = (key: string) => page.locator('[data-id="' + key + '"]');
  await expect(id('git-tab-Issues')).toBeEnabled();
  for (const width of [1440, 1230, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const header = await id('git-header').boundingBox();
    const tabs = await page.locator('.git-view-tabs').boundingBox();
    for (const tab of ['Code', 'Changes', 'Issues', 'Overview']) {
      await id('git-tab-' + tab).click();
      await expect(id('git-tab-' + tab)).toBeEnabled();
      expect(await id('git-header').boundingBox()).toEqual(header);
      expect(await page.locator('.git-view-tabs').boundingBox()).toEqual(tabs);
      if (tab === 'Code') {
        await expect(id('code-files-scroll')).toBeVisible();
        await expect(id('code-scope-changed')).toHaveCount(0);
      }
    }
  }
});

test('Git Code opens Markdown in the editor and embedded UGM geometry in the viewer', async ({
  page,
}) => {
  await installScriptedNative(page, true, {
    'README.md': '# Wind-Up Brigade',
    'robot.ugm': Buffer.from(triangle()).toString('latin1'),
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/git?path=%2Fw%2Foverhaul');
  const id = (key: string) => page.locator('[data-id="' + key + '"]');
  await id('git-tab-Code').click();
  await id('code-tree-file-/w/overhaul/README.md').click({ timeout: 7000 });
  await expect(id('file-markdown-editor').locator('h1')).toHaveText(
    'Wind-Up Brigade',
  );
  await id('code-mode-raw').click();
  await expect(id('code-editor')).toContainText('# Wind-Up Brigade');
  await id('code-tree-file-/w/overhaul/robot.ugm').click();
  await expect(id('ugm-stats')).toContainText('Geometry only');
});
