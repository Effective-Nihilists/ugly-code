import { expectSessionLayout } from './helpers/sessionLayout';
import { scriptedSocket } from './helpers/scriptedSocket';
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
  /** Fork proxies already running, with when their last turn ended (and their state). */
  liveForks?: { id: string; lastTurnEndedAt: number; state?: string }[];
  /** forkCompare / forkDiff / forkKeep replies. */
  compare?: unknown;
  diff?: unknown;
  keep?: unknown;
  /** File contents (binary strings) served by fs.readFileBytes. */
  files?: Record<string, string>;
}

/** The session's harness, read off its snapshot. */
function harnessOf(s: Script): string {
  return (s.snap as { harness?: string }).harness ?? 'claude';
}

async function install(page: Page, s: Script): Promise<void> {
  await scriptedSocket(page);
  await page.addInitScript(
    ([script, sid, h]) => {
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
              id: `harness:${h}:${f.id}`,
              status: 'running',
              entry: 'x',
              kind: 'harness-proxy',
            })),
          ),
        );
      const live = new Map(
        (script.liveForks ?? []).map((f) => [f.id, f.lastTurnEndedAt]),
      );
      const liveState = new Map(
        (script.liveForks ?? []).map((f) => [f.id, f.state ?? 'idle']),
      );
      const emptySnap = (id: string): unknown => ({
        sessionId: id,
        cwd: '/x',
        harness: h,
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
          payload: {
            id?: string;
            method?: string;
            payload?: unknown;
            path?: string;
          },
        ) => {
          calls.push({ channel, payload });
          sessionStorage.setItem('calls', JSON.stringify(calls));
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
          if (
            channel === 'cli.status' &&
            (payload as { cli?: string }).cli === 'codex'
          )
            return Promise.resolve({ path: '/opt/codex/bin/codex' });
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
          if (channel === 'fs.readFileBytes') {
            const data = script.files?.[payload.path ?? ''];
            return data === undefined
              ? Promise.reject(new Error('ENOENT'))
              : Promise.resolve({ data });
          }
          if (channel === 'fs.stat')
            return Promise.resolve({
              size: script.files?.[payload.path ?? '']?.length ?? 1,
              isDirectory: false,
              isFile: true,
              mtimeMs: 1,
            });
          const id = payload.id ?? '';
          if (channel === 'task.call' && id.startsWith(`harness:${h}:`)) {
            const sessionId = id.slice(`harness:${h}:`.length);
            const mine = sessionId === sid;
            if (payload.method === 'status')
              return Promise.resolve({
                state: mine
                  ? (script.snap as { state: string }).state
                  : (liveState.get(sessionId) ?? 'idle'),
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
            if (payload.method === 'forkCompare')
              return Promise.resolve(
                script.compare ?? { error: 'Neither session is a fork' },
              );
            if (payload.method === 'forkDiff')
              return Promise.resolve(script.diff);
            if (payload.method === 'forkKeep')
              return Promise.resolve(script.keep);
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
            return Promise.resolve([]);
          }
          return Promise.resolve(undefined);
        },
      };
    },
    [s, SID, harnessOf(s)] as const,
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
      await expect(page.locator('[data-id="user-u2"]')).toBeVisible();
      await expect(page.locator('[data-id^="turn-menu-open-"]')).toHaveCount(0);
      await expectSessionLayout(page);
      // Select a completed turn from the session menu.
      await page.locator('[data-id="session-menu-open"]').click();
      await page.locator('[data-id="menu-turns"]').click();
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
      await expectSessionLayout(page);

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
      await page.locator('[data-id="session-menu-open"]').click();
      await page.locator('[data-id="menu-turns"]').click();
      await expect(page.locator('[data-id="fork-turn-1"]')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-id="session-turns"]')).toHaveCount(0);
      await expect(page.locator('[data-id="user-u2"]')).toBeVisible();
      await expect(page.locator('[data-id="turn-menu-open-2"]')).toHaveCount(0);
      await expectSessionLayout(page);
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
      await expectSessionLayout(page);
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

    test('a Codex session forks from a finished turn', async ({ page }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: { ...IDLE, harness: 'codex' },
        create: { ok: true, record: record({ harness: 'codex' }) },
      });
      await page.goto(`${SRC_URL}&h=codex`);
      await page.locator('[data-id="session-menu-open"]').click();
      await page.locator('[data-id="menu-turns"]').click();
      await page.locator('[data-id="fork-turn-1"]').click();
      await expect(page.locator('[data-id="fork-popup"]')).toContainText(
        'Fork from turn 1',
      );
      await page.locator('[data-id="fork-go"]').click();
      await expect(page).toHaveURL(new RegExp(`/s/${FORK}\\?`));
      const create = method(await callsOf(page), 'harness-index', 'forkCreate');
      expect(create[0]?.payload?.payload).toMatchObject({
        harness: 'codex',
        sessionId: SID,
        turn: 1,
      });
      expect(errors).toEqual([]);
    });

    test('a Codex plan on turn 1 offers no fork from the start', async ({
      page,
    }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: snapshot({
          harness: 'codex',
          state: 'needs_you',
          turn: 1,
          items: [{ kind: 'user', id: 'u1', turn: 1, text: 'Plan the API.' }],
          pending: PLAN['pending'] as unknown[],
        }),
      });
      await page.goto(`${SRC_URL}&h=codex`);
      await expect(page.locator('[data-id="user-u1"]')).toBeVisible();
      await expect(page.locator('[data-id="plan-fork"]')).toHaveCount(0);
      await page.locator('[data-id="session-menu-open"]').click();
      await expect(page.locator('[data-id="menu-fork"]')).toBeDisabled();
      await expect(page.locator('[data-id="menu-fork"]')).toContainText(
        'Codex forks start from a finished turn',
      );
      expect(errors).toEqual([]);
    });

    test('a session whose turns are unknown offers no fork', async ({
      page,
    }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: { ...IDLE, harness: 'codex', noFork: 'turns unknown' },
      });
      await page.goto(`${SRC_URL}&h=codex`);
      await page.locator('[data-id="session-menu-open"]').click();
      await page.locator('[data-id="menu-turns"]').click();
      await expect(page.locator('[data-id="undo-turn-1"]')).toBeVisible();
      await expect(page.locator('[data-id="fork-turn-1"]')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await page.locator('[data-id="session-menu-open"]').click();
      await expect(page.locator('[data-id="menu-fork"]')).toBeDisabled();
      await expect(page.locator('[data-id="menu-fork"]')).toContainText(
        'could not be counted',
      );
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
      await expectSessionLayout(page);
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
      await expectSessionLayout(page);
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
      if (name === 'desktop')
        await expect(page.locator('[data-id="usage-badge"]')).toHaveCount(0);
      else await expect(page.locator('[data-id="usage-badge"]')).toBeVisible();
      await page.waitForTimeout(400);
      await expectSessionLayout(page);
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
      await expect(page.locator('[data-id="user-u2"]')).toBeVisible();
      await expect(page.locator('[data-id^="turn-menu-open-"]')).toHaveCount(0);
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

// ---- The compare page ----

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
).toString('latin1');

