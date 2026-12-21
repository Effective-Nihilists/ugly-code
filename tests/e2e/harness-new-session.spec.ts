import { expect, test, type Page } from '@playwright/test';
import { expectClean } from 'ugly-app/playwright';

// The New session popup against a scripted UglyNative: the harness-index task
// answers pickerStart / listDir / findRepos / setLastFolder from a fake tree.
const HOME = '/Users/t';
const TREE: Record<
  string,
  { name: string; isRepo: boolean; branch?: string }[]
> = {
  '/Users/t': [
    { name: 'code', isRepo: false },
    { name: 'Documents', isRepo: false },
  ],
  '/Users/t/code': [{ name: 'tool', isRepo: true, branch: 'trunk' }],
  '/Users/t/code/tool': [],
  '/Users/t/Documents': [{ name: 'GitHub', isRepo: false }],
  '/Users/t/Documents/GitHub': [
    { name: 'alpha', isRepo: true, branch: 'main' },
    { name: 'beta', isRepo: true, branch: 'dev' },
    { name: 'scratch', isRepo: false },
  ],
  '/Users/t/Documents/GitHub/alpha': [{ name: 'src', isRepo: false }],
  '/Users/t/Documents/GitHub/beta': [],
  '/Users/t/Documents/GitHub/scratch': [],
};
const REPOS = [
  {
    path: '/Users/t/Documents/GitHub/beta',
    name: 'beta',
    branch: 'dev',
    lastUsed: Date.now() - 60_000,
  },
  {
    path: '/Users/t/Documents/GitHub/alpha',
    name: 'alpha',
    branch: 'main',
    mtime: 2,
  },
];
const LATER = {
  path: '/Users/t/code/tool',
  name: 'tool',
  branch: 'trunk',
  mtime: 1,
};

