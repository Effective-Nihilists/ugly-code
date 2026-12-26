import { expectSessionLayout } from './helpers/sessionLayout';
import { scriptedSocket } from './helpers/scriptedSocket';
import { expect, test, type Page } from '@playwright/test';

// The session page's left panel against a scripted UglyNative: five sessions, one
// in each state. Seen state and favorites live in localStorage, standing in for
// ~/.ugly-code/seen.json and favorites.json.
const NOW = Date.now();
const SINCE = NOW - 3_600_000;
const row = (
  sessionId: string,
  title: string,
  repo: string,
  lastActive: number,
  status: string,
) => ({
  sessionId,
  harness: sessionId === 'old-5' ? 'codex' : 'claude',
  title,
  cwd: `/w/${repo}`,
  branch: 'main',
  lastActive,
  diskBytes: 1_000_000,
  status,
});
const ROWS = [
  row(
    'cur-1',
    'Lead form: dedupe Meta leads',
    'overhaul',
    NOW - 30_000,
    'idle',
  ),
  row(
    'ask-2',
    'Approve the migration for invoices',
    'ugly-bot',
    NOW - 90_000,
    'idle',
  ),
  row(
    'work-3',
    'Voxel water shader pass',
    'all-mine-sky',
    NOW - 120_000,
    'idle',
  ),
  // Finished after seen-tracking began and never opened: New.
  row(
    'done-4',
    'Studio sync conflicts',
    'ugly-studio',
    NOW - 60_000,
    'not_running',
  ),
  // Its turn ended but a background sub-agent still runs: Working.
  // A fork: its own folder is a worktree named by an id.
  {
    ...row('bg-6', 'Background audit', 'ugly-chat', NOW - 150_000, 'idle'),
    cwd: '/Users/me/.ugly-code/forks/7715ca53-dab6',
    fork: {
      sourceSessionId: 'old-5',
      rootSessionId: 'old-5',
      status: 'active',
      sourceTitle: 'Pinned: release checklist',
      repoRoot: '/w/ugly-chat',
    },
  },
  // Finished before seen-tracking began: counts as seen.
  row(
    'old-5',
    'Pinned: release checklist',
    'ugly-app',
    NOW - 2 * 86_400_000,
    'not_running',
  ),
];
const LIVE: Record<
  string,
  {
    state: string;
    pending: number;
    updatePreview?: string;
    agents?: number;
    turnStartedAt?: number;
    lastTurnEndedAt?: number;
  }
> = {
  'cur-1': {
    state: 'idle',
    pending: 0,
    turnStartedAt: NOW - 95000,
    lastTurnEndedAt: NOW - 30000,
  },
  'ask-2': {
    state: 'needs_you',
    pending: 1,
    updatePreview: 'Should I apply the **migration** to `staging`?',
  },
  'work-3': { state: 'running', pending: 0, turnStartedAt: NOW - 5000 },
  'bg-6': { state: 'idle', pending: 0, agents: 1 },
};