function forkFile(
  root: string,
  path: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    path,
    abs: `${root}/${path}`,
    added: 10,
    removed: 2,
    kind: 'modified',
    ...over,
  };
}

const SIDE_SRC = {
  sessionId: SID,
  title: 'Add a login page.',
  cwd: CWD,
  status: 'source',
  summary: 'Styled the login page with the brand colours.',
  files: [forkFile(CWD, 'login.css'), forkFile(CWD, 'login.tsx')],
  added: 20,
  removed: 4,
};

const SIDE_FORK = {
  sessionId: FORK,
  title: 'Use OAuth instead',
  cwd: FORK_CWD,
  status: 'active',
  summary: 'Switched the login to OAuth and added a screenshot.',
  files: [
    forkFile(FORK_CWD, 'src/auth.ts', { added: 100, removed: 4 }),
    forkFile(FORK_CWD, 'docs/shot.png', {
      kind: 'added',
      added: 0,
      removed: 0,
    }),
    forkFile(FORK_CWD, 'NOTES.md', { kind: 'added', added: 12, removed: 0 }),
    forkFile(FORK_CWD, 'old.ts', { kind: 'deleted', added: 0, removed: 4 }),
  ],
  added: 112,
  removed: 8,
  baseNote: 'Files are from when you forked, not from turn 1',
};

