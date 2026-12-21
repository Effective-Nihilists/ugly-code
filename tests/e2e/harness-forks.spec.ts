import { expect, test, type Page } from '@playwright/test';
import { expectClean } from 'ugly-app/playwright';

// Forks from the session page against a scripted UglyNative: the source session's
// proxy serves a snapshot, every other `harness:claude:<id>` proxy an empty one; the
// index task answers forkCreate / forkList from what the test sets on `window`.
// Nothing here reaches a real model or git.
const SID = 'sess-src';
const CWD = '/w/app';
const FORK = 'fork-1';
const FORK_CWD = '/Users/me/.ugly-code/forks/fork-1';
const now = Date.now();

type Snap = Record<string, unknown>;

function snapshot(over: Partial<Snap> & { items: unknown[] }): Snap {
  return {
    sessionId: SID,
    cwd: CWD,
    harness: 'claude',
    state: 'idle',
    pending: [],
    streamingText: '',
    usage: {},
    slashCommands: [],
    model: 'opus',
    turn: 2,
    queued: [],
    ...over,
  };
}

const TWO_TURNS = [
  { kind: 'user', id: 'u1', turn: 1, text: 'Add a login page.' },
  { kind: 'assistant', id: 'a1', turn: 1, text: 'Added it.' },
  {
    kind: 'turnEnd',
    id: 'e1',
    turn: 1,
    paths: ['/w/app/login.tsx'],
    undoable: true,
  },
  { kind: 'user', id: 'u2', turn: 2, text: 'Now style it.' },
];

const IDLE = snapshot({
  items: [
    ...TWO_TURNS,
    { kind: 'assistant', id: 'a2', turn: 2, text: 'Styled.' },
    { kind: 'turnEnd', id: 'e2', turn: 2, paths: [], undoable: true },
  ],
});

const RUNNING = snapshot({ state: 'running', items: TWO_TURNS });

const PLAN = snapshot({
  state: 'needs_you',
  items: [
    ...TWO_TURNS.slice(0, 3),
    {
      kind: 'user',
      id: 'u2',
      turn: 2,
      text: 'Plan the migration to Postgres.',
    },
  ],
  pending: [
    {
      id: 'ap1',
      toolName: 'ExitPlanMode',
      askedAt: now,
      canAlwaysAllow: false,
      input: { plan: '# Plan\n\n1. Dump the data.\n2. Load it.' },
    },
  ],
});

function record(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    forkId: FORK,
    harness: 'claude',
    sourceSessionId: SID,
    rootSessionId: SID,
    sourceTurn: 1,
    repoRoot: CWD,
    sourceCwd: CWD,
    cwd: FORK_CWD,
    worktree: FORK_CWD,
    baseCommit: 'abc123',
    baseIsTurnEnd: true,
    title: 'Add a login page. (fork)',
    createdAt: now - 60_000,
    status: 'active',
    ...over,
  };
}

interface Script {
  snap: Snap;
  /** forkCreate's reply. */
  create?: unknown;
  /** forkList's reply. */
  forks?: unknown[];
  /** Fork proxies already running, with when their last turn ended. */
  liveForks?: { id: string; lastTurnEndedAt: number }[];
}