async function installScriptedNative(page: Page): Promise<void> {
  await scriptedSocket(page);
  await page.addInitScript(
    ([rows, live, since]) => {
      const w = window as unknown as Record<string, unknown>;
      w['__AUTH_TOKEN__'] =
        'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
      const liveMap = live as Record<
        string,
        { state: string; pending: number }
      >;
      w['finishWork'] = () => {
        liveMap['work-3'] = { state: 'idle', pending: 0 };
      };
      const allRows = rows as {
        sessionId: string;
        cwd: string;
        title?: string;
      }[];
      const started = (): {
        id: string;
        status: string;
        entry: string;
        kind: string;
      }[] => {
        const raw = sessionStorage.getItem('tasks');
        const extra =
          raw === null
            ? []
            : (JSON.parse(raw) as {
                id: string;
                status: string;
                entry: string;
                kind: string;
              }[]);
        const base = Object.keys(liveMap).map((id) => ({
          id: `harness:claude:${id}`,
          status: 'running',
          entry: 'x',
          kind: 'harness-proxy',
        }));
        return [
          ...base,
          ...extra.filter((t) => !base.some((b) => b.id === t.id)),
        ];
      };
      const seen = (): { since: number; seen: Record<string, number> } =>
        JSON.parse(
          localStorage.getItem('seen') ?? JSON.stringify({ since, seen: {} }),
        ) as { since: number; seen: Record<string, number> };
      w['UglyNative'] = {
        platform: 'desktop',
        subscribe: () => () => undefined,
        invoke: (
          channel: string,
          payload: {
            id?: string;
            method?: string;
            payload?: Record<string, unknown>;
          },
        ) => {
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
          // Claude Code's binary (and any file) exists.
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
            return Promise.resolve({ tasks: started() });
          if (channel === 'task.start') {
            const p = payload as unknown as {
              id: string;
              entry: string;
              kind: string;
            };
            const raw = sessionStorage.getItem('tasks');
            const all = (
              raw === null ? [] : (JSON.parse(raw) as unknown[])
            ).concat([
              { id: p.id, status: 'running', entry: p.entry, kind: p.kind },
            ]);
            sessionStorage.setItem('tasks', JSON.stringify(all));
            return Promise.resolve({ id: p.id });
          }
          if (
            channel === 'task.call' &&
            payload.id?.startsWith('harness:claude:') === true
          ) {
            const sid = payload.id.slice('harness:claude:'.length);
            const st = liveMap[sid] ?? { state: 'idle', pending: 0 };
            if (payload.method === 'status')
              return Promise.resolve(
                sid === 'bg-6'
                  ? {
                      ...st,
                      agentRows: [
                        {
                          id: 'audit',
                          description: 'Audit checkout',
                          status: 'running',
                        },
                        {
                          id: 'review:child',
                          description: 'Review changes',
                          status: 'done',
                        },
                      ],
                    }
                  : st,
              );
            if (payload.method === 'subagent')
              return Promise.resolve({ items: [] });
            if (payload.method === 'ping') return Promise.resolve({ ok: true });
            if (
              payload.method === 'attach' &&
              sid === 'work-3' &&
              w['holdAttach']
            )
              return new Promise(() => {});
            if (payload.method === 'attach') {
              const r = allRows.find((x) => x.sessionId === sid);
              return Promise.resolve({
                sessionId: sid,
                cwd: r?.cwd ?? '/w',
                harness: 'claude',
                state: st.state === 'needs_you' ? 'running' : st.state,
                items: [
                  ...(sid === 'cur-1' && sessionStorage.getItem('longChat')
                    ? Array.from({ length: 40 }, (_, i) => ({
                        kind: 'user',
                        id: 'old-' + i,
                        text: 'Previous message ' + i,
                        turn: 0,
                      }))
                    : []),
                  {
                    kind: 'user',
                    id: `u-${sid}`,
                    turn: 1,
                    text: `Question for ${sid}.`,
                  },
                  {
                    kind: 'assistant',
                    id: `a-${sid}`,
                    turn: 1,
                    text: `Answer from ${sid}.`,
                  },
                  {
                    kind: 'turnEnd',
                    id: `e-${sid}`,
                    turn: 1,
                    summary: 'done.',
                    paths: [],
                  },
                ],
                pending: [],
                streamingText: '',
                usage: { weekPct: 78, contextPct: 42 },
                slashCommands: [],
                model: 'opus',
                turn: 1,
                queued: [],
              });
            }
          }
          if (channel === 'task.call' && payload.id === 'harness-index') {
            if (payload.method === 'subagentHistory') {
              const id = (payload.payload as { toolUseId: string }).toolUseId;
              return Promise.resolve({
                meta: null,
                items: [
                  {
                    kind: 'assistant',
                    id: 'reply',
                    turn: 1,
                    text: 'Transcript for ' + id,
                  },
                ],
                omitted: 0,
                bytes: 100,
              });
            }
            if (payload.method === 'aiScan')
              return Promise.resolve({
                comments: [],
                truncated: false,
                timedOut: false,
                scannedAt: 0,
                errors: [],
              });
            if (payload.method === 'list') return Promise.resolve(rows);
            if (payload.method === 'renameSession') {
              const p = payload.payload as {
                sessionId: string;
                title: string;
              };
              const row = allRows.find((r) => r.sessionId === p.sessionId);
              if (row !== undefined) row.title = p.title;
              return Promise.resolve({ ok: true, title: p.title });
            }
            if (payload.method === 'setFavorite') {
              const p = payload.payload as {
                sessionId: string;
                favorite: boolean;
              };
              const ids = p.favorite ? ['old-5', p.sessionId] : ['old-5'];
              localStorage.setItem('stars', JSON.stringify(ids));
              return Promise.resolve({ ids });
            }
            if (payload.method === 'listFavorites') {
              // A slow index task: favorites arrive after the list.
              const delay = Number(sessionStorage.getItem('favDelay') ?? '0');
              return new Promise((r) =>
                setTimeout(() => {
                  r({
                    ids: JSON.parse(
                      localStorage.getItem('stars') ?? '["old-5"]',
                    ),
                  });
                }, delay),
              );
            }
            if (payload.method === 'listSeen') return Promise.resolve(seen());
            if (payload.method === 'markManySeen') {
              const s = seen();
              for (const p of payload.payload as {
                sessionId: string;
                at: number;
              }[])
                s.seen[p.sessionId] = Math.max(s.seen[p.sessionId] ?? 0, p.at);
              localStorage.setItem('seen', JSON.stringify(s));
              return Promise.resolve(s);
            }
            if (payload.method === 'markSeen') {
              const p = payload.payload as { sessionId: string; at: number };
              const s = seen();
              s.seen[p.sessionId] = Math.max(s.seen[p.sessionId] ?? 0, p.at);
              localStorage.setItem('seen', JSON.stringify(s));
              return Promise.resolve(s);
            }
            if (payload.method === 'turns') return Promise.resolve([1]);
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
            if (payload.method === 'commits') return Promise.resolve([]);
            if (payload.method === 'diff') return Promise.resolve({ diff: '' });
            if (payload.method === 'repos')
              return Promise.resolve({ kind: 'single', root: '/w/overhaul' });
            return Promise.resolve([]);
          }
          return Promise.resolve(undefined);
        },
      };
    },
    [ROWS, LIVE, SINCE] as const,
  );
}