async function install(
  page: Page,
  start: string,
  harness?: 'claude' | 'codex',
): Promise<void> {
  await page.addInitScript(
    ([tree, repos, later, home, startAt, lastHarness]) => {
      const w = window as unknown as Record<string, unknown>;
      w['__AUTH_TOKEN__'] =
        'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
      const calls: { method: string; payload: unknown }[] = [];
      w['__folderCalls'] = calls;
      let finds = 0;
      const tasks: {
        id: string;
        status: string;
        entry: string;
        kind: string;
      }[] = [];
      const parent = (p: string): string | null =>
        p === '/' ? null : p.slice(0, p.lastIndexOf('/')) || '/';
      const repoInfo = (p: string): { isRepo: boolean; branch?: string } => {
        const par = parent(p);
        const e =
          par !== null
            ? tree[par]?.find((x) => `${par}/${x.name}` === p)
            : undefined;
        return e
          ? { isRepo: e.isRepo, ...(e.branch ? { branch: e.branch } : {}) }
          : { isRepo: false };
      };
      w['UglyNative'] = {
        platform: 'desktop',
        subscribe: () => () => undefined,
        invoke: (
          channel: string,
          payload: {
            id?: string;
            method?: string;
            payload?: { path?: string };
            cli?: string;
          },
        ) => {
          if (channel === 'cli.status')
            return Promise.resolve({
              path: payload.cli === 'codex' ? '/opt/codex/bin/codex' : null,
            });
          if (channel === 'task.enum') return Promise.resolve({ tasks });
          if (channel === 'task.start') {
            const p = payload as unknown as {
              id: string;
              entry: string;
              kind: string;
            };
            tasks.push({
              id: p.id,
              status: 'running',
              entry: p.entry,
              kind: p.kind,
            });
            return Promise.resolve({ id: p.id });
          }
          if (channel === 'permissions.query')
            return Promise.resolve({
              granted: { fs: 'granted', process: 'granted' },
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
          if (channel === 'task.call') {
            const m = payload.method ?? '';
            calls.push({ method: m, payload: payload.payload });
            if (m === 'list') return Promise.resolve([]);
            if (m === 'pickerStart')
              return Promise.resolve({
                home,
                start: startAt,
                ...(lastHarness !== '' ? { harness: lastHarness } : {}),
              });
            if (m === 'listDir') {
              const p = payload.payload?.path ?? '';
              const entries = tree[p];
              if (!entries)
                return Promise.resolve({ error: `Folder not found: ${p}` });
              return Promise.resolve({
                path: p,
                parent: parent(p),
                ...repoInfo(p),
                entries: entries.map((e) => ({
                  name: e.name,
                  isDir: true,
                  isRepo: e.isRepo,
                  ...(e.branch ? { branch: e.branch } : {}),
                })),
              });
            }
            if (m === 'findRepos') {
              finds++;
              return Promise.resolve(
                finds === 1
                  ? { repos, scannedAt: 1, refreshing: true }
                  : {
                      repos: [...repos, later],
                      scannedAt: 2,
                      refreshing: false,
                    },
              );
            }
            if (m === 'setLastFolder') return Promise.resolve({ ok: true });
          }
          return Promise.resolve(undefined);
        },
      };
    },
    [TREE, REPOS, LATER, HOME, start, harness ?? ''] as const,
  );
}

async function openPopup(page: Page): Promise<void> {
  await page.goto('/');
  // Checked before the popup opens: a modal always overlaps the page under it.
  await expect(page.locator('[data-id="new-session"]')).toBeVisible();
  await expectClean(page);
  await page.locator('[data-id="new-session"]').click();
  await expect(page.locator('[data-id="new-session-popup"]')).toBeVisible();
}

test('opens at the last folder, lists local repos, and starts in the chosen folder', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await install(page, '/Users/t/Documents/GitHub');
  await page.setViewportSize({ width: 1280, height: 760 });
  await openPopup(page);

  const crumbs = page.locator('[data-id="new-session-crumbs"]');
  await expect(crumbs).toHaveText(/~\s*\/\s*Documents\s*\/\s*GitHub/);
  await expect(
    page.locator('[data-id="new-session-folder-alpha"]'),
  ).toContainText('git · main');
  await expect(page.locator('[data-id="new-session-path"] input')).toHaveValue(
    '~/Documents/GitHub',
  );

  // Session repos first; the background rescan adds the rest.
  const repoRows = page.locator(
    '[data-id^="new-session-repo-"][aria-label^="Use "]',
  );
  await expect(repoRows).toHaveCount(3, { timeout: 10_000 });
  await expect(repoRows.first()).toHaveAttribute('aria-label', 'Use beta');

  await page.screenshot({ path: 'test-results/new-session-picker.png' });

  // Search filters by name and path.
  await page.locator('[data-id="new-session-repo-search"] input').fill('code');
  await expect(repoRows).toHaveCount(1);
  await expect(repoRows.first()).toHaveAttribute('aria-label', 'Use tool');
  await page.locator('[data-id="new-session-repo-search"] input').fill('');

  // A non-repo folder can be chosen, with a muted note.
  await page.locator('[data-id="new-session-folder-scratch"]').click();
  await expect(page.locator('[data-id="new-session-not-repo"]')).toBeVisible();
  await page.locator('[data-id="new-session-up"]').click();
  await expect(page.locator('[data-id="new-session-not-repo"]')).toBeVisible();
  await expect(page.locator('[data-id="new-session-path"] input')).toHaveValue(
    '~/Documents/GitHub',
  );

  // Typed paths expand ~ and report a missing folder.
  await page.locator('[data-id="new-session-path"] input').fill('~/nope');
  await page.locator('[data-id="new-session-go"]').click();
  await expect(page.locator('[data-id="new-session-dir-error"]')).toContainText(
    'Folder not found',
  );
  await page.locator('[data-id="new-session-path"] input').fill('~/code');
  await page.locator('[data-id="new-session-path"] input').press('Enter');
  await expect(
    page.locator('[data-id="new-session-folder-tool"]'),
  ).toBeVisible();
  await expect(page.locator('[data-id="new-session-dir-error"]')).toHaveCount(
    0,
  );

  // Picking a repo from the list selects it.
  await page.locator('[data-id="new-session-repo-alpha"]').click();
  await expect(page.locator('[data-id="new-session-chosen"]')).toContainText(
    '~/Documents/GitHub/alpha',
  );
  await expect(page.locator('[data-id="new-session-not-repo"]')).toHaveCount(0);

  await page.locator('[data-id="new-session-start"]').click();
  await expect(page).toHaveURL(
    /\/s\/[^?]+\?.*cwd=%2FUsers%2Ft%2FDocuments%2FGitHub%2Falpha/,
  );
  const calls = await page.evaluate(
    () =>
      (
        window as unknown as {
          __folderCalls: { method: string; payload: unknown }[];
        }
      ).__folderCalls,
  );
  expect(
    calls.filter((c) => c.method === 'setLastFolder').map((c) => c.payload),
  ).toEqual([{ path: '/Users/t/Documents/GitHub/alpha', harness: 'claude' }]);
  expect(errors).toEqual([]);
});

test('the Claude / Codex switch starts a Codex session and is remembered', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await install(page, '/Users/t/Documents/GitHub');
  await page.setViewportSize({ width: 1280, height: 760 });
  await openPopup(page);

  const claude = page.locator('[data-id="new-session-harness-claude"]');
  const codex = page.locator('[data-id="new-session-harness-codex"]');
  await expect(claude).toHaveAttribute('aria-selected', 'true');
  await codex.click();
  await expect(codex).toHaveAttribute('aria-selected', 'true');
  // Codex is found, so no install note.
  await expect(page.locator('[data-id="new-session-no-codex"]')).toHaveCount(0);
  await expect(page.locator('[data-id="new-session-no-claude"]')).toHaveCount(
    0,
  );
  await page.locator('[data-id="new-session-folder-scratch"]').click();
  await expect(page.locator('[data-id="new-session-not-repo"]')).toContainText(
    'Codex can still work here',
  );
  await page.locator('[data-id="new-session-up"]').click();
  await page.locator('[data-id="new-session-repo-alpha"]').click();
  await page.screenshot({ path: 'test-results/new-session-codex.png' });
  await page.locator('[data-id="new-session-start"]').click();
  await expect(page).toHaveURL(/\/s\/[^?]+\?.*h=codex/);
  const calls = await page.evaluate(
    () =>
      (
        window as unknown as {
          __folderCalls: { method: string; payload: unknown }[];
        }
      ).__folderCalls,
  );
  expect(
    calls.filter((c) => c.method === 'setLastFolder').map((c) => c.payload),
  ).toEqual([{ path: '/Users/t/Documents/GitHub/alpha', harness: 'codex' }]);
  expect(errors).toEqual([]);
});

test('opens on the agent picked last time', async ({ page }) => {
  await install(page, '/Users/t/Documents/GitHub', 'codex');
  await openPopup(page);
  await expect(
    page.locator('[data-id="new-session-harness-codex"]'),
  ).toHaveAttribute('aria-selected', 'true');
});

test('falls back to the home folder when the last folder is gone', async ({
  page,
}) => {
  await install(page, '/Users/t/deleted');
  await openPopup(page);
  await expect(page.locator('[data-id="new-session-crumbs"]')).toHaveText('~');
  await expect(
    page.locator('[data-id="new-session-folder-Documents"]'),
  ).toBeVisible();
  await expect(page.locator('[data-id="new-session-dir-error"]')).toHaveCount(
    0,
  );
});