async function install(page: Page, s: Script): Promise<void> {
  await page.addInitScript(
    ([script, sid]) => {
      const w = window as unknown as Record<string, unknown>;
      w['__AUTH_TOKEN__'] =
        'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
      const calls: { channel: string; payload: unknown }[] = JSON.parse(
        sessionStorage.getItem('calls') ?? '[]',
      );
      w['__nativeCalls'] = calls;
      const started = (): { id: string; status: string }[] => {
        const raw = sessionStorage.getItem('tasks');
        return raw === null ? [] : JSON.parse(raw);
      };
      if (sessionStorage.getItem('tasks') === null)
        sessionStorage.setItem(
          'tasks',
          JSON.stringify(
            (script.liveForks ?? []).map((f) => ({
              id: `harness:claude:${f.id}`,
              status: 'running',
              entry: 'x',
              kind: 'harness-proxy',
            })),
          ),
        );
      const live = new Map(
        (script.liveForks ?? []).map((f) => [f.id, f.lastTurnEndedAt]),
      );
      const emptySnap = (id: string): unknown => ({
        sessionId: id,
        cwd: '/x',
        harness: 'claude',
        state: 'idle',
        items: [],
        pending: [],
        streamingText: '',
        usage: {},
        slashCommands: [],
        model: 'opus',
        turn: 0,
        queued: [],
      });
      w['UglyNative'] = {
        platform: 'desktop',
        subscribe: () => () => undefined,
        invoke: (
          channel: string,
          payload: { id?: string; method?: string; payload?: unknown },
        ) => {
          calls.push({ channel, payload });
          sessionStorage.setItem('calls', JSON.stringify(calls));
          if (channel === 'permissions.query')
            return Promise.resolve({
              granted: {
                fs: 'granted',
                process: 'granted',
                terminal: 'granted',
              },
            });
          if (channel === 'cli.status')
            return Promise.resolve({
              home: '/Users/me',
              platform: 'darwin',
              path: '/Users/me/.local/bin/claude',
              version: '2.1.353',
              managed: true,
            });
          if (channel === 'task.enum')
            return Promise.resolve({ tasks: started() });
          if (channel === 'task.start') {
            const p = payload as unknown as { id: string };
            const all = started().filter((t) => t.id !== p.id);
            all.push({ ...p, status: 'running' });
            sessionStorage.setItem('tasks', JSON.stringify(all));
            return Promise.resolve({ id: p.id });
          }
          if (channel === 'fs.stat')
            return Promise.resolve({
              size: 1,
              isDirectory: false,
              isFile: true,
              mtimeMs: 1,
            });
          const id = payload.id ?? '';
          if (channel === 'task.call' && id.startsWith('harness:claude:')) {
            const sessionId = id.slice('harness:claude:'.length);
            const mine = sessionId === sid;
            if (payload.method === 'status')
              return Promise.resolve({
                state: mine ? (script.snap as { state: string }).state : 'idle',
                pending: 0,
                ...(live.has(sessionId)
                  ? { lastTurnEndedAt: live.get(sessionId) }
                  : {}),
              });
            if (payload.method === 'attach')
              return Promise.resolve(mine ? script.snap : emptySnap(sessionId));
            if (payload.method === 'send')
              return Promise.resolve({ ok: true, queued: false });
            if (payload.method === 'ping') return Promise.resolve({ ok: true });
            if (payload.method === 'recoveries') return Promise.resolve([]);
            return Promise.resolve({ ok: true });
          }
          if (channel === 'task.call' && id === 'harness-index') {
            if (payload.method === 'computer')
              return Promise.resolve({ id: 'mac', name: 'Mac' });
            if (payload.method === 'remoteStatus')
              return Promise.resolve({
                enabled: true,
                connected: true,
                registered: true,
                watching: 0,
              });
            if (payload.method === 'forkCreate')
              return Promise.resolve(script.create);
            if (payload.method === 'forkList')
              return Promise.resolve(script.forks ?? []);
            if (payload.method === 'aiScan')
              return Promise.resolve({
                comments: [],
                truncated: false,
                timedOut: false,
                scannedAt: 0,
                errors: [],
              });
            if (payload.method === 'listFavorites')
              return Promise.resolve({ ids: [] });
            if (payload.method === 'listSeen' || payload.method === 'markSeen')
              return Promise.resolve({ since: 0, seen: {} });
            if (payload.method === 'repos')
              return Promise.resolve({ kind: 'single', root: '/w/app' });
            if (payload.method === 'diff') return Promise.resolve({ diff: '' });
            if (payload.method === 'changedSince')
              return Promise.resolve({ changes: null });
            return Promise.resolve([]);
          }
          return Promise.resolve(undefined);
        },
      };
    },
    [s, SID] as const,
  );
}