const open = (page: Page, sid: string, cwd: string) =>
  page.goto(`/s/${sid}?cwd=${encodeURIComponent(cwd)}`);
// Sidebar navigation keeps the frame mounted and updates the selected row.
const switchedTo = async (page: Page, sid: string) => {
  await expect(
    page.locator(`[data-id="panel-row-${sid}"][aria-current="page"]`),
  ).not.toHaveCount(0);
  await expect(page.locator('[data-id="session-frame"]')).toHaveCount(1);
};
const panelRows = (page: Page) =>
  page.locator('[data-id="session-panel"] [data-id^="panel-row-"]');

test('chat joins the sidebar spinner in phase and respects reduced motion', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  const sidebar = page.locator(
    '[data-id="mark-working-bg-6"] .activity-spinner',
  );
  const chat = page.locator('[data-id="working-indicator"] .activity-spinner');
  await expect(sidebar).toBeVisible();
  await expect(chat).toHaveCount(0);
  await page.locator('[data-id="panel-row-work-3"]').click();
  await expect(chat).toBeVisible();
  const phases = () =>
    sidebar
      .or(chat)
      .evaluateAll((nodes) =>
        nodes.map(
          (node) =>
            node.querySelector('g')?.getAnimations()[0]?.currentTime ?? null,
        ),
      );
  await expect
    .poll(async () => {
      const [a, b] = await phases();
      return typeof a === 'number' && a > 0 && a === b;
    })
    .toBe(true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(phases).toEqual([null, null]);
  await expect(chat).toBeVisible();
  await page.locator('[data-id="panel-row-cur-1"]').click();
  await expect(chat).toHaveCount(0);
});

test('tablet session controls and scrolling content clear the status bar', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1342, height: 1084 });
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  await expect(page.locator('[data-id="assistant-a-cur-1"]')).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--safe-area-inset-top', '32px');
    document.documentElement.style.setProperty(
      '--safe-area-inset-bottom',
      '20px',
    );
  });
  for (const id of [
    'session-panel',
    'session-page',
    'panel-toggle-sessions',
    'session-header',
  ]) {
    const rect = await page.locator(`[data-id="${id}"]`).boundingBox();
    expect(rect?.y, id).toBeGreaterThanOrEqual(32);
    expect(rect!.y + rect!.height, id).toBeLessThanOrEqual(1064);
  }
  await expect
    .poll(
      async () => (await page.locator('.session-chat-body').boundingBox())?.y,
    )
    .toBe(42);
});

