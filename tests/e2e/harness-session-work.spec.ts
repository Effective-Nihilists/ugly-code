import { expect, test, type Page } from '@playwright/test';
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
          p: { id?: string; method?: string; payload?: { cwd?: string } },
        ) => {
          const ok = (v: unknown): Promise<unknown> => Promise.resolve(v);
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
          if (p.method === 'sessionWork') return ok(work);
          if (p.method === 'repos') return ok(repos);
          if (p.method === 'changedSince') return ok({ changes: null });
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
  await page.setViewportSize({ width, height: 844 });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await expect(page.locator('[data-id="assistant-a1"]')).toBeVisible();
};

for (const width of [1280, 390])
  test(`Code and Changes agree on committed and shell-written work (${width})`, async ({
    page,
  }) => {
    await install(page);
    await go(page, width);
    await page.getByRole('tab', { name: /^Code/ }).click();
    const rows = page.locator('[data-id^="code-file-"]');
    await expect(rows).toHaveText([
      /app\/a\.ts.*edited/,
      /app\/draft\.ts.*new/,
      /lib\/b\.ts.*new/,
    ]);
    await expect(page.locator('[data-id="code-files-note"]')).toContainText(
      '1 file it changed is not here now',
    );
    await page.waitForTimeout(400);
    await expectClean(page);
    await page.screenshot({
      path: `test-results/session-work-code-${width}.png`,
    });

    await page.getByRole('tab', { name: /^Changes/ }).click();
    await expect(page.locator('[data-id="committed-a.ts"]')).toBeVisible();
    await expect(page.locator('[data-id="diff-file-draft.ts"]')).toBeVisible();
    await expect(page.locator('[data-id="committed-draft.ts"]')).toHaveCount(0);
    await expect(page.locator('[data-id="changes-committed"]')).toHaveText(
      '1 committed',
    );
    await page.waitForTimeout(400);
    await expectClean(page);
    await page.screenshot({
      path: `test-results/session-work-changes-${width}.png`,
    });
    // Only what is not committed yet can be.
    await page.locator('[data-id="commit-open"]').click();
    await expect(page.locator('[data-id="commit-modal"]')).toContainText(
      '1 file will be committed.',
    );
    await page.locator('[data-id="commit-cancel"]').click();
    await page.locator('[data-id="changes-repo-lib"]').click();
    await expect(page.locator('[data-id="committed-b.ts"]')).toBeVisible();
    await expect(page.locator('[data-id="commit-open"]')).toBeDisabled();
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
  await page.getByRole('tab', { name: /^Changes/ }).click();
  await expect(page.locator('[data-id="changes-no-repos"]')).toContainText(
    'It ran 9 commands',
  );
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
  const folder = row.getByText('app/client/features/reports/monthly/');
  expect(await folder.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(
    true,
  );
});