const COMPARE_FILES = {
  [`${FORK_CWD}/docs/shot.png`]: PNG,
  [`${FORK_CWD}/NOTES.md`]: '# Notes\n\nOAuth needs a client id.\n',
};

/** A = the source, B = the fork (what the forks pill opens). */
const SRC_VS_FORK = `/compare/${SID}/${FORK}?acwd=${encodeURIComponent(CWD)}&bcwd=${encodeURIComponent(FORK_CWD)}`;
/** A = the fork, B = the source. */
const FORK_VS_SRC = `/compare/${FORK}/${SID}?acwd=${encodeURIComponent(FORK_CWD)}&bcwd=${encodeURIComponent(CWD)}`;

const DIFF_TEXT = [
  'diff --git a/login.tsx b/login.tsx',
  '--- a/login.tsx',
  '+++ b/login.tsx',
  '@@ -1,2 +1,2 @@',
  ' export function Login() {',
  '-  return <Password />;',
  '+  return <OAuthButton />;',
  '',
].join('\n');

test.describe('compare desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('compare shows both sides with stats and previews', async ({ page }) => {
    const errors = errorsOf(page);
    await install(page, {
      snap: IDLE,
      forks: [record()],
      compare: { a: SIDE_SRC, b: SIDE_FORK, baseCommit: 'abc123' },
      files: COMPARE_FILES,
    });
    await page.goto(SRC_VS_FORK);
    await expect(page.locator('[data-id="compare-col-a"]')).toBeVisible();
    await expect(page.locator('[data-id="compare-col-b"]')).toBeVisible();
    await expect(page.locator('[data-id="compare-title-a"]')).toHaveText(
      'Add a login page.',
    );
    await expect(page.locator('[data-id="compare-title-b"]')).toHaveText(
      'Use OAuth instead',
    );
    await expect(page.locator('[data-id="compare-summary-b"]')).toHaveText(
      'Switched the login to OAuth and added a screenshot.',
    );
    await expect(page.locator('[data-id="compare-stats-a"]')).toHaveText(
      '2 files, +20 -4 since the fork point',
    );
    await expect(page.locator('[data-id="compare-stats-b"]')).toHaveText(
      '4 files, +112 -8 since the fork point',
    );
    await expect(page.locator('[data-id="compare-base-note-b"]')).toHaveText(
      'Files are from when you forked, not from turn 1',
    );
    // Previews: the image first, then the markdown; code stays in the file list.
    const previews = page.locator('[data-id="compare-previews-b"]');
    await expect(
      previews.locator('[data-id="file-preview-image"]'),
    ).toBeVisible();
    await expect(
      previews.locator('[data-id="file-preview-markdown"]'),
    ).toContainText('OAuth needs a client id.');
    await expect(page.locator('[data-id="compare-previews-a"]')).toHaveCount(0);
    await expect(page.locator('[data-id="compare-files-b"]')).toContainText(
      'src/auth.ts',
    );
    await expect(page.locator('[data-id="compare-files-b"]')).toContainText(
      'old.ts',
    );
    await expect(page.locator('[data-id="compare-files-b"]')).not.toContainText(
      'NOTES.md',
    );
    await expect(page.locator('[data-id="compare-keep-a"]')).toBeEnabled();
    await expect(page.locator('[data-id="compare-actions"]')).toHaveCount(0);
    const cmp = method(await callsOf(page), 'harness-index', 'forkCompare');
    expect(cmp[0]?.payload?.payload).toEqual({
      a: { sessionId: SID, cwd: CWD },
      b: { sessionId: FORK, cwd: FORK_CWD },
    });
    await page.waitForTimeout(400);
    await expectSessionLayout(page);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/desktop-compare.png` });
    // Open goes to that side's session page.
    await page.locator('[data-id="compare-open-b"]').click();
    await expect(page).toHaveURL(
      new RegExp(`/s/${FORK}\\?cwd=${encodeURIComponent(FORK_CWD)}`),
    );
    expect(errors).toEqual([]);
  });
});

test.describe('compare phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('phone width switches A and B and keeps the action bar visible', async ({
    page,
  }) => {
    const errors = errorsOf(page);
    await install(page, {
      snap: IDLE,
      forks: [record()],
      compare: { a: SIDE_SRC, b: SIDE_FORK, baseCommit: 'abc123' },
      files: COMPARE_FILES,
    });
    await page.goto(SRC_VS_FORK);
    await expect(page.locator('[data-id="compare-col-a"]')).toBeVisible();
    await expect(page.locator('[data-id="compare-col-b"]')).toHaveCount(0);
    const bar = page.locator('[data-id="compare-actions"]');
    await expect(bar).toBeInViewport({ ratio: 1 });
    await expect(page.locator('[data-id="compare-keep-b"]')).toBeInViewport();
    await page.waitForTimeout(400);
    await expectSessionLayout(page);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/phone-compare-a.png` });
    await page.locator('[data-id="tab-b"]').click();
    await expect(page.locator('[data-id="compare-col-b"]')).toBeVisible();
    await expect(page.locator('[data-id="compare-col-a"]')).toHaveCount(0);
    await expect(
      page.locator(
        '[data-id="compare-previews-b"] [data-id="file-preview-image"]',
      ),
    ).toBeVisible();
    await expect(bar).toBeInViewport({ ratio: 1 });
    const box = await bar.boundingBox();
    expect(box !== null && box.y + box.height).toBeLessThanOrEqual(844);
    await page.waitForTimeout(400);
    await expectSessionLayout(page);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/phone-compare-b.png` });
    expect(errors).toEqual([]);
  });
});

for (const [name, size] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test.describe(`compare actions ${name}`, () => {
    test.use({ viewport: size });

    test('diff A against B opens the diff', async ({ page }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: IDLE,
        forks: [record()],
        compare: { a: SIDE_SRC, b: SIDE_FORK, baseCommit: 'abc123' },
        diff: { text: DIFF_TEXT, truncated: false },
      });
      await page.goto(SRC_VS_FORK);
      await page.locator('[data-id="compare-diff-open"]').click();
      const diff = page.locator('[data-id="compare-diff"]');
      await expect(
        diff.locator('[data-id="compare-diff-file-login.tsx"]'),
      ).toContainText('return <OAuthButton />;');
      await expect(diff).toContainText('return <Password />;');
      const calls = method(await callsOf(page), 'harness-index', 'forkDiff');
      expect(calls.map((c) => c.payload?.payload)).toEqual([
        {
          a: { sessionId: SID, cwd: CWD },
          b: { sessionId: FORK, cwd: FORK_CWD },
        },
      ]);
      await expectCleanPopup(page);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-diff.png` });
      expect(errors).toEqual([]);
    });

    test('keep is disabled while a side works', async ({ page }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: IDLE,
        forks: [record()],
        compare: { a: SIDE_SRC, b: SIDE_FORK, baseCommit: 'abc123' },
        liveForks: [{ id: FORK, lastTurnEndedAt: now, state: 'running' }],
      });
      await page.goto(SRC_VS_FORK);
      await expect(page.locator('[data-id="compare-keep-a"]')).toBeDisabled();
      await expect(page.locator('[data-id="compare-keep-b"]')).toBeDisabled();
      await expect(page.locator('[data-id="compare-keep-reason"]')).toHaveText(
        'Wait for both to finish',
      );
      if (name === 'phone') await page.locator('[data-id="tab-b"]').click();
      await expect(
        page.locator('[data-id="compare-status-b"]'),
      ).toHaveAttribute('data-mark', 'working');
      // Diff still works while they run.
      await expect(page.locator('[data-id="compare-diff-open"]')).toBeEnabled();
      await page.waitForTimeout(400);
      await expectSessionLayout(page);
      expect(errors).toEqual([]);
    });

    test('keep A confirms and calls forkKeep then opens A', async ({
      page,
    }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: IDLE,
        forks: [record()],
        compare: {
          a: {
            ...SIDE_FORK,
            ignored: ['.env.local', 'out/'],
            ignoredCount: 3,
          },
          b: SIDE_SRC,
          baseCommit: 'abc123',
          keep: { a: 7, b: 0 },
        },
        keep: {
          ok: true,
          recoveryRef: 'refs/ugly-code/x',
          written: [],
          deleted: [],
          skipped: [],
        },
      });
      await page.goto(FORK_VS_SRC);
      await page.locator('[data-id="compare-keep-a"]').click();
      const modal = page.locator('[data-id="compare-keep-modal"]');
      await expect(modal).toContainText('Keep A?');
      // The computer's own count.
      await expect(page.locator('[data-id="compare-keep-body"]')).toHaveText(
        "The main folder gets A's version of 7 files. What it had before is saved in A's session menu. Files git ignores are not copied and are deleted with the fork's folder: .env.local, out/ and 1 more.",
      );
      await expect(page.locator('[data-id="compare-keep-cancel"]')).toHaveText(
        'Cancel',
      );
      await expectCleanPopup(page);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-keep.png` });
      await page.locator('[data-id="compare-keep-yes"]').click();
      // The fork's worktree is gone: A reopens in the source's folder.
      await expect(page).toHaveURL(
        new RegExp(`/s/${FORK}\\?cwd=${encodeURIComponent(CWD)}$`),
      );
      const keep = method(await callsOf(page), 'harness-index', 'forkKeep');
      expect(keep.map((c) => c.payload?.payload)).toEqual([
        {
          keep: { sessionId: FORK, cwd: FORK_CWD },
          other: { sessionId: SID, cwd: CWD },
          live: [],
        },
      ]);
      expect(errors).toEqual([]);
    });

    test('keep lists the files it left alone before opening the kept side', async ({
      page,
    }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: IDLE,
        forks: [record()],
        compare: { a: SIDE_SRC, b: SIDE_FORK, baseCommit: 'abc123' },
        keep: {
          ok: true,
          recoveryRef: 'refs/ugly-code/x',
          written: [],
          deleted: [],
          skipped: [{ path: 'vendor/lib', reason: 'nested-repo' }],
          leftFolders: ['/h/.ugly-code/forks/f1'],
        },
      });
      await page.goto(SRC_VS_FORK);
      await page.locator('[data-id="compare-keep-b"]').click();
      await expect(page.locator('[data-id="compare-keep-body"]')).toHaveText(
        "The main folder gets B's version of 6 files. A's changes are replaced. You can restore from Undo history.",
      );
      await page.locator('[data-id="compare-keep-yes"]').click();
      await expect(page.locator('[data-id="compare-keep-body"]')).toHaveText(
        'Kept. 1 file was left alone: vendor/lib. This folder was not removed, because some files there are saved nowhere else: /h/.ugly-code/forks/f1',
      );
      await expectCleanPopup(page);
      await page.locator('[data-id="compare-keep-open"]').click();
      await expect(page).toHaveURL(
        new RegExp(`/s/${FORK}\\?cwd=${encodeURIComponent(CWD)}$`),
      );
      expect(errors).toEqual([]);
    });

    test('keep on a settled pair is refused before it runs', async ({
      page,
    }) => {
      const errors = errorsOf(page);
      // The page still shows B active, but Keep already ran elsewhere.
      await install(page, {
        snap: IDLE,
        forks: [record({ status: 'discarded', endedAt: now })],
        compare: { a: SIDE_SRC, b: SIDE_FORK, baseCommit: 'abc123' },
        keep: {
          ok: true,
          recoveryRef: 'refs/ugly-code/x',
          written: [],
          deleted: [],
          skipped: [],
        },
      });
      await page.goto(SRC_VS_FORK);
      await page.locator('[data-id="compare-keep-a"]').click();
      await page.locator('[data-id="compare-keep-yes"]').click();
      await expect(page.locator('[data-id="compare-keep-error"]')).toHaveText(
        'Keep already ran for one of these',
      );
      expect(
        method(await callsOf(page), 'harness-index', 'forkKeep'),
      ).toHaveLength(0);
      await expect(page).toHaveURL(/\/compare\//);
      expect(errors).toEqual([]);
    });

    test('a deleted session is not offered to keep', async ({ page }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: IDLE,
        forks: [record()],
        compare: {
          a: { ...SIDE_SRC, title: '', gone: true },
          b: SIDE_FORK,
          baseCommit: 'abc123',
          keep: { a: 0, b: 4 },
        },
      });
      await page.goto(SRC_VS_FORK);
      await expect(page.locator('[data-id="compare-keep-b"]')).toBeEnabled();
      await expect(page.locator('[data-id="compare-keep-a"]')).toHaveCount(0);
      await expect(page.locator('[data-id="compare-title-a"]')).toHaveText(
        'Deleted session',
      );
      expect(errors).toEqual([]);
    });

    test('a settled pair shows Keep off with the reason', async ({ page }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: IDLE,
        forks: [record({ status: 'discarded', endedAt: now })],
        compare: {
          a: SIDE_SRC,
          b: { ...SIDE_FORK, status: 'discarded' },
          baseCommit: 'abc123',
        },
      });
      await page.goto(SRC_VS_FORK);
      await expect(page.locator('[data-id="compare-keep-a"]')).toBeDisabled();
      await expect(page.locator('[data-id="compare-keep-reason"]')).toHaveText(
        'Keep already ran for one of these',
      );
      await page.waitForTimeout(400);
      await expectSessionLayout(page);
      expect(errors).toEqual([]);
    });

    test('a large diff starts collapsed', async ({ page }) => {
      const errors = errorsOf(page);
      const big = Array.from({ length: 31 }, (_, i) =>
        [
          `diff --git a/f${i}.ts b/f${i}.ts`,
          `--- a/f${i}.ts`,
          `+++ b/f${i}.ts`,
          '@@ -1 +1 @@',
          `-old ${i}`,
          `+new ${i}`,
        ].join('\n'),
      ).join('\n');
      await install(page, {
        snap: IDLE,
        forks: [record()],
        compare: { a: SIDE_SRC, b: SIDE_FORK, baseCommit: 'abc123' },
        diff: { text: `${big}\n`, truncated: false },
      });
      await page.goto(SRC_VS_FORK);
      await page.locator('[data-id="compare-diff-open"]').click();
      await expect(
        page.locator('[data-id="compare-diff-collapsed-note"]'),
      ).toHaveText(
        'Large change: files start collapsed. Open the ones you want to read.',
      );
      const toggle = page.locator('[data-id="compare-diff-toggle-f0.ts"]');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await expect(page.locator('[data-id="compare-diff"]')).not.toContainText(
        'new 0',
      );
      await toggle.click();
      await expect(
        page.locator('[data-id="compare-diff-file-f0.ts"]'),
      ).toContainText('new 0');
      expect(errors).toEqual([]);
    });

    test('a refused keep shows why and stays on the page', async ({ page }) => {
      const errors = errorsOf(page);
      await install(page, {
        snap: IDLE,
        forks: [record()],
        compare: { a: SIDE_SRC, b: SIDE_FORK, baseCommit: 'abc123' },
        keep: { ok: false, error: 'Wait for both to finish' },
      });
      await page.goto(SRC_VS_FORK);
      await page.locator('[data-id="compare-keep-a"]').click();
      await page.locator('[data-id="compare-keep-yes"]').click();
      await expect(page.locator('[data-id="compare-keep-error"]')).toHaveText(
        'Wait for both to finish',
      );
      await expect(page).toHaveURL(/\/compare\//);
      expect(errors).toEqual([]);
    });
  });
}