test('the panel lists sessions with one mark each on desktop, and hides on a phone', async ({
  page,
}) => {
  const errors: string[] = [];
  // WebKit requests the production manifest even on the Vite test server.
  await page.route('**/manifest.webmanifest', (route) =>
    route.fulfill({ json: {} }),
  );
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (
      m.type() === 'error' &&
      !/\[socket\]|fetching the script/.test(m.text())
    )
      errors.push(m.text());
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');

  const panel = page.locator('[data-id="session-panel"]');
  await expect(panel).toBeVisible();
  await expect(page.locator('[data-id="assistant-a-cur-1"]')).toBeVisible();
  // Favorite first, then most recent activity.
  await expect(panelRows(page)).toHaveCount(6);
  const ids = await panelRows(page).evaluateAll((els) =>
    els.map((e) => e.getAttribute('data-id')),
  );
  expect(ids).toEqual([
    'panel-row-old-5',
    'panel-row-cur-1',
    'panel-row-done-4',
    'panel-row-ask-2',
    'panel-row-work-3',
    'panel-row-bg-6',
  ]);
  await expect(page.locator('[data-id="task-time-work-3"]')).toHaveAttribute(
    'aria-label',
    /Current task duration/,
  );
  const pinned = page.locator('[data-id="panel-row-old-5"]');
  await expect(pinned).toContainText('Codex · ugly-app');
  await expect(page.locator('[data-id="panel-row-cur-1"]')).toContainText(
    'Claude · 1m 05s · overhaul',
  );
  const star = page.locator('[data-id="panel-star-old-5"]');
  await expect(panel.getByRole('heading', { name: 'Favorites' })).toBeVisible();
  await expect(
    panel.getByRole('heading', { name: 'Other sessions' }),
  ).toBeVisible();
  expect(
    await star.evaluate((el) => el.getBoundingClientRect().left),
  ).toBeGreaterThanOrEqual(
    await pinned.evaluate((el) => el.getBoundingClientRect().right),
  );
  await expect(star.locator('svg')).toHaveCSS('opacity', '0');
  await pinned.hover();
  await expect(star.locator('svg')).toHaveCSS('opacity', '1');
  const badge = panel.locator('[data-id="usage-badge"]');
  await expect(badge).toHaveCSS('white-space', 'nowrap');
  await expect(badge).toHaveCSS('backdrop-filter', /blur/);
  expect(
    await panel
      .locator('[data-id="panel-scroll"]')
      .evaluate((el) => el.getBoundingClientRect().bottom),
  ).toBeGreaterThan(
    await badge.evaluate((el) => el.getBoundingClientRect().bottom),
  );
  // The repo and what it came from, not the worktree's id.
  await expect(page.locator('[data-id="panel-row-bg-6"]')).toContainText(
    'ugly-chat · Fork of Pinned: release checklist',
  );
  await expect(page.locator('[data-id="panel-row-bg-6"]')).not.toContainText(
    '7715ca53',
  );
  const spinner = panel.locator('[data-id="mark-working-bg-6"]');
  await expect(spinner).toHaveAttribute('aria-label', 'Working');
  const workingStar = panel.locator('[data-id="panel-star-bg-6"]');
  const center = (el: Element) => {
    const rect = el.getBoundingClientRect();
    return rect.left + rect.width / 2;
  };
  expect(await spinner.evaluate(center)).toBeCloseTo(
    await workingStar.evaluate(center),
    0,
  );
  await expect(spinner.locator('..')).toHaveCSS('opacity', '1');
  await workingStar.hover();
  await expect(spinner.locator('..')).toHaveCSS('opacity', '0');
  await expect(workingStar.locator('svg:not(.activity-spinner)')).toHaveCSS(
    'opacity',
    '1',
  );

  await expect(page.locator('[data-id="panel-row-cur-1"]')).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(
    panel.locator('[data-id="mark-needs_you-ask-2"]'),
  ).toHaveAttribute('aria-label', 'Needs you');
  await expect(
    panel.locator('[data-id="mark-working-work-3"]'),
  ).toHaveAttribute('aria-label', 'Working');
  await expect(panel.locator('[data-id="new-done-4"]')).toHaveAttribute(
    'aria-label',
    'New',
  );
  await expect(page.locator('[data-id="panel-row-done-4"]')).toHaveAttribute(
    'aria-label',
    'Studio sync conflicts, New',
  );
  // Older than seen-tracking, and the one in view: no mark.
  await expect(panel.locator('[data-id="new-old-5"]')).toHaveCount(0);
  await expect(panel.locator('[data-id="new-cur-1"]')).toHaveCount(0);

  await page.locator('[data-id="panel-search"] input').fill('voxel');
  await expect(panelRows(page)).toHaveCount(1);
  await page.locator('[data-id="panel-search"] input').fill('');

  await expectSessionLayout(page);
  await page.screenshot({ path: 'test-results/harness-panel-desktop.png' });

  // Collapse from the panel; it stays collapsed after a reload; reopen from the header.
  await page.locator('[data-id="panel-collapse"]').click();
  await expect(panel).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-id="assistant-a-cur-1"]')).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect(page.locator('[data-id="panel-toggle"]')).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await page.locator('[data-id="panel-toggle"]').click();
  await expect(panel).toBeVisible();

  await expect(page.locator('[data-id="panel-toggle"]')).toHaveCount(0);
  // Narrow panes use an overlay without changing the desktop preference.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel).toHaveCount(0);
  await expect(page.locator('[data-id="panel-toggle"]')).toHaveCount(0);
  await expect(page.locator('[data-id="assistant-a-cur-1"]')).toBeVisible();
  const menu = page.locator('[data-id="navigation-menu"]');
  await menu.click();
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-id="git-library"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await menu.click();
  await page.locator('[data-id="panel-row-work-3"]').click();
  await expect(page).toHaveURL(/\/s\/work-3\?/);
  await expect(panel).toHaveCount(0);
  await menu.click();
  await switchedTo(page, 'work-3');
  await page.mouse.click(370, 400);
  await expect(panel).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(panel).toBeVisible();
  expect(errors).toEqual([]);
});

test('the usage badge stays over scrolling sessions and leaves the last row accessible', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 420 });
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  const badge = page.locator('[data-id="panel-usage"] [data-id="usage-badge"]');
  await expect(badge).toBeVisible();
  const last = page.locator('[data-id="panel-row-bg-6"]');
  await expect(last).toBeAttached();
  const top = await page
    .locator('[data-id="panel-search"] input')
    .evaluate((el) => el.getBoundingClientRect().top);
  expect(
    await last.evaluate((el) => el.getBoundingClientRect().bottom),
  ).toBeGreaterThan(top);
  await last.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect
    .poll(() => last.evaluate((el) => el.getBoundingClientRect().bottom))
    .toBeLessThanOrEqual(top);
  expect(
    await page
      .locator('[data-id="panel-search"] input')
      .evaluate((el) => el.getBoundingClientRect().top),
  ).toEqual(top);
  await last.click();
  await switchedTo(page, 'bg-6');
});