type Call = {
  channel: string;
  payload?: { id?: string; method?: string; payload?: Record<string, unknown> };
};

function callsOf(page: Page): Promise<Call[]> {
  return page.evaluate(
    () => (window as unknown as { __nativeCalls: Call[] }).__nativeCalls,
  );
}

function method(calls: Call[], id: string, m: string): Call[] {
  return calls.filter(
    (c) =>
      c.channel === 'task.call' &&
      c.payload?.id === id &&
      c.payload.method === m,
  );
}

function errorsOf(page: Page): string[] {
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

/** A popup is open: it sits over the page (and its session frame) by design. */
async function expectCleanPopup(page: Page): Promise<void> {
  await page.waitForTimeout(400);
  await expectClean(page, { allowOverlaps: true });
}

const SHOTS = process.env['FORK_SHOTS'];

const SRC_URL = `/s/${SID}?cwd=${encodeURIComponent(CWD)}`;

for (const [name, size] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test.describe(name, () => {
    test.use({ viewport: size });

    test('fork button on a finished turn opens the popup and creates a fork', async ({
      page,
    }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: IDLE,
        create: { ok: true, record: record() },
      });
      await page.goto(SRC_URL);
      await expect(page.locator('[data-id="fork-turn-2"]')).toBeVisible();
      await expectClean(page);
      await page.locator('[data-id="fork-turn-1"]').click();
      const popup = page.locator('[data-id="fork-popup"]');
      await expect(popup).toContainText('Fork from turn 1');
      await expect(page.locator('[data-id="fork-text"]')).toHaveValue('');
      await expectCleanPopup(page);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-popup.png` });
      await page.locator('[data-id="fork-text"]').fill('Use OAuth instead.');
      await page.locator('[data-id="fork-go"]').click();

      await expect(page).toHaveURL(
        new RegExp(`/s/${FORK}\\?cwd=${encodeURIComponent(FORK_CWD)}`),
      );
      await expect(page).not.toHaveURL(/new=1/);
      await expect(popup).toHaveCount(0);
      // The source page fades out after the push: wait until only the fork's is left.
      await expect(page.locator('[data-id="session-frame"]')).toHaveCount(1);
      const forkTask = `harness:claude:${FORK}`;
      await expect
        .poll(async () =>
          method(await callsOf(page), forkTask, 'send').map(
            (c) => c.payload?.payload,
          ),
        )
        .toEqual([{ text: 'Use OAuth instead.' }]);
      const create = method(await callsOf(page), 'harness-index', 'forkCreate');
      expect(create.map((c) => c.payload?.payload)).toEqual([
        {
          harness: 'claude',
          sessionId: SID,
          cwd: CWD,
          turn: 1,
          title: 'Add a login page. (fork)',
          prompt: 'Use OAuth instead.',
        },
      ]);
      await expectClean(page);

      // A reload re-attaches; the first message is not sent again.
      await page.reload();
      await expect(page.locator('[data-id="session-header"]')).toBeVisible();
      await page.waitForTimeout(800);
      expect(method(await callsOf(page), forkTask, 'send')).toHaveLength(1);
      expect(errors).toEqual([]);
    });

    test('no fork button on the running turn', async ({ page }) => {
      const errors = errorsOf(page);
      await install(page, { snap: RUNNING });
      await page.goto(SRC_URL);
      await expect(page.locator('[data-id="fork-turn-1"]')).toBeVisible();
      await expect(page.locator('[data-id="user-u2"]')).toBeVisible();
      await expect(page.locator('[data-id="fork-turn-2"]')).toHaveCount(0);
      await expectClean(page);
      // The menu's "Fork from the last turn" waits for the turn to finish.
      await page.locator('[data-id="session-menu-open"]').click();
      await expect(page.locator('[data-id="menu-fork"]')).toBeDisabled();
      await expectCleanPopup(page);
      expect(errors).toEqual([]);
    });

    test('plan card Fork prefills the plan prompt', async ({ page }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: PLAN,
        create: { ok: true, record: record({ sourceTurn: 1 }) },
      });
      await page.goto(SRC_URL);
      await expect(page.locator('[data-id="plan-fork"]')).toBeVisible();
      await expectClean(page);
      await page.locator('[data-id="plan-fork"]').click();
      await expect(page.locator('[data-id="fork-popup"]')).toContainText(
        'Fork from turn 1',
      );
      await expect(page.locator('[data-id="fork-text"]')).toHaveValue(
        'Plan the migration to Postgres.',
      );
      await expectCleanPopup(page);
      await page.locator('[data-id="fork-go"]').click();
      await expect(page).toHaveURL(new RegExp(`/s/${FORK}\\?`));
      const create = method(await callsOf(page), 'harness-index', 'forkCreate');
      expect(create[0]?.payload?.payload).toMatchObject({
        turn: 1,
        prompt: 'Plan the migration to Postgres.',
      });
      expect(errors).toEqual([]);
    });

    test('a plan on turn 1 forks from the start as a new session', async ({
      page,
    }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: snapshot({
          state: 'needs_you',
          turn: 1,
          items: [{ kind: 'user', id: 'u1', turn: 1, text: 'Plan the API.' }],
          pending: PLAN['pending'] as unknown[],
        }),
        create: { ok: true, record: record({ sourceTurn: 0 }) },
      });
      await page.goto(SRC_URL);
      await expect(page.locator('[data-id="plan-fork"]')).toBeVisible();
      await page.locator('[data-id="plan-fork"]').click();
      await expect(page.locator('[data-id="fork-popup"]')).toContainText(
        'Fork from the start',
      );
      await page.locator('[data-id="fork-go"]').click();
      await expect(page).toHaveURL(new RegExp(`/s/${FORK}\\?.*new=1`));
      const forkTask = `harness:claude:${FORK}`;
      await expect
        .poll(async () =>
          method(await callsOf(page), forkTask, 'send').map(
            (c) => c.payload?.payload,
          ),
        )
        .toEqual([{ text: 'Plan the API.' }]);
      const create = method(await callsOf(page), 'harness-index', 'forkCreate');
      expect(create[0]?.payload?.payload).toMatchObject({ turn: 0 });
      expect(errors).toEqual([]);
    });

    test('forks pill lists forks and opens compare', async ({ page }) => {
      const errors = errorsOf(page);
      const FORK2 = 'fork-2';
      await install(page, {
        snap: IDLE,
        forks: [
          record(),
          record({
            forkId: FORK2,
            title: 'Try Redis',
            cwd: '/Users/me/.ugly-code/forks/fork-2',
            sourceTurn: 2,
            createdAt: now - 30_000,
          }),
          // Another family: not listed.
          record({ forkId: 'other', rootSessionId: 'someone-else' }),
        ],
        liveForks: [{ id: FORK2, lastTurnEndedAt: now - 5_000 }],
      });
      await page.goto(SRC_URL);
      const pill = page.locator('[data-id="forks-pill"]');
      await expect(pill).toHaveText('2 forks');
      await expect(page.locator('[data-id="forks-pill-dot"]')).toBeVisible();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-pill.png` });
      await expectClean(page);
      await pill.click();
      await expect(page.locator(`[data-id="fork-row-${FORK}"]`)).toContainText(
        'Add a login page. (fork)',
      );
      await expect(page.locator(`[data-id="fork-row-${FORK2}"]`)).toContainText(
        'Try Redis',
      );
      await expect(page.locator('[data-id="fork-row-other"]')).toHaveCount(0);
      await expect(
        page.locator(`[data-id="fork-status-${FORK2}"]`),
      ).toHaveAttribute('data-mark', 'new');
      await expectCleanPopup(page);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-list.png` });
      await page.locator(`[data-id="fork-compare-${FORK2}"]`).click();
      await expect(page).toHaveURL(
        new RegExp(
          `/compare/${SID}/${FORK2}\\?.*acwd=${encodeURIComponent(CWD)}.*bcwd=${encodeURIComponent('/Users/me/.ugly-code/forks/fork-2')}`,
        ),
      );
      await expect(page.locator('[data-id="compare-page"]')).toBeVisible();
      expect(errors).toEqual([]);
    });

    test('on a fork, the pill lists the original and compares it with this fork', async ({
      page,
    }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: IDLE,
        forks: [
          record(),
          record({
            forkId: 'fork-2',
            title: 'Try Redis',
            cwd: '/Users/me/.ugly-code/forks/fork-2',
            createdAt: now - 30_000,
          }),
        ],
      });
      await page.goto(`/s/${FORK}?cwd=${encodeURIComponent(FORK_CWD)}`);
      const pill = page.locator('[data-id="forks-pill"]');
      await expect(pill).toHaveText('1 fork');
      await expectClean(page);
      await pill.click();
      await expect(page.locator('[data-id="fork-row-root"]')).toContainText(
        'Original',
      );
      await expect(page.locator('[data-id="fork-row-fork-2"]')).toBeVisible();
      await expect(page.locator(`[data-id="fork-row-${FORK}"]`)).toHaveCount(0);
      await expectCleanPopup(page);
      await page.locator('[data-id="fork-compare-root"]').click();
      await expect(page).toHaveURL(
        new RegExp(
          `/compare/${SID}/${FORK}\\?.*acwd=${encodeURIComponent(CWD)}.*bcwd=${encodeURIComponent(FORK_CWD)}`,
        ),
      );
      expect(errors).toEqual([]);
    });

    test('the header fits the forks pill beside usage and running agents', async ({
      page,
    }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: {
          ...IDLE,
          state: 'running',
          usage: { weekPct: 40, contextPct: 20 },
          items: [
            ...(IDLE['items'] as unknown[]),
            {
              kind: 'subagent',
              id: 'toolu_run',
              turn: 2,
              description: 'Fix the webhook',
              prompt: 'Normalise phone numbers.',
              subagentType: 'general-purpose',
              model: 'opus',
              background: true,
              status: 'running',
              agentId: 'arun',
              taskId: 'arun',
              startedAt: now - 42_000,
              toolUses: 5,
            },
          ],
        },
        forks: [record()],
      });
      // The running-agents badge shows in the header off the Chat tab.
      await page.goto(`${SRC_URL}&tab=changes`);
      await expect(page.locator('[data-id="forks-pill"]')).toHaveText('1 fork');
      await expect(
        page.locator('[data-id="running-agents-badge"]'),
      ).toBeVisible();
      await expect(page.locator('[data-id="usage-badge"]')).toBeVisible();
      await page.waitForTimeout(400);
      await expectClean(page);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-header.png` });
      expect(errors).toEqual([]);
    });

    test('fork disabled outside a git repo shows the reason', async ({
      page,
    }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: IDLE,
        create: { ok: false, error: 'Forks need a git repo' },
      });
      await page.goto(SRC_URL);
      await expect(page.locator('[data-id="fork-turn-2"]')).toBeVisible();
      await page.locator('[data-id="session-menu-open"]').click();
      await page.locator('[data-id="menu-fork"]').click();
      await expect(page.locator('[data-id="fork-popup"]')).toContainText(
        'Fork from turn 2',
      );
      await page.locator('[data-id="fork-go"]').click();
      await expect(page.locator('[data-id="fork-error"]')).toHaveText(
        'Forks need a git repo',
      );
      await expect(page.locator('[data-id="fork-popup"]')).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/s/${SID}\\?`));
      await expectCleanPopup(page);
      expect(errors).toEqual([]);
    });
  });
}
