import { expect, test, type Page } from '@playwright/test';
import { scriptedSocket } from './helpers/scriptedSocket';
import { expectClean } from 'ugly-app/playwright';

// A session whose chat shows no edit at all (what is left after a compaction) but that
// wrote files by shell and committed them: Code and Changes list the same files, and an
// empty list never claims more than is known.
const SID = 'work-1';
const CWD = '/w';
const TASK = `harness:claude:${SID}`;

const file = (path: string, body: string[]): string =>
  [
    `diff --git a/${path} b/${path}`,
    'index 1111111..2222222 100644',
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1 +1,${body.length} @@`,
    ...body,
    '',
  ].join('\n');

const SNAPSHOT = {
  sessionId: SID,
  cwd: CWD,
  harness: 'claude',
  state: 'idle',
  items: [
    { kind: 'user', id: 'u1', turn: 1, text: 'Ship it.' },
    {
      kind: 'tool',
      id: 't1',
      turn: 1,
      name: 'Bash',
      input: { command: 'cd app && git commit -m "Ship"' },
      status: 'done',
      paths: [],
    },
    { kind: 'assistant', id: 'a1', turn: 1, text: 'Shipped.' },
    { kind: 'turnEnd', id: 'e1', turn: 1, paths: [] },
  ],
  pending: [],
  streamingText: '',
  usage: {},
  slashCommands: [],
  model: 'opus',
  turn: 1,
  queued: [],
};
const WORK = {
  files: [
    { path: '/w/app/a.ts', change: 'edited', committed: true },
    { path: '/w/app/draft.ts', change: 'new', committed: false },
    { path: '/w/lib/b.ts', change: 'new', committed: true },
  ],
  filesOmitted: 0,
  moved: [],
  absent: ['/w/lib/old.ts'],
  absentInside: 1,
  commands: 9,
};
const REPOS = {
  kind: 'multi',
  partial: false,
  repos: [
    { root: '/w/app', touched: 2, dirty: 1 },
    { root: '/w/lib', touched: 2, dirty: 0 },
  ],
};
const DIFFS = {
  '/w/app': {
    diff: file('a.ts', ['-one', '+two']) + file('draft.ts', ['-', '+a draft']),
    committed: ['a.ts'],
  },
  '/w/lib': { diff: file('b.ts', ['-', '+b']), committed: ['b.ts'] },
};

async function install(
  page: Page,
  o: { work?: object; repos?: object } = {},
): Promise<void> {
  await page.addInitScript(
    ([snapshot, taskId, work, repos, diffs]) => {
      const w = window as unknown as Record<string, unknown>;
      w['__AUTH_TOKEN__'] =
        'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
      let tasks: object[] = [];
      w['UglyNative'] = {
        platform: 'desktop',
        subscribe: () => () => undefined,
        invoke: (
          channel: string,
          p: {
            id?: string;
            method?: string;
            payload?: {
              cwd?: string;
              path?: string;
              kind?: string;
              scope?: { kind: string; sha?: string };
            };
          },
        ) => {
          const ok = (v: unknown): Promise<unknown> => Promise.resolve(v);
          if (channel === 'fs.realpath')
            return ok({ path: (p as { path: string }).path });
          if (channel === 'fs.readFileBytes') return ok({ data: 'a draft' });
          if (channel === 'fs.stat')
            return ok({
              isFile: true,
              isDirectory: false,
              size: 7,
              mtimeMs: 100,
            });
          if (channel === 'permissions.query')
            return ok({
              granted: {
                fs: 'granted',
                process: 'granted',
                terminal: 'granted',
              },
            });
          if (channel === 'cli.status')
            return ok({
              home: '/Users/u',
              platform: 'darwin',
              path: '/Users/u/.local/bin/claude',
              version: '2.1.0',
              managed: false,
            });
          if (channel === 'fs.readFileBytes')
            return ok({ data: 'export {};\n' });
          if (channel === 'fs.stat')
            return ok({
              size: 11,
              isDirectory: false,
              isFile: true,
              mtimeMs: 1,
            });
          if (channel === 'fs.readdir') return ok({ entries: [] });
          if (channel === 'task.enum') return ok({ tasks });
          if (channel === 'task.start') {
            tasks = [...tasks, { ...p, status: 'running' }];
            return ok({ id: p.id });
          }
          if (channel !== 'task.call') return ok(undefined);
          if (p.id === taskId)
            return ok(
              p.method === 'attach'
                ? snapshot
                : p.method === 'recoveries'
                  ? []
                  : { state: 'idle', pending: 0 },
            );
          if (p.id !== 'harness-index')
            return Promise.reject(new Error('unknown task'));
          if (p.method === 'codeReview') {
            const info = {
              sha: 'a'.repeat(40),
              subject: 'Ship',
              date: '2026-12-21T10:00:00Z',
              author: 'Ada',
            };
            if (p.payload?.kind === 'blob')
              return ok({ kind: 'blob', text: 'two' });
            if (p.payload?.kind === 'tree')
              return ok({ kind: 'tree', entries: [] });
            if (p.payload?.kind === 'log')
              return ok({
                kind: 'log',
                commits: [
                  { ...info, sha: 'b'.repeat(40), subject: 'Older change' },
                ],
                more: false,
              });
            const roots = (repos as typeof REPOS).repos;
            return ok({
              kind: 'projects',
              projects: roots.map(({ root }, i) => ({
                root,
                active: root,
                trees: [
                  { root, label: 'main' },
                  { root: root + '-wt', label: 'another' },
                ],
                commits: i ? [] : [info],
              })),
            });
          }
          if (p.method === 'sessionWork') return ok(work);
          if (p.method === 'repos') return ok(repos);
          if (p.method === 'changedSince') return ok({ changes: null });
          if (p.method === 'diff' && p.payload?.scope?.kind === 'uncommitted') {
            const root = p.payload.cwd;
            if (root !== '/w/app') return ok({ diff: '' });
            const f =
              (work as typeof WORK).files
                .find((f) => f.path.includes('summaryTable'))
                ?.path.slice(7) ?? 'draft.ts';
            return ok({
              diff: [
                'diff --git a/' + f + ' b/' + f,
                '--- a/' + f,
                '+++ b/' + f,
                '@@ -1 +1 @@',
                '-old draft',
                '+a draft',
                '',
              ].join('\n'),
            });
          }
          if (p.method === 'diff')
            return ok(
              (diffs as Record<string, unknown>)[p.payload?.cwd ?? ''] ?? {
                diff: '',
              },
            );
          return ok([]);
        },
      };
    },
    [SNAPSHOT, TASK, o.work ?? WORK, o.repos ?? REPOS, DIFFS] as const,
  );
}

const go = async (page: Page, width: number): Promise<void> => {
  await scriptedSocket(page);
  await page.setViewportSize({ width, height: 844 });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await expect(page.locator('[data-id="assistant-a1"]')).toBeVisible();
};

for (const width of [1280, 390])
  test(`Code selects a session commit or current edits (${width})`, async ({
    page,
  }) => {
    await install(page);
    await go(page, width);
    const at = (id: string) => page.locator('[data-id="' + id + '"]');
    await at('tab-code').click();
    await expect(at('tab-changes')).toHaveCount(0);
    await expect(at('code-file-/w/app/draft.ts')).toBeVisible();
    await expect(at('code-file-/w/app/a.ts')).toHaveCount(0);
    await at('include-/w/app/draft.ts').click();
    await at('commit-open-/w/app').click();
    await expect(at('commit-modal')).toContainText('draft.ts');
    await at('commit-cancel').click();
    await at('code-file-/w/app/draft.ts').click();
    await expect(page.locator('.cm-git-added')).toContainText('a draft');
    await expect(page.locator('.cm-git-removed')).toBeVisible();
    await expect(page.locator('.cm-content')).toHaveAttribute(
      'contenteditable',
      'true',
    );
    await at('format-git').click();
    await expect(at('git-patch')).toContainText('-old draft');
    await at('format-source').click();
    if (width < 600) await at('code-files-toggle').click();
    const commit = at('commit-' + 'a'.repeat(40));
    await commit.click();
    if (width < 600) await at('code-files-toggle').click();
    await at('code-file-/w/app/a.ts').click();
    await expect(page.locator('.cm-content')).toContainText('two');
    await expect(page.locator('.cm-content')).toHaveAttribute(
      'contenteditable',
      'false',
    );
    await expect(at('code-save')).toHaveCount(0);
    if (width < 600) await at('code-files-toggle').click();
    await at('history-toggle').click();
    await expect(
      page.getByText('Older change', { exact: false }).first(),
    ).toBeVisible();
    await commit.click();
    if (width < 600) await at('code-files-toggle').click();
    await expect(at('uncommitted')).toHaveAttribute('aria-pressed', 'true');
    await expect(at('code-file-/w/app/a.ts')).toHaveCount(0);
    await expect(at('code-file-/w/app/draft.ts')).toBeVisible();
    await page.waitForTimeout(500);
    await expectClean(page);
    await page.screenshot({
      path: `test-results/session-work-code-${width}.png`,
    });
  });

test('with nothing found, the tabs say what is known, not "Nothing has changed yet"', async ({
  page,
}) => {
  await install(page, {
    work: { ...WORK, files: [], absent: [], absentInside: 0 },
    repos: { ...REPOS, repos: [] },
  });
  await go(page, 1280);
  await page.getByRole('tab', { name: /^Code/ }).click();
  const empty = page.locator('[data-id="code-files-empty"]');
  await expect(empty).toContainText('It ran 9 commands');
  await expect(empty).not.toContainText('Nothing has changed yet');
});

test('a long path keeps its file name in view', async ({ page }) => {
  const path = '/w/app/client/features/reports/monthly/summaryTable.tsx';
  await install(page, {
    work: { ...WORK, files: [{ path, change: 'edited', committed: true }] },
  });
  await go(page, 1280);
  await page.getByRole('tab', { name: /^Code/ }).click();
  const row = page.locator(`[data-id="code-file-${path}"]`);
  const name = row.getByText('summaryTable.tsx', { exact: true });
  await expect(name).toBeVisible();
  // Not cut: all of its text fits in its box, and the folder gave way.
  expect(await name.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  const folder = row.getByText('client/features/reports/monthly');
  expect(await folder.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
    true,
  );
});