test('the session highlight slides only when motion is enabled', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  const highlight = page.locator('.h-selection');
  await expect(highlight).toBeVisible();
  const row = page.locator('[data-id="panel-row-work-3"]');
  await row.click();
  await switchedTo(page, 'work-3');
  await expect(highlight).toHaveCSS('transition-property', 'transform');
  await expect
    .poll(async () =>
      Math.abs(
        (await highlight.boundingBox())!.y - (await row.boundingBox())!.y,
      ),
    )
    .toBeLessThan(1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('[data-id="panel-row-cur-1"]').click();
  await switchedTo(page, 'cur-1');
  await expect(highlight).toHaveCSS('transition-property', 'none');
});

test('switching sessions from the panel keeps the tab, and the keyboard moves through the list', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  await expect(page.locator('[data-id="assistant-a-cur-1"]')).toBeVisible();

  await page.locator('[data-id="tab-code"]').click();
  await expect(page.locator('[data-id="code-tab"]')).toBeVisible();
  await expect(page.locator('[data-id="session-panel"]')).toBeVisible();
  const frame = await page.locator('[data-id="session-frame"]').elementHandle();
  await page.locator('[data-id="panel-row-work-3"]').click();
  await switchedTo(page, 'work-3');
  expect(await frame?.evaluate((el) => el.isConnected)).toBe(true);
  await expect(page).toHaveURL(/\/s\/work-3\?.*cwd=%2Fw%2Fall-mine-sky/);
  await expect(page.locator('[data-id="tab-code"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.locator('[data-id="code-tab"]')).toBeVisible();
  await expect(page.locator('[data-id="panel-row-work-3"]')).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.locator('[data-id="session-panel"]')).toBeVisible();

  // Up from the current row, then Enter opens it.
  await page.locator('[data-id="panel-row-work-3"]').focus();
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('[data-id="panel-row-ask-2"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await switchedTo(page, 'ask-2');
  await expect(page).toHaveURL(/\/s\/ask-2\?/);
  await expect(page.locator('[data-id="assistant-a-ask-2"]')).toHaveCount(0); // still on Code
  await expect(page.locator('[data-id="tab-code"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('favorites stay at the top of the panel, also when they load late under the pointer', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  await expect(page.locator('[data-id="assistant-a-cur-1"]')).toBeVisible();
  await expect(panelRows(page).first()).toHaveAttribute(
    'data-id',
    'panel-row-old-5',
  );
  // Favorites now load slowly; switching from the panel leaves the pointer on the list.
  await page.evaluate(() => {
    sessionStorage.setItem('favDelay', '1500');
  });
  await page.locator('[data-id="panel-row-work-3"]').click();
  await switchedTo(page, 'work-3');
  await page.locator('[data-id="panel-row-ask-2"]').hover();
  await page.waitForTimeout(2_000);
  const ids = await panelRows(page).evaluateAll((els) =>
    els.map((e) => e.getAttribute('data-id')),
  );
  expect(ids[0]).toBe('panel-row-old-5');
});

test('Cmd or Ctrl click on a panel row opens the session in a new tab', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  await expect(page.locator('[data-id="assistant-a-cur-1"]')).toBeVisible();

  const popup = context.waitForEvent('page');
  await page
    .locator('[data-id="panel-row-work-3"]')
    .click({ modifiers: ['ControlOrMeta'] });
  const tab = await popup;
  await expect(tab).toHaveURL(/\/s\/work-3\?cwd=%2Fw%2Fall-mine-sky/);
  // The current tab stays on its own session.
  await expect(page.locator('[data-id="panel-row-cur-1"]')).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('Sessions opens management and marks completed sessions read across reloads', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  await page.locator('[data-id="panel-manage"]').click();
  await expect(page.locator('[data-id="filter-favorites"]')).toBeVisible();
  const mark = page.locator('[data-id="home-mark-all-read"]');
  await expect(
    page.locator('[data-id="session-row-done-4"] [data-id="new-done-4"]'),
  ).toBeVisible();
  await mark.click();
  await expect(mark).toBeDisabled();
  await expect(page.locator('[data-id="new-done-4"]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-id="session-row-done-4"]')).toBeVisible();
  await expect(page.locator('[data-id="new-done-4"]')).toHaveCount(0);
  await expect(page.locator('[data-id="inbox"]')).toBeVisible();
});

test('a finished session you have not opened shows New until you open it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installScriptedNative(page);
  await page.goto('/');
  // Home carries the same dot.
  await expect(
    page.locator('[data-id="session-row-done-4"] [data-id="new-done-4"]'),
  ).toBeVisible();
  await expect(page.locator('[data-id="new-old-5"]')).toHaveCount(0);
  await expect(page.locator('[data-id="new-ask-2"]')).toHaveCount(0);
  await page.screenshot({ path: 'test-results/harness-home-new.png' });

  await page.locator('[data-id="open-cur-1"]').click();
  await switchedTo(page, 'cur-1');
  const panel = page.locator('[data-id="session-panel"]');
  await expect(panel.locator('[data-id="new-done-4"]')).toBeVisible();
  await page.locator('[data-id="panel-row-done-4"]').click();
  await switchedTo(page, 'done-4');
  await expect(page.locator('[data-id="assistant-a-done-4"]')).toBeVisible();
  await expect(panel.locator('[data-id="new-done-4"]')).toHaveCount(0);
  await expect(page.locator('[data-id="panel-row-done-4"]')).toHaveAttribute(
    'aria-label',
    'Studio sync conflicts',
  );

  // Stays seen: on Home and after a reload.
  await page.locator('[data-id="session-back"]').click();
  await expect(page.locator('[data-id="session-row-done-4"]')).toBeVisible();
  await expect(page.locator('[data-id="new-done-4"]')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-id="session-row-done-4"]')).toBeVisible();
  await expect(page.locator('[data-id="new-done-4"]')).toHaveCount(0);
});

test('Home column headers sit over their cells', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installScriptedNative(page);
  await page.goto('/');
  await expect(page.locator('[data-id="session-row-done-4"]')).toBeVisible();
  const headers = page.locator(
    '[data-id="session-table"] [role="columnheader"]',
  );
  const cells = page.locator('[data-id="session-row-done-4"] [role="cell"]');
  for (const [i, align] of [
    [1, 'left'],
    [2, 'left'],
    [3, 'right'],
  ] as const) {
    const h = await headers.nth(i).boundingBox();
    const c = await cells.nth(i).boundingBox();
    if (h === null || c === null) throw new Error('missing box');
    if (align === 'left') expect(Math.abs(h.x - c.x)).toBeLessThan(1);
    else expect(Math.abs(h.x + h.width - (c.x + c.width))).toBeLessThan(1);
  }
});

test('renaming from the session menu renames the header and the list', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  await expect(page.locator('[data-id="assistant-a-cur-1"]')).toBeVisible();
  await page.locator('[data-id="session-menu-open"]').click();
  await page.locator('[data-id="menu-rename"]').click();
  await page.locator('[data-id="rename-title"] input').fill('Fix the brakes');
  await page.locator('[data-id="rename-save"]').click();
  await expect(page.locator('[data-id="rename-popup"]')).toHaveCount(0);
  await expect(page.locator('[data-id="session-title"]')).toContainText(
    'Fix the brakes',
  );
  await expect(page.locator('[data-id="panel-row-cur-1"]')).toContainText(
    'Fix the brakes',
  );
});

test("New session opens the picker on this session's folder and agent; Cmd or Ctrl click starts one in a new tab", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installScriptedNative(page);
  await page.addInitScript(() => {
    // The picker's calls, answered from the folder it is asked for.
    const w = window as unknown as {
      UglyNative: {
        invoke: (c: string, p: Record<string, unknown>) => Promise<unknown>;
      };
    };
    const inner = w.UglyNative.invoke;
    w.UglyNative.invoke = (c, p) => {
      if (c === 'task.call' && p['id'] === 'harness-index') {
        if (p['method'] === 'pickerStart')
          return Promise.resolve({
            home: '/Users/u',
            start: '/Users/u/last-used',
            harness: 'codex',
          });
        if (p['method'] === 'listDir')
          return Promise.resolve({
            path: (p['payload'] as { path: string }).path,
            parent: '/w',
            isRepo: true,
            branch: 'main',
            entries: [],
          });
        if (p['method'] === 'findRepos')
          return Promise.resolve({
            repos: [],
            scannedAt: 1,
            refreshing: false,
          });
      }
      return inner(c, p);
    };
  });
  await open(page, 'cur-1', '/w/overhaul');
  await expect(page.locator('[data-id="assistant-a-cur-1"]')).toBeVisible();
  const btn = page.locator('[data-id="panel-new"]');
  await expect(btn).toHaveAccessibleName('New session');
  await expect(btn.locator('svg')).toBeVisible();
  const settings = page.locator('[data-id="panel-settings"]');
  const gitAdd = page.locator('[data-id="session-panel"] [data-id="git-add"]');
  await expect(gitAdd.locator('svg')).toBeVisible();
  const box = (await btn.boundingBox())!;
  const gear = (await settings.boundingBox())!;
  const collapse = (await page
    .locator('[data-id="panel-collapse"]')
    .boundingBox())!;
  expect(gear.x - box.x - box.width).toBeLessThanOrEqual(2);
  expect(collapse.x - gear.x - gear.width).toBeLessThanOrEqual(2);
  expect(await gitAdd.boundingBox()).toMatchObject({
    width: box.width,
    height: box.height,
  });
  await expect(gitAdd).toHaveCSS(
    'color',
    await btn.evaluate((el) => getComputedStyle(el).color),
  );
  const search = page.locator('[data-id="panel-search"] input');
  expect(
    Math.abs((await btn.boundingBox())!.y - (await settings.boundingBox())!.y),
  ).toBeLessThan(5);
  expect((await search.boundingBox())!.width).toEqual(
    (await page.locator('[data-id="usage-badge"]').boundingBox())!.width,
  );
  expect((await search.boundingBox())!.y).toBeLessThan(
    (await page.locator('[data-id="panel-usage"]').boundingBox())!.y,
  );
  await page.screenshot({ path: 'test-results/harness-panel-new.png' });
  await expectSessionLayout(page);

  // Cmd or Ctrl click: a new tab with a new session in the same folder.
  const [tab] = await Promise.all([
    context.waitForEvent('page'),
    btn.click({ modifiers: ['ControlOrMeta'] }),
  ]);
  await expect(tab).toHaveURL(/\/s\/[0-9a-f-]{36}\?cwd=%2Fw%2Foverhaul&new=1/);
  await tab.close();
  await expect(page).toHaveURL(/\/s\/cur-1\?/);

  // A click: the picker, already on this session's folder and agent.
  await btn.click();
  const popup = page.locator('[data-id="new-session-popup"]');
  await expect(
    popup.locator('[data-id="new-session-harness-claude"]'),
  ).toHaveAttribute('aria-selected', 'true');
  await expect(popup.locator('[data-id="new-session-chosen"]')).toContainText(
    '/w/overhaul',
  );
  await page.waitForTimeout(400);
  await page.screenshot({ path: 'test-results/harness-panel-new-popup.png' });
  const before = await page
    .locator('[data-id="session-panel"]')
    .elementHandle();
  const historySize = await page.evaluate(() => history.length);
  await popup.locator('[data-id="new-session-start"]').click();
  await expect(
    page.locator('[data-id^="panel-row-"][aria-current="page"]'),
  ).toContainText('New session');
  expect(await before?.evaluate((el) => el.isConnected)).toBe(true);
  expect(await page.evaluate(() => history.length)).toBe(historySize);
  await expect(page).toHaveURL(/\/s\/[0-9a-f-]{36}\?/);
  expect(new URL(page.url()).searchParams.get('cwd')).toBe('/w/overhaul');
});

test('sidebar stars persist without opening the other session', async ({
  page,
}) => {
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  const star = page.locator('[data-id="panel-star-done-4"]');
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await expect(panelRows(page).first()).toHaveAttribute(
    'data-id',
    'panel-row-done-4',
  );
  await expect(page).toHaveURL(/cur-1/);
  await page.reload();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'false');
  await expect(panelRows(page).nth(1)).toHaveAttribute(
    'data-id',
    'panel-row-done-4',
  );
});

test('dragging sessions reorders the sidebar across reloads without opening them', async ({
  page,
}) => {
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  const work = page.locator('[data-id="panel-row-work-3"]');
  await expect(panelRows(page).first()).toHaveAttribute(
    'data-id',
    'panel-row-old-5',
  );
  await work.dragTo(page.locator('[data-id="panel-row-cur-1"]'));
  await expect(panelRows(page).nth(1)).toHaveAttribute(
    'data-id',
    'panel-row-work-3',
  );
  await expect(page).toHaveURL(/cur-1/);
  await page.reload();
  await expect(panelRows(page).nth(1)).toHaveAttribute(
    'data-id',
    'panel-row-work-3',
  );
});

test('composer updates keep questions and return to the draft', async ({
  page,
}) => {
  await page.addInitScript(() => {
    sessionStorage.setItem('longChat', '1');
  });
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  const input = page.locator('[data-id="composer-input"]');
  await input.fill('Check the changes before committing');
  const button = page.locator('[data-id="session-updates"]');
  await expect(button).toHaveAccessibleName(
    'Other sessions, 1 question, 1 finished',
  );
  const list = page.locator('[data-id="chat-list"]');
  await list.evaluate((el) => {
    el.scrollTop = 170;
  });
  await expect(list).toHaveJSProperty('scrollTop', 170);
  await button.click();
  const dialog = page.getByRole('dialog', { name: 'Other sessions' });
  await expect(dialog).toContainText(
    'Should I apply the migration to staging?',
  );
  await expect(dialog.locator('.su-preview strong')).toHaveText('migration');
  await expect(dialog.locator('.su-preview code')).toHaveText('staging');
  await dialog.locator('[data-id="updates-mark-read"]').click();
  await expect(page.locator('[data-id="new-done-4"]')).toHaveCount(0);
  await expect(button).toHaveAccessibleName('Other sessions, 1 question');
  await dialog.locator('[data-id="update-ask-2"]').click();
  await switchedTo(page, 'ask-2');
  await page.locator('[data-id="return-to-session"]').click();
  await switchedTo(page, 'cur-1');
  await expect(input).toHaveValue('Check the changes before committing');
  await expect(list).toHaveJSProperty('scrollTop', 170);
});

test('composer updates arrive without moving controls or interrupting typing', async ({
  page,
}) => {
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  const input = page.locator('[data-id="composer-input"]');
  const button = page.locator('[data-id="session-updates"]');
  await expect(button).toHaveAccessibleName(
    'Other sessions, 1 question, 1 finished',
  );
  await input.fill('Still typing');
  const positions = () =>
    page
      .locator(
        '[data-id="composer-input"],[data-id="composer-send"],[data-id="composer-dictate"],[data-id="chat-list"]',
      )
      .evaluateAll((nodes) =>
        nodes.map((n) => [
          n.getBoundingClientRect().x,
          n.getBoundingClientRect().y,
          n.scrollTop,
        ]),
      );
  const before = await positions();
  await page.evaluate(() => {
    (window as unknown as { finishWork: () => void }).finishWork();
  });
  await expect(button).toHaveAccessibleName(
    'Other sessions, 1 question, 2 finished',
    { timeout: 10000 },
  );
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Still typing');
  expect(await positions()).toEqual(before);
});

test('usage remains visible while the next session connects', async ({
  page,
}) => {
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  const badge = page.locator('[data-id="usage-badge"]');
  await expect(badge).toContainText('78%');
  await page.evaluate(() => {
    Reflect.set(window, 'holdAttach', true);
  });
  await page.locator('[data-id="panel-row-work-3"]').click();
  await switchedTo(page, 'work-3');
  await expect(badge).toContainText('78%');
  await expect(badge).toBeDisabled();
});

test('sidebar gives Studio a trusted split link and Auto follows system appearance', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await open(page, 'cur-1', '/w/overhaul');
  const link = page.locator('[data-id="panel-row-work-3"]');
  await expect(link).toHaveAttribute('href', /\/s\/work-3\?cwd=/);
  await expect(link).toHaveCSS('color-scheme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(link).toHaveCSS('color-scheme', 'dark');
  await page.evaluate(() => {
    window.addEventListener(
      'click',
      (e) => {
        const a = e
          .composedPath()
          .find((el) => el instanceof HTMLAnchorElement);
        if (
          e.isTrusted &&
          e.shiftKey &&
          (e.metaKey || e.ctrlKey) &&
          a instanceof HTMLAnchorElement
        ) {
          document.body.dataset.split = a.pathname;
          e.preventDefault();
          e.stopImmediatePropagation();
        }
      },
      true,
    );
  });
  // Observe the event after React without opening another browser tab.
  await page.evaluate(() => {
    window.addEventListener(
      'click',
      (event) => {
        document.body.dataset.nativeClick = String(!event.defaultPrevented);
        event.preventDefault();
      },
      { once: true },
    );
  });
  await link.click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('body')).toHaveAttribute(
    'data-native-click',
    'true',
  );
  await expect(page).toHaveURL(/cur-1/);
  await link.click({ modifiers: ['ControlOrMeta', 'Shift'] });
  await expect(page.locator('body')).toHaveAttribute('data-split', '/s/work-3');
  await expect(page).toHaveURL(/cur-1/);
  await link.press('Enter');
  await expect(page).toHaveURL(/work-3/);
});

test('sidebar agents open in a menu and switch transcripts without navigating away', async ({
  page,
}) => {
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  const id = (key: string) => page.locator('[data-id="' + key + '"]');
  const toggle = id('panel-agent-bg-6-menu');
  await expect(toggle).toHaveAttribute('aria-haspopup', 'menu');
  const meta = await id('panel-row-bg-6')
    .locator('span > span')
    .last()
    .boundingBox();
  const icon = await toggle.boundingBox();
  if (!meta || !icon) throw new Error('Agent menu or session details missing');
  expect(
    Math.abs(meta.y + meta.height / 2 - icon.y - icon.height / 2),
  ).toBeLessThan(3);
  await expect(id('panel-agent-ask-2-menu')).toHaveCount(0);
  const panel = await id('session-panel').elementHandle();
  const length = await page.evaluate(() => history.length);
  await toggle.click();
  await expect(id('panel-agent-bg-6-list')).toBeVisible();
  const audit = id('panel-agent-bg-6-audit');
  const review = id('panel-agent-bg-6-review:child');
  await expect(audit).toContainText('Running');
  await expect(review).toContainText('Done');
  await expect(review).toHaveAttribute('href', /agent=review%3Achild/i);
  await audit.click();
  await expect(id('subagent-view')).toContainText('Transcript for audit');
  await expect(audit).toHaveCount(0);
  await id('tab-code').click();
  await expect(id('subagent-view')).toHaveCount(0);
  await toggle.click();
  await audit.click();
  await expect(id('subagent-view')).toContainText('Transcript for audit');
  await toggle.click();
  await review.click();
  await expect(id('subagent-view')).toContainText(
    'Transcript for review:child',
  );
  await expect(page).toHaveURL(/agent=review%3Achild/i);
  await expect(review).toHaveCount(0);
  await id('subagent-back').click();
  await switchedTo(page, 'bg-6');
  await expect(id('subagent-view')).toHaveCount(0);
  await toggle.click();
  await audit.click();
  await id('panel-row-bg-6').click();
  await expect(id('subagent-view')).toHaveCount(0);
  await expect(page).not.toHaveURL(/agent=/);
  await expect(audit).toHaveCount(0);
  await id('composer-agent-menu').click();
  await expect(id('composer-agent-audit')).toBeVisible();
  expect(await panel?.evaluate((el) => el.isConnected)).toBe(true);
  expect(await page.evaluate(() => history.length)).toBe(length);
});

test('Git sidebar remembers collapse and expansion after reload', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await installScriptedNative(page);
  await open(page, 'cur-1', '/w/overhaul');
  const toggle = page.locator(
    '[data-id="session-panel"] [data-id="git-toggle"]',
  );
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await toggle.click();
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
});
