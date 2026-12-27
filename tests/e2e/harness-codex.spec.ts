import { expectSessionLayout } from './helpers/sessionLayout';
import { scriptedSocket } from './helpers/scriptedSocket';
import { expect, test, type Page } from '@playwright/test';
import { setDevice } from 'ugly-app/playwright';

// A Codex session against a scripted UglyNative. The proxy task is
// `harness:codex:<thread id>`: attach() returns a Codex snapshot (a Bash and an Edit
// step, one pending Bash approval and one pending secret question); answers come back
// through task.call `answer`. Home lists it as a Codex row, and the New session switch
// starts Codex. Run at desktop and at phone width.
const SID = 'thr-codex-1';
const CWD = '/w/payments';
const TASK = `harness:codex:${SID}`;
const QUESTION = 'Which API key should I use?';
const SECRET = 'sk-e2e-not-shown';
/** Set CODEX_SHOTS to a folder to save screenshots. */
const SHOTS = process.env['CODEX_SHOTS'];

const SNAPSHOT = {
  sessionId: SID,
  cwd: CWD,
  harness: 'codex',
  state: 'needs_you',
  items: [
    {
      kind: 'user',
      id: 'u1',
      turn: 1,
      text: 'Wire the payments API and run its tests.',
    },
    {
      kind: 'assistant',
      id: 'a1',
      turn: 1,
      text: 'I added the client in pay.ts. Running the tests next.',
    },
    {
      kind: 'tool',
      id: 't1',
      turn: 1,
      name: 'Edit',
      input: { file_path: 'server/pay.ts' },
      status: 'done',
      paths: ['server/pay.ts'],
    },
    {
      kind: 'tool',
      id: 't2',
      turn: 1,
      name: 'Bash',
      input: { command: 'ls server' },
      status: 'done',
      paths: [],
    },
  ],
  pending: [
    {
      id: 'ap1',
      toolName: 'Bash',
      input: { command: 'pnpm run test -- pay' },
      askedAt: Date.now() - 60_000,
      canAlwaysAllow: false,
    },
    {
      id: 'q1',
      toolName: 'AskUserQuestion',
      askedAt: Date.now() - 30_000,
      canAlwaysAllow: false,
      input: {
        questions: [
          { question: QUESTION, header: 'Key', options: [], secret: true },
        ],
      },
    },
  ],
  streamingText: '',
  usage: { contextPct: 12 },
  slashCommands: [],
  codexMode: 'configured',
  codexTurnMode: 'configured',
  codexFullAccess: false,
  codexPermissions: { sandbox: 'workspaceWrite', approval: 'on-request' },
  codexTurnFullAccess: false,
  model: 'gpt-5.5-codex',
  turn: 1,
  queued: [],
};

const CODEX_ROW = {
  guardianIds: ['review-helper'],
  sessionId: SID,
  harness: 'codex',
  title: 'Wire the payments API',
  cwd: CWD,
  lastActive: Date.now() - 60_000,
  diskBytes: 4096,
  status: 'idle',
};
const CLAUDE_ROW = {
  sessionId: 'claude-2',
  harness: 'claude',
  title: 'Fix the lead form',
  cwd: '/w/overhaul',
  lastActive: Date.now() - 3_600_000,
  diskBytes: 8192,
  status: 'not_running',
};
const MODELS = [
  {
    value: 'gpt-5.5-codex',
    displayName: 'GPT-5.5 Codex',
    description: 'Default',
    effortLevels: ['minimal', 'low', 'high'],
  },
  { value: 'gpt-mini', displayName: 'Mini', effortLevels: ['low'] },
];

async function installScriptedNative(
  page: Page,
  taskId = TASK,
  empty = false,
): Promise<void> {
  await scriptedSocket(page);
  await page.addInitScript(
    ([snapshot, taskId, rows, models, cwd]) => {
      const w = window as unknown as Record<string, unknown>;
      w['__AUTH_TOKEN__'] =
        'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
      const calls: { channel: string; payload: unknown }[] = [];
      w['__nativeCalls'] = calls;
      const subs = new Map<string, ((d: unknown) => void)[]>();
      const emit = (e: unknown): void => {
        for (const cb of subs.get(`task.event:${taskId}`) ?? [])
          cb({ event: 'proxy', data: e });
      };
      w['__emit'] = emit;
      w['__disconnectChat'] = () => subs.delete(`task.event:${taskId}`);
      // Answered approvals, kept across a reload like the real task's state.
      const answered = (): string[] =>
        JSON.parse(sessionStorage.getItem('answered') ?? '[]') as string[];
      const started = (): {
        id: string;
        status: string;
        startedAt: number;
        entry: string;
        kind: string;
        params?: unknown;
      }[] => {
        const raw = sessionStorage.getItem('tasks');
        return raw === null ? [] : JSON.parse(raw);
      };
      const snap = () => {
        const s = snapshot as { pending: { id: string }[] };
        const pending = s.pending.filter((p) => !answered().includes(p.id));
        const choice = sessionStorage.getItem('choice');
        return {
          ...(snapshot as object),
          cursor: { run: 'test', seq: 0 },
          pending,
          state: pending.length > 0 ? 'needs_you' : 'running',
          ...JSON.parse(sessionStorage.getItem('agentUpdate') ?? '{}'),
          ...(choice !== null ? JSON.parse(choice) : {}),
        };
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
            cli?: string;
            payload?: Record<string, unknown>;
          },
        ) => {
          calls.push({ channel, payload });
          if (channel === 'uglybot.openStream')
            return Promise.resolve({ id: 'dictation' });
          if (channel === 'uglybot.closeStream') return Promise.resolve();
          if (channel === 'uglybot.sendStream') {
            const frame = payload as {
              type?: string;
              data?: { streamId: string };
            };
            const reply = (type: string, data = {}) => {
              for (const cb of subs.get('uglybot.stream:dictation') ?? [])
                cb({ type, data: { streamId: frame.data?.streamId, ...data } });
            };
            if (frame.type === 'stt:start') reply('stt:ready');
            if (frame.type === 'stt:stop') {
              reply('stt:transcript', {
                text: 'review the changes',
                isFinal: true,
              });
              reply('stt:stopped');
            }
            return Promise.resolve();
          }
          if (channel === 'permissions.query')
            return Promise.resolve({
              granted: { fs: 'granted', process: 'granted' },
            });
          // Studio's view of each CLI: both are installed.
          if (channel === 'cli.status')
            return Promise.resolve(
              payload.cli === 'codex'
                ? { path: '/opt/codex/bin/codex' }
                : {
                    home: '/Users/u',
                    platform: 'darwin',
                    path: '/Users/u/.local/bin/claude',
                    version: '2.1.0',
                    managed: false,
                  },
            );
          if (channel === 'fs.readFileBytes')
            return Promise.resolve({
              data: atob(
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
              ),
            });
          if (channel === 'fs.stat')
            return Promise.resolve({
              size: 1,
              isDirectory: false,
              isFile: true,
              mtimeMs: 1,
            });
          if (channel === 'fs.realpath')
            return Promise.resolve({
              path: (payload as unknown as { path: string }).path,
            });
          if (channel === 'fs.readdir') return Promise.resolve({ entries: [] });
          if (channel === 'task.enum')
            return Promise.resolve({ tasks: started() });
          if (channel === 'task.stop') {
            sessionStorage.setItem(
              'tasks',
              JSON.stringify(started().filter((t) => t.id !== payload.id)),
            );
            return Promise.resolve({ stopped: true });
          }
          if (channel === 'task.start') {
            const p = payload as unknown as {
              id: string;
              entry: string;
              kind: string;
              params?: unknown;
            };
            const all = started().filter((t) => t.id !== p.id);
            all.push({
              id: p.id,
              status: 'running',
              startedAt: Date.now(),
              entry: p.entry,
              kind: p.kind,
              params: p.params,
            });
            sessionStorage.setItem('tasks', JSON.stringify(all));
            return Promise.resolve({ id: p.id });
          }
          if (channel === 'task.call' && payload.id === taskId) {
            const m = payload.method;
            if (m === 'status') {
              const s = snap();
              return Promise.resolve({
                state: s.state,
                cursor: s.cursor,
                pending: s.pending.length,
                sessionId: (snapshot as { sessionId: string }).sessionId,
              });
            }
            if (m === 'interrupt')
              return Promise.resolve({ ok: true, queued: [] });
            if (m === 'attach') return Promise.resolve(snap());
            if (m === 'send' && payload.payload?.['text'] === '/compact')
              return Promise.resolve({
                ok: true,
                queued: snap().state !== 'idle',
              });
            if (m === 'send')
              return Promise.resolve({ ok: true, queued: true });
            if (m === 'ping') return Promise.resolve({ ok: true });
            if (m === 'agentSettings') {
              const change = payload.payload?.['change'] as
                { enabled: boolean } | undefined;
              if (payload.payload?.['section'] === 'skills')
                return Promise.resolve([
                  {
                    name: 'Design',
                    path: '/skills/design/SKILL.md',
                    detail: 'user',
                    enabled: true,
                  },
                ]);
              return Promise.resolve([
                {
                  name: 'notes',
                  detail: 'Personal',
                  enabled: change?.enabled ?? true,
                },
                { name: 'project-tools', detail: 'Managed in configuration' },
              ]);
            }
            if (m === 'models') return Promise.resolve(models);
            if (m === 'recoveries') return Promise.resolve([]);
            if (m === 'steerQueued') {
              if (
                payload.payload?.['index'] !== 1 ||
                payload.payload?.['token'] !== 'turn1/1'
              )
                throw new Error('Wrong queue entry');
              sessionStorage.setItem(
                'agentUpdate',
                JSON.stringify({
                  queued: ['later'],
                  steerToken: 'turn1/2',
                  items: [
                    ...(snapshot as { items: unknown[] }).items,
                    {
                      kind: 'user',
                      id: 'steered',
                      turn: 1,
                      text: 'now\nsecond line',
                    },
                  ],
                }),
              );
              if (sessionStorage.getItem('dropQueueEvent'))
                return new Promise((resolve) => {
                  w['__confirmSteer'] = () => {
                    resolve({ ok: true });
                  };
                });
              emit({
                type: 'queued',
                queued: ['later'],
                steerToken: 'turn1/2',
              });
              return Promise.resolve({ ok: true });
            }
            if (m === 'setCodexPermission') {
              emit({
                type: 'meta',
                model: '',
                slashCommands: [],
                codexMode: payload.payload,
                codexFullAccess: String(payload.payload) === 'full',
              });
              return Promise.resolve({ ok: true });
            }
            if (m === 'setChoice') {
              const c = payload.payload ?? {};
              const model =
                typeof c['model'] === 'string' ? c['model'] : 'gpt-5.5-codex';
              // Codex drops ultracode, like the real proxy.
              const kept: Record<string, unknown> = { model };
              if (typeof c['effort'] === 'string') kept['effort'] = c['effort'];
              sessionStorage.setItem(
                'choice',
                JSON.stringify({ choice: kept, model }),
              );
              emit({ type: 'meta', slashCommands: [], model, choice: kept });
              return Promise.resolve({ choice: kept });
            }
            if (m === 'answer') {
              const id = String(payload.payload?.['approvalId'] ?? '');
              sessionStorage.setItem(
                'answered',
                JSON.stringify([...answered(), id]),
              );
              setTimeout(() => {
                const s = snap();
                emit({ type: 'pending', pending: s.pending });
                emit({ type: 'state', state: s.state });
              }, 50);
              return Promise.resolve({ ok: true });
            }
          }
          // A new session's task (Start in the popup): a resting, empty proxy.
          if (
            channel === 'task.call' &&
            payload.id?.startsWith('harness:') === true
          ) {
            if (payload.method === 'status')
              return Promise.resolve({ state: 'idle', pending: 0 });
            if (payload.method === 'ping') return Promise.resolve({ ok: true });
            return Promise.resolve(undefined);
          }
          if (channel === 'task.call' && payload.id === 'harness-index') {
            const m = payload.method;
            if (m === 'uploadChunk') {
              const part = payload.payload?.['part'] as {
                offset: number;
                data: string;
              };
              return Promise.resolve({
                offset: part.offset + atob(part.data).length,
              });
            }
            if (payload.method === 'codeReview')
              return Promise.resolve({ kind: 'projects', projects: [] });
            if (m === 'personalSettings') {
              const request = payload.payload?.['request'] as {
                section: string;
                change?: { enabled: boolean };
              };
              if (payload.payload?.['harness'] === 'claude')
                return Promise.resolve([
                  {
                    name: 'review',
                    detail: 'Personal',
                    path: '/home/.claude/skills/review/SKILL.md',
                  },
                ]);
              return Promise.resolve([
                {
                  name: request.section === 'skills' ? 'Design' : 'notes',
                  detail: 'Personal',
                  enabled: request.change?.enabled ?? true,
                },
              ]);
            }
            if (m === 'agentFiles')
              return Promise.resolve([
                {
                  name: 'config.toml',
                  detail: 'Personal',
                  path: '/home/.codex/config.toml',
                },
              ]);
            if (m === 'deleteSession') return Promise.resolve({ ok: true });
            if (m === 'list' && w['__stallList']) return new Promise(() => {});
            if (m === 'list') return Promise.resolve(rows);
            if (m === 'listFavorites') return Promise.resolve({ ids: [] });
            if (m === 'listSeen' || m === 'markSeen')
              return Promise.resolve({ since: Date.now(), seen: {} });
            if (m === 'turns') return Promise.resolve([1]);
            if (m === 'aiScan')
              return Promise.resolve({
                comments: [],
                truncated: false,
                timedOut: false,
                scannedAt: 0,
                errors: [],
              });
            if (m === 'sessionWork')
              return Promise.resolve({
                files: [],
                filesOmitted: 0,
                moved: [],
                absent: [],
                absentInside: 0,
                commands: 0,
              });
            if (m === 'changedSince') return Promise.resolve({ changes: null });
            if (m === 'repos')
              return Promise.resolve({ kind: 'single', root: cwd });
            if (m === 'commits') return Promise.resolve([]);
            if (m === 'pickerStart')
              return Promise.resolve({ home: '/w', start: '/w' });
            if (m === 'listDir') {
              const path = String(payload.payload?.['path'] ?? '/w');
              return Promise.resolve({
                path,
                parent: path === '/w' ? null : '/w',
                isRepo: path !== '/w',
                entries:
                  path === '/w'
                    ? [{ name: 'payments', isDir: true, isRepo: true }]
                    : [],
              });
            }
            if (m === 'findRepos')
              return Promise.resolve({
                repos: [{ path: cwd, name: 'payments', branch: 'main' }],
                scannedAt: 1,
                refreshing: false,
              });
            if (m === 'setLastFolder') return Promise.resolve({ ok: true });
            if (m === 'computer')
              return Promise.resolve({
                id: 'e2e-mac-abcd2345',
                name: 'E2E Mac',
              });
            if (m === 'remoteStatus')
              return Promise.resolve({
                enabled: false,
                connected: false,
                registered: false,
                watching: 0,
              });
            return Promise.resolve([]);
          }
          return Promise.resolve(undefined);
        },
      };
    },
    [
      empty ? { ...SNAPSHOT, items: [], pending: [], turn: 0 } : SNAPSHOT,
      taskId,
      empty ? [] : [CODEX_ROW, CLAUDE_ROW],
      MODELS,
      CWD,
    ] as const,
  );
}

type Call = {
  channel: string;
  payload: { id?: string; method?: string; payload?: unknown };
};
function callsOf(page: Page): Promise<Call[]> {
  return page.evaluate(
    () => (window as unknown as { __nativeCalls: Call[] }).__nativeCalls,
  );
}
async function answers(page: Page): Promise<unknown[]> {
  return (await callsOf(page))
    .filter(
      (c) =>
        c.channel === 'task.call' &&
        c.payload.id === TASK &&
        c.payload.method === 'answer',
    )
    .map((c) => c.payload.payload);
}

/** Console errors, minus the scripted token's socket close and the missing service worker. */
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

const LAYOUTS = [
  { name: 'desktop', width: 1280, height: 800, device: 'desktop' },
  { name: 'phone', width: 390, height: 844, device: 'ios' },
] as const;

for (const l of LAYOUTS) {
  test.describe(`at ${l.name} width`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: l.width, height: l.height });
      await installScriptedNative(page);
    });

    test('a Codex session says Codex; approval and secret question answer through the task', async ({
      page,
    }) => {
      const errors = watchErrors(page);
      await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
      await setDevice(page, l.device);

      const card = page.locator('[data-id="approval-card-ap1"]');
      await expect(card).toBeVisible();
      await expect(card.locator('[data-id="approval-target"]')).toHaveText(
        'pnpm run test -- pay',
      );
      // Codex takes no reason with a deny, and has no "Always allow" here.
      await expect(card.locator('[data-id="approval-deny"]')).toHaveText(
        'Deny',
      );
      await expect(page.locator('[data-id="user-u1"]')).toContainText(
        'Wire the payments API',
      );
      const q = page.locator('[data-id="question-card-q1"]');
      await expect(q).toContainText('Codex has a question');
      await expect(q).toContainText(QUESTION);
      await expect(page.locator('[data-id="composer-input"]')).toHaveAttribute(
        'aria-label',
        'Message Codex',
      );
      await expect(page.locator('[data-id="composer-input"]')).toHaveAttribute(
        'placeholder',
        /^Message Codex\./,
      );
      await expect(
        page.locator('[data-id="session-header"]'),
      ).not.toContainText('Claude');
      await expectSessionLayout(page);
      if (SHOTS)
        await page.screenshot({ path: `${SHOTS}/codex-session-${l.name}.png` });

      // Allow: the task hears the approval's id and an allow.
      await card.locator('[data-id="approval-allow"]').click();
      await expect(card).toHaveCount(0);
      await expect.poll(() => answers(page)).toHaveLength(1);
      expect((await answers(page))[0]).toEqual({
        approvalId: 'ap1',
        decision: { behavior: 'allow' },
      });

      // The secret question: typed in a password field, sent as the answer.
      const field = q.locator(
        '[data-id="question-0-secret"] input, input[data-id="question-0-secret"]',
      );
      await expect(field).toHaveAttribute('type', 'password');
      await field.fill(SECRET);
      await q.locator('[data-id="question-submit"]').click();
      await expect(q).toHaveCount(0);
      await expect.poll(() => answers(page)).toHaveLength(2);
      expect((await answers(page))[1]).toEqual({
        approvalId: 'q1',
        decision: { behavior: 'allow', answers: { [QUESTION]: SECRET } },
      });
      await expect(page.locator('body')).not.toContainText(SECRET);
      await expectSessionLayout(page);
      expect(errors).toEqual([]);
    });

    test('the model picker lists Codex models with their efforts and no Ultracode', async ({
      page,
    }) => {
      const errors = watchErrors(page);
      await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
      await setDevice(page, l.device);
      const chip = page.locator('[data-id="composer-model"]');
      await expect(chip).toHaveText('gpt-5.5-codex');
      await chip.click();
      const picker = page.locator('[data-id="model-picker"]');
      await expect(picker).toContainText('Codex model');
      await expect(
        picker.locator('[data-id="model-option-gpt-5.5-codex"]'),
      ).toBeVisible();
      await expect(
        picker.locator('[data-id="model-option-gpt-mini"]'),
      ).toBeVisible();
      await expect(picker.locator('[data-id="ultracode-toggle"]')).toHaveCount(
        0,
      );
      await picker.locator('[data-id="model-option-gpt-5.5-codex"]').click();
      for (const e of ['minimal', 'low', 'high'])
        await expect(picker.locator(`[data-id="effort-${e}"]`)).toBeVisible();
      await expect(picker.locator('[data-id="effort-xhigh"]')).toHaveCount(0);
      await expect(picker.locator('[data-id="effort-max"]')).toHaveCount(0);
      await picker.locator('[data-id="effort-high"]').click();
      await expect(chip).toHaveText('gpt-5.5-codex · high');
      // Mini offers only low.
      await picker.locator('[data-id="model-option-gpt-mini"]').click();
      await expect(picker.locator('[data-id="effort-low"]')).toBeVisible();
      await expect(picker.locator('[data-id="effort-high"]')).toHaveCount(0);
      const sent = (await callsOf(page))
        .filter(
          (c) => c.channel === 'task.call' && c.payload.method === 'setChoice',
        )
        .map((c) => c.payload.payload as Record<string, unknown>);
      expect(
        sent.some((c) => 'ultracode' in c && c['ultracode'] === true),
      ).toBe(false);
      await page.keyboard.press('Escape');
      expect(errors).toEqual([]);
    });

    test('Home lists the Codex row; opening it goes to the Codex route', async ({
      page,
    }) => {
      const errors = watchErrors(page);
      await page.goto('/');
      await setDevice(page, l.device);
      const row = page.locator(`[data-id="session-row-${SID}"]`);
      await expect(row).toBeVisible();
      await expect(row).toContainText('Codex');
      await expect(
        page.locator('[data-id="session-row-claude-2"]'),
      ).toBeVisible();
      await expectSessionLayout(page);
      await page.locator(`[data-id="open-${SID}"]`).click();
      await expect(page).toHaveURL(
        new RegExp(
          `/s/${SID}\\?.*cwd=%2Fw%2Fpayments.*h=codex|/s/${SID}\\?.*h=codex.*cwd=%2Fw%2Fpayments`,
        ),
      );
      await expect(page.locator('[data-id="approval-card-ap1"]')).toBeVisible();
      expect(errors).toEqual([]);
    });

    test('the New session switch picks Codex and Start lands on the Codex route', async ({
      page,
    }) => {
      const errors = watchErrors(page);
      await page.goto('/');
      await setDevice(page, l.device);
      await page.locator('[data-id="new-session"]').click();
      const popup = page.locator('[data-id="new-session-popup"]');
      await expect(popup).toBeVisible();
      const codex = popup.locator('[data-id="new-session-harness-codex"]');
      await codex.click();
      await expect(codex).toHaveAttribute('aria-selected', 'true');
      await expect(
        popup.locator('[data-id="new-session-no-codex"]'),
      ).toHaveCount(0);
      await popup.locator('[data-id="new-session-repo-payments"]').click();
      await expect(
        popup.locator('[data-id="new-session-chosen"]'),
      ).toContainText('payments');
      await popup.locator('[data-id="new-session-start"]').click();
      await expect(page).toHaveURL(/\/s\/[^?]+\?.*h=codex/);
      const remembered = (await callsOf(page))
        .filter(
          (c) =>
            c.channel === 'task.call' && c.payload.method === 'setLastFolder',
        )
        .map((c) => c.payload.payload);
      expect(remembered).toEqual([{ path: CWD, harness: 'codex' }]);
      expect(errors).toEqual([]);
    });
  });
}

test('a new Codex session moves to its thread id with one URL replace, not a loop', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __replaces: number };
    w.__replaces = 0;
    const orig = history.replaceState.bind(history);
    history.replaceState = (...a: Parameters<History['replaceState']>) => {
      w.__replaces++;
      orig(...a);
    };
  });
  // The page opens under its own id; the proxy's snapshot names the real thread.
  await installScriptedNative(page, 'harness:codex:page-1');
  await page.goto(`/s/page-1?cwd=${encodeURIComponent(CWD)}&h=codex&new=1`);
  await expect(page).toHaveURL(new RegExp(`/s/${SID}\\?`));
  await expect(page).toHaveURL(/h=codex/);
  // The snapshot has a user message, so ?new=1 is dropped too.
  await expect(page).not.toHaveURL(/new=1/);
  // The old page alone can satisfy a count of one before the new page
  // mounts. Assert uniqueness after the transition has had time to settle.
  await page.waitForTimeout(500);
  await expect(page.locator('[data-id="approval-card-ap1"]')).toHaveCount(1);
  await expect(page.locator('[data-id="approval-card-ap1"]')).toBeVisible();
  const n = await page.evaluate(
    () => (window as unknown as { __replaces: number }).__replaces,
  );
  expect(n).toBeLessThan(15);
});

test('Codex full access requires confirmation and can be switched off', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  const chip = page.locator('[data-id="composer-permissions"]');
  await expect(chip).toHaveText('Workspace write · Ask on request');
  const choose = async (mode: string): Promise<void> => {
    await chip.click();
    await page.locator(`[data-id="codex-mode-${mode}"]`).click();
  };
  await choose('readOnly');
  await expect(chip).toHaveText('Next: Read only');
  await choose('full');
  await page.locator('[data-id="codex-access-cancel"]').click();
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await choose('full');
  await page.locator('[data-id="codex-access-yes"]').click();
  await expect(chip).toHaveText('Next: Full access');
  await choose('configured');
  await expect(chip).toHaveText('Workspace write · Ask on request');
});

test('a silent chat catches up from the sidebar poll without losing the draft', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  const input = page.locator('[data-id="composer-input"]');
  const logs: string[] = [];
  page.on('console', (msg) => {
    if (msg.text().includes('[chat-sync]')) logs.push(msg.text());
  });
  await input.fill('Keep this draft');
  // No event, focus change, ping cursor or send. Only status and attach know.
  await page.evaluate(() => {
    (window as unknown as { __disconnectChat: () => void }).__disconnectChat();
    sessionStorage.setItem(
      'agentUpdate',
      JSON.stringify({
        cursor: { run: 'test', seq: 3 },
        state: 'idle',
        pending: [],
        items: [
          {
            kind: 'assistant',
            id: 'missing',
            turn: 1,
            text: 'Recovered reply',
          },
        ],
      }),
    );
  });
  await expect(page.getByText('Recovered reply', { exact: true })).toBeVisible({
    timeout: 12000,
  });
  await expect(input).toHaveValue('Keep this draft');
  expect(logs.join(' ')).toContain('[chat-sync] mismatch');
  expect(logs.join(' ')).toContain('[chat-sync] snapshot applied');
  expect(logs.join(' ')).not.toMatch(/Keep this draft|Recovered reply/);
  await page.evaluate(() => {
    const emit = (window as unknown as { __emit: (e: unknown) => void }).__emit;
    emit({
      type: 'items',
      cursor: { run: 'test', seq: 4 },
      items: [{ kind: 'assistant', id: 'next', turn: 2, text: 'Live again' }],
    });
  });
  await expect(page.getByText('Live again', { exact: true })).toBeVisible({
    timeout: 2000,
  });
  await expect(page.getByText('Recovered reply', { exact: true })).toHaveCount(
    1,
  );
});

test('attachments survive reload and send without text or reuploading', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  await page.locator('[data-id="composer-attach"]').click();
  const open = page.waitForEvent('filechooser');
  await page.locator('[data-id="attach-files"]').click();
  await (
    await open
  ).setFiles({
    name: 'receipt.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.alloc(31000, 42),
  });
  const chip = page.locator('[data-id="attachment-chip"]');
  await expect(chip).toContainText('receipt.pdf');
  const send = page.locator('[data-id="composer-send"]');
  await expect(send).toBeEnabled();
  expect(
    (await callsOf(page)).filter((c) => c.payload?.method === 'uploadChunk'),
  ).toHaveLength(2);
  await page.reload();
  await expect(chip).toContainText('receipt.pdf');
  const input = page.locator('[data-id="composer-input"]');
  await input.press('ArrowUp');
  await expect(chip).toHaveCount(0);
  await input.press('ArrowDown');
  await expect(chip).toContainText('receipt.pdf');
  await send.click();
  await expect(chip).toHaveCount(0);
  const calls = await callsOf(page);
  expect(calls.filter((c) => c.payload?.method === 'uploadChunk')).toHaveLength(
    0,
  );
  expect(
    calls.find((c) => c.payload?.method === 'send')?.payload.payload,
  ).toMatchObject({
    text: expect.stringContaining('receipt.pdf (31000 bytes)'),
  });
});

test('Codex usage links to OpenAI credit settings', async ({ page }) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  await expect(page.locator('[data-id="composer-input"]')).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __emit: (event: unknown) => void }).__emit({
      type: 'usage',
      usage: { weekPct: 80 },
    });
  });
  await page.locator('[data-id="usage-badge"]').click();
  const link = page
    .locator('[data-id="usage-details"]')
    .getByRole('link', { name: 'Manage OpenAI credits and plan' });
  await expect(link).toHaveAttribute(
    'href',
    'https://chatgpt.com/codex/settings/usage',
  );
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
});

test('arrow history browses complete user messages and restores drafts at the text boundaries', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  const input = page.locator('[data-id="composer-input"]');
  await input.fill('Current draft');
  await page.evaluate(() => {
    (window as unknown as { __emit: (event: unknown) => void }).__emit({
      type: 'items',
      items: [
        { kind: 'user', id: 'u2', turn: 2, text: 'Second message' },
        { kind: 'user', id: 'u3', turn: 3, text: 'Partial', clipped: true },
      ],
    });
  });
  await expect(page.locator('[data-id="user-u2"]')).toBeVisible();
  const caret = async (start: number, end = start) => {
    await input.evaluate(
      (el: HTMLTextAreaElement, [a, b]) => el.setSelectionRange(a, b),
      [start, end] as const,
    );
  };
  await caret(4);
  await input.press('ArrowUp');
  await expect(input).toHaveValue('Current draft');
  await caret(0, 4);
  await input.press('ArrowUp');
  await expect(input).toHaveValue('Current draft');
  await caret(0);
  await input.press('ArrowUp');
  await expect(input).toHaveValue('Second message');
  await caret(0);
  await input.press('ArrowUp');
  await expect(input).toHaveValue('Wire the payments API and run its tests.');
  await input.press('ArrowDown');
  await expect(input).toHaveValue('Second message');
  await input.press('ArrowLeft');
  await input.press('ArrowDown');
  await expect(input).toHaveValue('Second message');
  await input.press('End');
  await input.press('ArrowDown');
  await expect(input).toHaveValue('Current draft');
  const wrapped = 'Long draft with soft wraps '.repeat(24);
  await input.fill(wrapped);
  await input.press('ArrowUp');
  await expect(input).toHaveValue(wrapped);
  await input.fill('first line\nsecond line');
  await input.press('ArrowUp');
  await expect(input).toHaveValue('first line\nsecond line');
  await caret(3);
  await input.press('ArrowUp');
  await expect(input).toHaveValue('first line\nsecond line');
  await caret(0);
  await input.press('ArrowUp');
  await expect(input).toHaveValue('Second message');
  await input.press('ArrowDown');
  await expect(input).toHaveValue('first line\nsecond line');
  await input.fill('');
  await input.press('ArrowUp');
  await expect(input).toHaveValue('Second message');
  await input.press('ArrowDown');
  await expect(input).toHaveValue('');
});

test('sent history searches user messages and keeps the existing draft', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  const input = page.locator('[data-id="composer-input"]');
  await input.fill('Existing draft');
  await page.locator('[data-id="sent-history"]').click();
  await page.locator('[data-id="sent-search"] input').fill('payments');
  await page.locator('[data-id="sent-message-u1"]').click();
  await expect(input).toHaveValue(
    'Wire the payments API and run its tests.\n\nExisting draft',
  );
});
test('the queue shows multiline messages and sends a selected message now', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  const input = page.locator('[data-id="composer-input"]');
  await expect(input).toBeVisible();
  await page.evaluate(() => {
    const emit = (window as unknown as { __emit: (e: unknown) => void }).__emit;
    emit({
      type: 'queued',
      queued: ['later', 'now\nsecond line'],
      steerToken: 'turn1/1',
    });
  });
  const queue = page.locator('[data-id="composer-queued"]');
  await expect(queue).toContainText('second line');
  await page.evaluate(() => sessionStorage.setItem('dropQueueEvent', 'true'));
  const send = page.getByRole('button', { name: 'Send queued message 2 now' });
  await expect(send.locator('svg')).toBeVisible();
  await expect(send).toHaveText('');
  await send.click();
  await expect(queue.locator('[data-id="queue-busy"]')).toBeVisible();
  await expect(queue).toContainText('second line');
  await expect(queue.locator('[data-id^=queue-send-]')).toHaveCount(0);
  await page.evaluate(() => {
    (window as unknown as { __confirmSteer: () => void }).__confirmSteer();
  });
  await expect(page.locator('[data-id="queue-receipt"]')).toHaveText(
    'Sent to the current turn',
  );
  await expect(page.locator('[data-id="user-steered"]')).toContainText(
    'second line',
  );
  await expect(queue).toContainText('Queued (1)');
  await expect(queue).toContainText('later');
  await expect(queue).not.toContainText('second line');
  await page.evaluate(() => {
    const emit = (window as unknown as { __emit: (e: unknown) => void }).__emit;
    emit({ type: 'queued', queued: [] });
    emit({ type: 'pending', pending: [] });
    emit({
      type: 'items',
      items: [{ kind: 'turnEnd', id: 'end', turn: 1, paths: ['pay.ts'] }],
    });
    emit({ type: 'state', state: 'idle' });
  });
  await expect(queue).toHaveCount(0);
  await expect(input).toHaveValue('');
  await expect(page.locator('[data-id="accept-suggestion"]')).toHaveCount(0);
  await page.evaluate(() => {
    const emit = (window as unknown as { __emit: (e: unknown) => void }).__emit;
    emit({ type: 'suggestion', text: 'From the agent' });
  });
  await page.locator('[data-id="accept-suggestion"]').click();
  await expect(input).toHaveValue('From the agent');
});

test('a phone opens desktop links with bottom navigation that stays behind the keyboard', async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w['__AUTH_TOKEN__'] =
      'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
  });
  await scriptedSocket(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const computerId = 'linked-mac';
  const previewCalls: string[] = [];
  const grantId = '3fcff882-091d-47e1-b42b-85ba424d37cd';
  await page.route(
    'https://' + grantId + '-preview.ugly.bot/**',
    async (route) => {
      const form = new URLSearchParams(route.request().postData() ?? '');
      await route.fulfill({
        contentType: 'text/html',
        body: '<h1>Local site ' + form.get('path') + '</h1>',
      });
    },
  );
  await page.route('**/api/remoteComputers', async (route) => {
    await route.fulfill({
      json: {
        result: {
          computers: [
            { computerId, name: 'Mac', lastSeen: Date.now(), status: 'online' },
          ],
        },
      },
    });
  });
  let releaseList!: () => void;
  let releaseAttach!: () => void;
  const listGate = new Promise<void>((resolve) => {
    releaseList = resolve;
  });
  const attachGate = new Promise<void>((resolve) => {
    releaseAttach = resolve;
  });
  let showQueue = false;
  let finished = false;
  let sends = 0;
  let confirmed = false;
  let releaseSend!: () => void;
  const sendGate = new Promise<void>((resolve) => {
    releaseSend = resolve;
  });
  await page.route('**/api/remoteCall', async (route) => {
    const { input } = route.request().postDataJSON() as {
      input: {
        method: string;
        callId: string;
        viewerId: string;
        payload?: { action?: string; path?: string };
      };
    };
    if (input.method === 'previewSite')
      previewCalls.push(input.payload?.action ?? '');
    if (input.method === 'list') await listGate;
    if (input.method === 'attach') await attachGate;
    if (input.method === 'send') {
      sends++;
      await sendGate;
    }
    const previewText = input.payload?.path?.endsWith('notes.md')
      ? '# Project notes\n\n[Code](src/index.ts#L2)'
      : input.payload?.path?.endsWith('index.ts')
        ? 'line one\nline two'
        : '<h1>Rendered on phone</h1><script>document.querySelector("h1").textContent+=location.hash</script>';
    const result =
      input.method === 'previewSite'
        ? { id: grantId, ticket: 'e97c4d16-3a66-4718-8923-3ea59fb29a97' }
        : input.method === 'readFile'
          ? {
              kind: 'text',
              text: previewText,
              mtime: 1,
              editable: false,
            }
          : input.method === 'resolveChatFile'
            ? {
                path: input.payload?.path?.endsWith('.html')
                  ? CWD + '/demo.html'
                  : input.payload?.path,
              }
            : input.method === 'tree'
              ? [
                  {
                    name: 'receipt.pdf',
                    isDir: false,
                    path: CWD + '/receipt.pdf',
                  },
                ]
              : input.method === 'attachDesktopFile'
                ? {
                    name: 'receipt.pdf',
                    size: 3,
                    id: '9331a8e4-8540-4e08-91ee-a50434534434',
                  }
                : input.method === 'uploadChunk'
                  ? { offset: 3 }
                  : input.method === 'list'
                    ? {
                        computer: { id: computerId, name: 'Mac' },
                        sessions: [
                          {
                            ...CODEX_ROW,
                            repo: 'payments',
                            pending: 0,
                            limits: { at: 1, fiveHourPct: 36 },
                          },
                          {
                            ...CLAUDE_ROW,
                            repo: 'overhaul',
                            pending: 0,
                            unreadAt: CLAUDE_ROW.lastActive,
                          },
                          {
                            ...CLAUDE_ROW,
                            sessionId: 'ask-3',
                            title: 'Update the checkout',
                            repo: 'payments',
                            status: 'needs_you',
                            pending: 1,
                            updatePreview:
                              'Which payment methods should be available?',
                          },
                          ...Array.from({ length: 30 }, (_, i) => ({
                            ...CLAUDE_ROW,
                            sessionId: 'extra-' + i,
                            title: 'Extra ' + i,
                            favorite: false,
                            repo: 'overhaul',
                            pending: 0,
                            lastActive: 1000 - i,
                          })),
                        ],
                      }
                    : input.method === 'attach'
                      ? {
                          snap: {
                            ...SNAPSHOT,
                            usage: { contextPct: 12, weekPct: 28 },
                            state: finished ? 'idle' : 'running',
                            warning: 'Codex is retrying. Reconnecting… 1/5',
                            queued:
                              showQueue && !finished ? ['Review next'] : [],
                            steerToken:
                              showQueue && !finished ? 'active/3' : undefined,
                            pending: [],
                            items: finished
                              ? [
                                  ...SNAPSHOT.items,
                                  {
                                    kind: 'user',
                                    id: 'steered',
                                    turn: 1,
                                    text: 'Review next',
                                  },
                                  {
                                    kind: 'subagent',
                                    id: 'reviewer',
                                    turn: 1,
                                    description: 'Review receipts',
                                    prompt: 'Check tests',
                                    status: 'running',
                                    activity: 'Reading tests',
                                    background: true,
                                    toolUses: 1,
                                  },
                                  {
                                    kind: 'assistant',
                                    id: 'a2',
                                    turn: 1,
                                    text: 'All payment tests passed.',
                                  },
                                  {
                                    kind: 'turnEnd',
                                    id: 'end',
                                    turn: 1,
                                    paths: [],
                                  },
                                  ...(confirmed
                                    ? [
                                        {
                                          kind: 'user',
                                          id: 'confirmed',
                                          turn: 2,
                                          text: 'Keep this draft',
                                        },
                                      ]
                                    : []),
                                ]
                              : [
                                  ...Array.from({ length: 40 }, (_, i) => ({
                                    kind: 'user',
                                    id: 'history-' + i,
                                    turn: 1,
                                    text: 'Earlier message ' + i,
                                  })),
                                  ...SNAPSHOT.items,
                                  {
                                    kind: 'assistant',
                                    id: 'preview',
                                    turn: 1,
                                    text: '[Mobile preview](../previews/phone.png) [Demo HTML](./demo.html#settings) [Notes](./notes.md) `src/index.ts:2` [Live](http://localhost:5173/deep?q=8#part) http://127.0.0.1:4321',
                                  },
                                ],
                          },
                          seq: 0,
                          run: 'run-1',
                          direct: true,
                          supportsTargetRun: true,
                          trimmed: false,
                        }
                      : input.method === 'agentHistory'
                        ? {
                            token: 'disk',
                            done: true,
                            text: JSON.stringify({
                              more: false,
                              items: [
                                {
                                  kind: 'user',
                                  id: 'saved-agent',
                                  turn: 1,
                                  text: 'Saved request for the reviewer.',
                                },
                              ],
                            }),
                          }
                        : input.method === 'historyChunk'
                          ? {
                              token: 'read',
                              done: true,
                              text: JSON.stringify({
                                more: false,
                                items: [
                                  {
                                    id: 'test-agent',
                                    kind: 'assistant',
                                    text: 'Receipt checks are running.',
                                    turn: 1,
                                  },
                                ],
                              }),
                            }
                          : input.method === 'settingsRead'
                            ? [
                                {
                                  name: 'Project notes',
                                  detail: 'Personal',
                                  status: 'connected',
                                  tools: ['Search notes'],
                                },
                              ]
                            : input.method === 'chatPreview'
                              ? {
                                  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
                                  size: 68,
                                }
                              : input.method === 'aiComments.list'
                                ? {
                                    scanId: 'empty',
                                    comments: [],
                                    next: null,
                                    truncated: false,
                                    timedOut: false,
                                  }
                                : { ok: true };
    const bytes = input.payload?.path?.endsWith('.png')
      ? Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          'base64',
        )
      : Buffer.from(previewText);
    await page.evaluate(
      (frame) => {
        window.dispatchEvent(
          new CustomEvent('push-notification-received', { detail: frame }),
        );
      },
      {
        r: 'ugly-code/1',
        kind: 'reply',
        computerId,
        viewerId: input.viewerId,
        callId: input.callId,
        ok: true,
        result:
          input.method === 'previewFile'
            ? { size: bytes.length, data: bytes.toString('base64'), mtime: 1 }
            : result,
      },
    );
    await route.fulfill({ json: { result: { delivered: 1 } } });
  });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  const loading = page.locator('[data-id="phone-composer-placeholder"]');
  const bar = page.locator('[data-id="phone-glass-bar"]');
  const footer = page.locator('[data-id="remote-session-title"]');
  await expect(loading).toBeVisible();
  const headerY = (await bar.boundingBox())!.y;
  const footerY = (await footer.boundingBox())!.y;
  const box = (await loading.boundingBox())!;
  releaseList();
  await expect(page).toHaveURL(new RegExp('/linked-mac/' + SID));
  await expect(page.locator('[data-id="remote-home-loading"]')).toHaveCount(0);
  await expect(footer).toHaveText(CODEX_ROW.title);
  expect((await bar.boundingBox())!.y).toBe(headerY);
  expect((await footer.boundingBox())!.y).toBe(footerY);
  const firstPaint = page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const measure = (): void => {
          const list = document.querySelector('[data-id="chat-list"]');
          if (!list) {
            requestAnimationFrame(measure);
            return;
          }
          resolve(list.scrollHeight - list.scrollTop - list.clientHeight);
        };
        requestAnimationFrame(measure);
      }),
  );
  releaseAttach();
  const composer = page.locator('[data-id="composer"]');
  await expect(composer).toBeVisible();
  const input = page.locator('[data-id="composer-input"]');
  await expect(page.locator('[data-id="composer-stop"]')).toBeVisible();
  expect((await bar.boundingBox())!.y).toBe(headerY);
  expect((await footer.boundingBox())!.y).toBe(footerY);
  expect(await firstPaint).toBeLessThanOrEqual(2);
  const activeBox = (await composer.boundingBox())!;
  expect(Math.abs(activeBox.y - box.y)).toBeLessThan(3);
  await expect(page.locator('[data-id="session-warning"]')).toContainText(
    'retrying',
  );
  const transcript = page.locator('[data-id="chat-list"]');
  await page.getByText('Demo HTML', { exact: true }).click();

  await expect(
    page.frameLocator('[data-id="html-preview"]').getByRole('heading'),
  ).toHaveText('Rendered on phone#settings');
  await page.locator('[data-id="view-close"]').click();
  await page.getByText('Notes', { exact: true }).click();
  await expect(page.locator('.uc-markdown')).toContainText('Project notes');
  await page.locator('.uc-markdown').getByText('Code', { exact: true }).click();
  await expect(
    page.locator('[data-id="file-viewer"] .cm-content'),
  ).toContainText('line two');
  await page.locator('[data-id="view-close"]').click();
  await page.getByText('src/index.ts:2', { exact: true }).click();
  await expect(
    page.locator('[data-id="file-viewer"] .cm-content'),
  ).toContainText('line two');
  await page.locator('[data-id="view-close"]').click();
  await page.getByText('http://127.0.0.1:4321', { exact: true }).click();
  await expect(page.locator('[data-id="phone-website"]')).toContainText(
    '127.0.0.1:4321',
  );
  await page.locator('[data-id="preview-close"]').click();
  expect(previewCalls).toEqual([]);
  await input.fill('Draft before preview');
  await page.getByText('Live', { exact: true }).click();
  await page.locator('[data-id="preview-approve"]').click();
  await expect(
    page.frameLocator('[data-id="website-preview"]').getByRole('heading'),
  ).toHaveText('Local site /deep?q=8#part');
  await page.locator('[data-id="preview-desktop"]').click();
  await expect.poll(() => previewCalls).toEqual(['start', 'desktop']);
  await page.locator('[data-id="preview-ask"]').click();
  await expect.poll(() => previewCalls).toEqual(['start', 'desktop', 'stop']);
  await expect(input).toHaveValue(
    /Draft before preview[\s\S]*Please review .*deep/,
  );
  await input.fill('');
  await input.blur();
  await page.getByText('Mobile preview', { exact: true }).click();
  await expect(page.locator('[data-id="file-viewer"] img')).toBeVisible();
  await page.locator('[data-id="view-close"]').click();
  await transcript.evaluate((el) => {
    el.scrollTop -= 140;
  });
  await expect(page.locator('[data-id="chat-jump-latest"]')).toBeVisible();
  const gap = await page.evaluate(() => {
    const list = document.querySelector('[data-id="chat-list"]')!;
    const next = document.querySelector('[data-composer-box]')!;
    return (
      next.getBoundingClientRect().top - list.getBoundingClientRect().bottom
    );
  });
  expect(gap).toBeLessThan(-40);
  await page.locator('[data-id="chat-jump-latest"]').click();
  const updates = page.locator('[data-id="session-updates"]');
  await expect(updates).toHaveAccessibleName(
    'Other sessions, 1 question, 1 finished',
  );
  await expect(updates.locator('.su-word').first()).toBeHidden();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const mic = (await page
      .locator('[data-id="composer-dictate"]')
      .boundingBox())!;
    const badge = (await updates.boundingBox())!;
    const send = (await page
      .locator('[data-id="composer-send"]')
      .boundingBox())!;
    expect(badge.x + badge.width).toBeLessThanOrEqual(mic.x);
    expect(send.x + send.width).toBeLessThanOrEqual(width - 10);
  }
  await updates.click();
  await expect(
    page.getByRole('dialog', { name: 'Other sessions' }),
  ).toContainText('Which payment methods');
  await page.locator('[data-id="updates-mark-read"]').click();
  await expect(updates).toHaveAccessibleName('Other sessions, 1 question');
  await page.locator('[data-id="close-updates"]').click();
  const refresh = () =>
    page.evaluate(() => {
      for (const value of ['hidden', 'visible']) {
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value,
        });
        document.dispatchEvent(new Event('visibilitychange'));
      }
      Reflect.deleteProperty(document, 'visibilityState');
    });
  showQueue = true;
  await refresh();
  await expect(page.locator('[data-id="edit-queue-0"]')).toHaveCount(0);
  const edit = page.waitForRequest(
    (r) =>
      r.url().endsWith('/api/remoteCall') &&
      r.postDataJSON()?.input?.method === 'editQueue',
  );
  const iconCenter = (id: string) =>
    page.locator(`[data-id="${id}"] svg`).evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return rect.top + rect.height / 2;
    });
  expect(await iconCenter('delete-queue-0')).toBe(
    await iconCenter('queue-send-0'),
  );
  await page.locator('[data-id="delete-queue-0"]').click();
  expect((await edit).postDataJSON().input.payload).toEqual({
    index: 0,
    expected: ['Review next'],
    change: { remove: true },
  });
  const steer = page.waitForRequest(
    (r) =>
      r.url().endsWith('/api/remoteCall') &&
      r.postDataJSON()?.input?.method === 'steerQueued',
  );
  await page.locator('[data-id="queue-send-0"]').click();
  expect((await steer).postDataJSON().input.payload).toEqual({
    index: 0,
    token: 'active/3',
  });
  await page.locator('[data-id="composer-attach"]').click();
  await page.locator('[data-id="attach-desktop"]').click();
  await expect(page.locator('[data-id="file-picker-up"]')).toBeDisabled();
  await page.locator('[data-id="file-picker-file"]').click();
  await page.locator('[data-id="file-picker-confirm"]').click();
  await expect(page.locator('[data-id="attachment-chip"]')).toContainText(
    'receipt.pdf',
  );
  await expect(page.locator('[data-id="composer-send"]')).toBeEnabled();
  await page.locator('[data-id="attachment-remove"]').click();
  await page.locator('[data-id="composer-attach"]').click();
  const photo = page.waitForEvent('filechooser');
  await page.locator('[data-id="attach-photo"]').click();
  await (
    await photo
  ).setFiles({
    name: 'example.png',
    mimeType: 'image/png',
    buffer: Buffer.from('abc'),
  });
  await expect(page.locator('[data-id="composer-send"]')).toBeEnabled();
  await expect(page.locator('[data-id="attachment-chip"]')).toContainText(
    'example.png',
  );
  await page.locator('[data-id="attachment-remove"]').click();
  await expect(page.locator('[data-id="composer-send"]')).toBeDisabled();
  await input.fill('Keep this draft');
  finished = true;
  await refresh();
  await expect(page.getByText('All payment tests passed.')).toBeVisible();
  await expect(page.locator('[data-id="session-warning"]')).toHaveCount(0);
  await page.locator('[data-id="strip-agent-reviewer"]').click();
  await expect(page.getByText('Receipt checks are running.')).toBeVisible();
  await expect(page.getByText('Saved request for the reviewer.')).toBeVisible();
  const stop = page.waitForRequest(
    (r) =>
      r.url().endsWith('/api/remoteCall') &&
      r.postDataJSON()?.input?.method === 'stopSubagent',
  );
  await page.locator('[data-id="phone-agent-stop"]').click();
  expect((await stop).postDataJSON().input.payload).toEqual({
    toolUseId: 'reviewer',
  });
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-id="phone-agent"]')).toHaveCount(0);
  await expect(input).toHaveValue('Keep this draft');
  await expect(page.locator('[data-id="composer-stop"]')).toHaveCount(0);
  const title = page.locator('[data-id="remote-session-title"]');
  const tabs = page.locator('[data-id="phone-tabs"]');
  const top = (id: string) =>
    page
      .locator(`[data-id="${id}"]`)
      .evaluate((el) => el.getBoundingClientRect().top);
  await expect(title).toHaveText(CODEX_ROW.title);
  await expect(tabs).toBeVisible();
  expect(await top('phone-tabs')).toBe(await top('phone-sessions'));
  expect(await top('phone-tabs')).toBe(await top('phone-session-menu'));
  expect(await top('remote-session-title')).toBeGreaterThanOrEqual(
    await composer.evaluate((el) => el.getBoundingClientRect().bottom),
  );
  await page.evaluate(() => {
    document.documentElement.style.setProperty(
      '--safe-area-inset-bottom',
      '42px',
    );
  });
  await expect
    .poll(() => composer.evaluate((el) => el.getBoundingClientRect().bottom))
    .toBeLessThanOrEqual(802);
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('safe-area-insets', {
        detail: { top: 40, bottom: 42, left: 0, right: 0 },
      }),
    );
    window.dispatchEvent(
      new CustomEvent('keyboard-height', { detail: { height: 300 } }),
    );
  });
  await expect
    .poll(() =>
      composer.evaluate((el) => Math.round(el.getBoundingClientRect().bottom)),
    )
    .toBe(544);
  await expect(title).toBeHidden();
  await expect(tabs).toBeHidden();
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('keyboard-height', { detail: { height: 0 } }),
    );
  });
  await expect
    .poll(() =>
      composer.evaluate((el) => Math.round(el.getBoundingClientRect().bottom)),
    )
    .toBeLessThanOrEqual(802);
  await expect(title).toBeVisible();
  expect(await top('remote-session-title')).toBeGreaterThanOrEqual(
    await composer.evaluate((el) => el.getBoundingClientRect().bottom),
  );
  await expect(tabs).toBeVisible();
  expect(await top('phone-tabs')).toBeGreaterThanOrEqual(
    await composer.evaluate((el) => el.getBoundingClientRect().bottom),
  );
  expect(await top('remote-session-title')).toBeGreaterThanOrEqual(
    await tabs.evaluate((el) => el.getBoundingClientRect().bottom),
  );
  expect(
    await title.evaluate((el) => el.getBoundingClientRect().bottom),
  ).toBeLessThanOrEqual(802);
  expect(
    await tabs.evaluate((el) => el.getBoundingClientRect().bottom),
  ).toBeLessThanOrEqual(802);
  const glass = page.locator('[data-id="phone-glass-bar"]');
  await expect(glass.locator('[data-id="remote-back"]')).toHaveCount(0);
  await expect(glass.locator('[data-id="phone-session-menu"]')).toBeVisible();
  await expect(page.locator('[data-id="phone-header-bar"]')).toHaveCSS(
    'background-color',
    'rgba(0, 0, 0, 0)',
  );
  expect(
    await title.evaluate((el) => el.getBoundingClientRect().left),
  ).toBeGreaterThanOrEqual(24);
  await page.locator('[data-id="composer-send"]').click();
  const outgoing = page.locator('[data-id="outgoing-message"]');
  await expect(outgoing).toContainText('Keep this draft');
  await expect(outgoing).toContainText('Sending');
  await input.fill('Next draft');
  releaseSend();
  await expect(outgoing).toContainText('Sent');
  confirmed = true;
  await expect(page.locator('[data-id="user-confirmed"]')).toHaveText(
    'Keep this draft',
  );
  await expect(outgoing).toHaveCount(0);
  expect(sends).toBe(1);
  await expect(input).toHaveValue('Next draft');
  await page.setViewportSize({ width: 320, height: 650 });
  expect(await top('phone-tabs')).toBe(await top('phone-sessions'));
  expect(await top('phone-tabs')).toBe(await top('phone-session-menu'));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
  expect(
    await tabs
      .locator('.gt-label')
      .evaluateAll((els) =>
        els.every((el) => el.scrollWidth <= el.clientWidth),
      ),
  ).toBe(true);
  await expect(page.locator('[data-id="session-load-error"]')).toHaveCount(0);
  await expect(page.locator('[data-id^="turn-menu-open-"]')).toHaveCount(0);
  await page.locator('[data-id="phone-session-menu"]').click();
  const menuStyle = (id: string) =>
    page.locator(`[data-id="${id}"]`).evaluate((el) => {
      const { height, borderRadius, fontSize, fontWeight, backgroundColor } =
        getComputedStyle(el);
      return { height, borderRadius, fontSize, fontWeight, backgroundColor };
    });
  expect(await menuStyle('phone-app-settings')).toEqual(
    await menuStyle('menu-turns'),
  );
  await page.screenshot({
    path: info.outputPath('phone-controls.png'),
    animations: 'disabled',
  });
  await page.locator('[data-id="phone-app-settings"]').click();
  await page.locator('[data-id="settings-section-MCP"]').click();
  const settings = page.locator('[data-id="app-settings"]');
  await expect(settings).toContainText('Read-only');
  await expect(settings).toContainText('Project notes');
  await settings.locator('summary').click();
  await expect(settings.getByText('Search notes')).toBeVisible();
  await expect(settings.locator('[data-id="settings-add"]')).toHaveCount(0);
  await page.locator('[data-id="app-settings-close"]').click();
  await page.locator('[data-id="phone-session-menu"]').click();
  await page.locator('[data-id="menu-turns"]').click();
  await expect(page.locator('[data-id="undo-turn-1"]')).toBeEnabled();
  await expect(page.locator('[data-id="session-turns"]')).toContainText(
    'Wire the payments API',
  );
  await page.keyboard.press('Escape');
  await expect(
    page.locator('[data-id="phone-session-menu-popup"]'),
  ).toHaveCount(0);
  await page.locator('[data-id="phone-sessions"]').click();
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--safe-area-inset-top', '59px');
  });
  const picker = page.locator('[data-id="phone-session-picker"]');
  await expect(picker).toBeVisible();
  await expect
    .poll(() =>
      picker
        .locator('[data-id="modal-close"]')
        .evaluate((el) => el.getBoundingClientRect().top),
    )
    .toBeGreaterThanOrEqual(59);
  const usage = picker.locator('[data-id="picker-usage"]');
  await expect(usage).toContainText('5h 36% · Week 28%');
  await expect(usage).not.toContainText('12%');
  const home = picker.getByRole('link', { name: 'Home', exact: true });
  const gear = picker.getByRole('button', { name: 'App settings' });
  for (const action of [home, gear]) {
    await expect(action).toBeVisible();
    await expect(action).toHaveText('');
    expect(await action.evaluate((el: HTMLElement) => el.offsetTop)).toBe(
      await usage.evaluate((el: HTMLElement) => el.offsetTop),
    );
  }
  await expect(
    picker.locator(`[data-id="phone-switch-${SID}"]`),
  ).toHaveAttribute('aria-current', 'page');
  await page.screenshot({
    path: info.outputPath('phone-picker.png'),
    animations: 'disabled',
  });
  await usage.click();
  await expect(picker).toContainText('12%');
  await expect(
    picker.getByRole('link', { name: 'Manage OpenAI credits and plan' }),
  ).toHaveAttribute('href', 'https://chatgpt.com/codex/settings/usage');
  await usage.click();
  await expect(picker).not.toContainText('12%');
  const last = picker.locator('[data-id="phone-switch-extra-29"]');
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expect(picker.locator('[data-id="panel-new"]')).toBeVisible();
  await expect(picker.locator('[data-id="git-library"]')).toBeVisible();
  const search = picker.locator('[data-id="panel-search"] input');
  await expect(search).toBeInViewport();
  expect(
    (await last.boundingBox())!.y + (await last.boundingBox())!.height,
  ).toBeLessThanOrEqual((await search.boundingBox())!.y);
  await search.fill('Extra 29');
  await expect(last).toBeInViewport();
  await expect(picker.locator('[data-id="phone-switch-extra-28"]')).toHaveCount(
    0,
  );
  const favorite = picker.locator('[data-id="panel-star-extra-29"]');
  await favorite.click();
  await expect(favorite).toHaveAttribute('aria-pressed', 'true');
  await search.fill('');
  const switchLink = picker.locator('[data-id="phone-switch-claude-2"]');
  await expect(switchLink).toHaveAttribute('href', '/linked-mac/claude-2');
  await switchLink.click();
  await expect(page).toHaveURL(/linked-mac\/claude-2/);
  await expect(
    page.locator('[data-id="remote-session-stopped"]'),
  ).toBeVisible();
  await expect(footer).toHaveCount(1);
  await expect(footer).toHaveText(CLAUDE_ROW.title);
  await page.locator('[data-id="phone-sessions"]').click();
  for (const id of ['picker-home', 'picker-settings']) {
    const icon = page.locator('[data-id="' + id + '"]');
    await expect(icon).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(icon).toHaveCSS('width', '44px');
  }
  await page.locator('[data-id="picker-home"]').click();
  const start = page.locator('[data-id="phone-new-session-linked-mac"]');
  await expect(start).toBeVisible();
  expect(
    await start.evaluate((el) => el.getBoundingClientRect().bottom),
  ).toBeLessThanOrEqual(await top('remote-session-' + SID));
  await start.click();
  await expect(page.locator('[data-id="new-session-popup"]')).toBeVisible();
});

test('agent settings show MCP controls, skills and configuration files', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  const byId = (id: string) => page.locator(`[data-id="${id}"]`);
  await byId('session-menu-open').click();
  await byId('menu-agent-settings').click();
  await expect(byId('settings-toggle-notes')).toHaveText('On');
  await expect(byId('menu-agent-settings')).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await byId('settings-toggle-notes').click();
  await expect(byId('settings-toggle-notes')).toHaveText('Off');
  await byId('settings-skills').click();
  await expect(byId('settings-toggle-Design')).toBeVisible();
  await byId('settings-files').click();
  await expect(byId('settings-open-config.toml')).toBeVisible();
});

test('app settings use the active session for MCP and skills', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  const byId = (id: string) => page.locator(`[data-id="${id}"]`);
  await byId('session-menu-open').click();
  await byId('menu-app-settings').click();
  await byId('settings-section-MCP').click();
  await expect(byId('settings-scope')).not.toContainText('Personal settings');
  await byId('settings-toggle-notes').click();
  await expect(byId('settings-toggle-notes')).toHaveText('Off');
  await byId('settings-section-Skills').click();
  await expect(byId('settings-toggle-Design')).toBeVisible();
  await expect(page.locator('.uc-agent-scope .gt-track')).toBeVisible();
  const before = await byId('settings-toggle-Design').boundingBox();
  await byId('settings-scope').click();
  await expect(byId('settings-scope-menu')).toBeVisible();
  expect(await byId('settings-toggle-Design').boundingBox()).toEqual(before);
  await byId('settings-personal').click();
  await expect(byId('settings-scope')).toContainText('Personal settings');
  await expect(byId('settings-scope-menu')).toHaveCount(0);
});

test('app settings find personal MCP and skills from Home', async ({
  page,
}, info) => {
  await installScriptedNative(page);
  await page.goto('/');
  const byId = (id: string) => page.locator(`[data-id="${id}"]`);
  await byId('home-settings').click();
  const search = byId('settings-search').locator('input');
  await search.fill('MCP');
  await byId('settings-result-mcp').click();
  await expect(byId('settings-scope')).toContainText('Personal settings');
  await byId('settings-toggle-notes').click();
  await expect(byId('settings-toggle-notes')).toHaveText('Off');
  await page.screenshot({
    path: info.outputPath('mcp.png'),
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await search.fill('skills');
  await byId('settings-result-skills').click();
  await expect(byId('settings-toggle-Design')).toBeVisible();
  await byId('settings-agent-claude').click();
  await expect(byId('settings-open-review')).toBeVisible();
  await page.screenshot({
    path: info.outputPath('skills.png'),
    animations: 'disabled',
  });
});

test('generated images display inline as separate downloadable files', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  await expect(page.locator('[data-id="composer-input"]')).toBeVisible();
  await page.evaluate(() => {
    const emit = (window as unknown as { __emit: (e: unknown) => void }).__emit;
    emit({
      type: 'items',
      items: ['a', 'b'].map((id) => ({
        kind: 'assistant',
        turn: 1,
        text: 'Generated image',
        id,
        generatedImage: `/home/.codex/generated_images/thread/${id}.png`,
      })),
    });
  });
  const images = page.locator('[data-id=generated-image]');
  await expect(images).toHaveCount(2);
  await expect(images.first()).toHaveAttribute('download', 'a.png');
  await images.first().click();
  await expect(page.locator('[data-id="media-download"]')).toHaveAttribute(
    'download',
    'a.png',
  );
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-id="media-popup"]')).toHaveCount(0);
  await expect
    .poll(() =>
      images
        .locator('img')
        .evaluateAll((els) =>
          els.map((e) => (e as HTMLImageElement).naturalWidth),
        ),
    )
    .toEqual([1, 1]);
});

test('compact context uses the session command and preserves the draft', async ({
  page,
}, info) => {
  await installScriptedNative(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  const input = page.locator('[data-id="composer-input"]');
  await input.fill('Continue with the tests');
  const compact = page.getByRole('button', { name: 'Compact context' });
  const sends = async () =>
    (await callsOf(page))
      .filter(
        (c) =>
          c.channel === 'task.call' &&
          c.payload.id === TASK &&
          c.payload.method === 'send',
      )
      .map((c) => c.payload.payload);
  await expect(compact).toHaveText('');
  await compact.hover();
  await expect(page.getByRole('tooltip')).toContainText('12% used');
  await page.screenshot({ path: info.outputPath('compact-phone.png') });
  await compact.click();
  await page.locator('[data-id="compact-context-cancel"]').click();
  expect(await sends()).toEqual([]);
  await compact.click();
  await page.locator('[data-id="compact-context-yes"]').click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Context compaction queued' }),
  ).toBeVisible();
  expect(await sends()).toEqual([{ text: '/compact' }]);
  await expect(input).toHaveValue('Continue with the tests');
  await page.evaluate(() => {
    const emit = (window as unknown as { __emit: (e: unknown) => void }).__emit;
    emit({ type: 'queued', queued: ['/compact'] });
  });
  await expect(compact).toBeDisabled();
  await expect(compact.locator('.activity-spinner')).toBeVisible();
});

test('idle compaction starts immediately without sending the draft', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.addInitScript(() =>
    sessionStorage.setItem(
      'agentUpdate',
      JSON.stringify({ state: 'idle', pending: [] }),
    ),
  );
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  await page.locator('[data-id="compact-context"]').click();
  await page.locator('[data-id="compact-context-yes"]').click();
  await expect(page.locator('[data-id="queue-receipt"]')).toHaveText(
    'Context compaction requested',
  );
});

async function openVoiceSession(page: Page) {
  await installScriptedNative(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: () => {
        const ctx = new AudioContext();
        const output = ctx.createMediaStreamDestination();
        const source = ctx.createOscillator();
        source.connect(output);
        source.start();
        Object.assign(window, { mic: output.stream });
        return Promise.resolve(output.stream);
      },
    });
  });
  await page.setViewportSize({ width: 320, height: 690 });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
}

async function dictate(page: Page) {
  const mic = page.locator('[data-id="composer-dictate"]');
  await mic.hover();
  await page.mouse.down();
  await expect(
    page.locator('[data-id="voice-waveform"] rect:not([height="2"])').first(),
  ).toBeVisible();
  await page.mouse.up();
  await expect(page.locator('[data-id="dictation-countdown"]')).toContainText(
    'Sending in 3s',
  );
}

const voiceSends = async (page: Page) =>
  (await callsOf(page))
    .filter((c) => c.payload?.method === 'send')
    .map((c) => c.payload.payload);

test('push to talk sends the combined draft once after three seconds', async ({
  page,
}) => {
  await openVoiceSession(page);
  const input = page.locator('[data-id="composer-input"]');
  await input.fill('Please');
  await dictate(page);
  const countdown = page.locator('[data-id="dictation-countdown"]');
  await expect(countdown).toContainText('Sending in 2s');
  await expect(countdown).toContainText('Sending in 1s');
  expect(await voiceSends(page)).toEqual([]);
  await expect(input).toHaveValue('');
  await expect(countdown).toHaveCount(0);
  await expect
    .poll(() => voiceSends(page))
    .toEqual([{ text: 'Please review the changes' }]);
});

test('editing, Escape and sending early cancel the voice timer', async ({
  page,
}) => {
  await openVoiceSession(page);
  const input = page.locator('[data-id="composer-input"]');
  const countdown = page.locator('[data-id="dictation-countdown"]');
  await dictate(page);
  await input.fill('Edited');
  await expect(countdown).toHaveCount(0);
  await dictate(page);
  await page.keyboard.press('Escape');
  await expect(countdown).toHaveCount(0);
  await expect(input).toHaveValue('Edited review the changes');
  await input.fill('');
  await dictate(page);
  await page.locator('[data-id="composer-send"]').click();
  await expect(countdown).toHaveCount(0);
  await input.fill('Next draft');
  await page.waitForTimeout(3200);
  expect(await voiceSends(page)).toEqual([{ text: 'review the changes' }]);
  await expect(input).toHaveValue('Next draft');
});

test('push to talk appends only on release and Escape discards without sending', async ({
  page,
}) => {
  await openVoiceSession(page);
  const input = page.locator('[data-id="composer-input"]');
  await input.fill('Please');
  const mic = page.locator('[data-id="composer-dictate"]');
  await expect(page.locator('[data-id="composer-send"]')).toBeInViewport({
    ratio: 1,
  });
  await mic.hover();
  await page.mouse.down();
  await expect(
    page.getByText('Listening… Release to transcribe'),
  ).toBeVisible();
  await expect(page.locator('[data-id="composer-send"]')).toBeDisabled();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as {
            __nativeCalls: { payload?: { type?: string } }[];
          }
        ).__nativeCalls.some((c) => c.payload?.type === 'stt:audio'),
      ),
    )
    .toBe(true);
  await expect(
    page.locator('[data-id="voice-waveform"] rect:not([height="2"])').first(),
  ).toBeVisible();
  await expect(input).toHaveValue('Please');
  await page.mouse.up();
  await expect(page.locator('[data-id="voice-waveform"]')).toHaveCount(0);
  await expect(input).toHaveValue('Please review the changes');
  const cancel = page.locator('[data-id="dictation-cancel"]');
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await cancel.click();
  await expect(cancel).toHaveCount(0);
  await expect(input).toHaveValue('Please review the changes');
  const track = () =>
    page.evaluate(
      () =>
        (window as unknown as { mic: MediaStream }).mic.getTracks()[0]
          .readyState,
    );
  expect(await track()).toBe('ended');
  await mic.focus();
  await page.keyboard.down('Space');
  await expect.poll(track).toBe('live');
  await page.keyboard.press('Escape');
  await page.keyboard.up('Space');
  await expect.poll(track).toBe('ended');
  await page.evaluate(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      value: () =>
        Promise.reject(
          new DOMException('Microphone denied', 'NotAllowedError'),
        ),
    });
  });
  await mic.focus();
  await page.keyboard.down('Space');
  await expect(page.locator('[data-id="composer-error"]')).toContainText(
    'Microphone denied',
  );
  await page.keyboard.up('Space');
  await expect(page.locator('[data-id="composer-send"]')).toBeEnabled();
  await expect(input).toHaveValue('Please review the changes');
  expect(
    (await callsOf(page)).filter((c) => c.payload?.method === 'send'),
  ).toHaveLength(0);
});

test('empty Codex thread stays selected before the first message', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installScriptedNative(page, 'harness:codex:page-1', true);
  await page.goto(`/s/page-1?cwd=${encodeURIComponent(CWD)}&h=codex&new=1`);
  await expect(page).toHaveURL(new RegExp('/s/' + SID + '.*new=1'));
  const row = page.locator(`[data-id="panel-row-${SID}"][aria-current="page"]`);
  await expect(row).toContainText('New session');
  await page.reload();
  await expect(row).toContainText('New session');
});
test('Stop offers recovery when a turn stays active', async ({ page }) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  await page.locator('[data-id="composer-stop"]').click();
  await expect(page.locator('[data-id="composer-stopping"]')).toContainText(
    'Stopping',
  );
  await expect(page.locator('[data-id="composer-stop-session"]')).toBeVisible({
    timeout: 8500,
  });
  expect(
    (await callsOf(page)).filter((c) => c.payload?.method === 'interrupt'),
  ).toHaveLength(1);
  expect((await callsOf(page)).some((c) => c.channel === 'task.stop')).toBe(
    false,
  );
  await page.locator('[data-id="composer-stop-session"]').click();
  await page.locator('[data-id="stop-unresponsive-yes"]').click();
  await expect
    .poll(
      async () =>
        (await callsOf(page)).filter(
          (c) => c.channel === 'task.stop' && c.payload.id === TASK,
        ).length,
    )
    .toBe(1);
});
test('Delete Session confirms, stops the task and opens the next sidebar row in place', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  await page.locator('[data-id="session-menu-open"]').click();
  const del = page.locator('[data-id="menu-delete-session"]');
  await del.click();
  await page.locator('[data-id="delete-confirm-cancel"]').click();
  expect(
    (await callsOf(page)).some(
      (c) => c.channel === 'task.stop' || c.payload?.method === 'deleteSession',
    ),
  ).toBe(false);
  await del.click();
  await page.locator('[data-id="delete-confirm-yes"]').click();
  await expect(page).toHaveURL(/\/s\/claude-2\?cwd=%2Fw%2Foverhaul&tab=chat$/);
  await expect(page.locator('[data-id="panel-row-claude-2"]')).toHaveAttribute(
    'aria-current',
    'page',
  );
  const calls = await callsOf(page);
  const stop = calls.findIndex(
    (c) => c.channel === 'task.stop' && c.payload.id === TASK,
  );
  expect(stop).toBeGreaterThanOrEqual(0);
  const deletion = calls.findIndex(
    (c) => c.payload?.method === 'deleteSession',
  );
  expect(deletion).toBeGreaterThan(stop);
  expect(calls[deletion]?.payload.payload).toMatchObject({
    sessionId: SID,
    harness: 'codex',
  });
});

test('Delete Session returns home when no other session remains', async ({
  page,
}) => {
  await installScriptedNative(page, TASK, true);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex&new=1`);
  await page.locator('[data-id="session-menu-open"]').click();
  await page.locator('[data-id="menu-delete-session"]').click();
  await page.locator('[data-id="delete-confirm-yes"]').click();
  await expect(page).toHaveURL(/\/$/);
});

test('reload restores chat and sidebar while an unrelated Codex task is stuck starting', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex&tab=chat`);
  const chat = page.locator('[data-id="approval-card-ap1"]');
  await expect(chat).toBeVisible();
  await page.evaluate(() => {
    const tasks = JSON.parse(
      sessionStorage.getItem('tasks') ?? '[]',
    ) as unknown[];
    tasks.push({
      id: 'harness:codex:stuck',
      kind: 'harness-proxy',
      origin: location.origin,
      status: 'starting',
      startedAt: Date.now(),
      params: { resume: false },
    });
    sessionStorage.setItem('tasks', JSON.stringify(tasks));
  });
  await page.reload();
  await expect(page.locator(`[data-id="panel-row-${SID}"]`)).toBeVisible({
    timeout: 5000,
  });
  await expect(chat).toBeVisible({ timeout: 5000 });
  expect(
    (await callsOf(page)).some(
      (c) => c.channel === 'task.start' && c.payload.id === TASK,
    ),
  ).toBe(false);
});

test('background session polls never call or replace a different build', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex&tab=chat`);
  const card = page.locator('[data-id="approval-card-ap1"]');
  await expect(card).toBeVisible();
  const count = (await callsOf(page)).length;
  await page.evaluate(() => {
    const tasks = JSON.parse(
      sessionStorage.getItem('tasks') ?? '[]',
    ) as unknown[];
    for (const buildId of ['1700000000000', '9999999999999']) {
      const sessionId = 'other-' + buildId;
      tasks.push({
        id: 'harness:codex:' + sessionId,
        kind: 'harness-proxy',
        origin: location.origin,
        buildId,
        upgrade: 'graceful',
        status: 'running',
        startedAt: Date.now(),
        params: {
          origin: location.origin,
          harness: 'codex',
          sessionId,
          resume: true,
          cwd: '/repo',
          cliPath: '/bin/codex',
        },
      });
    }
    sessionStorage.setItem('tasks', JSON.stringify(tasks));
    window.dispatchEvent(new Event('version-mismatch'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect
    .poll(
      async () =>
        (await callsOf(page))
          .slice(count)
          .some((c) => c.payload?.method === 'list'),
      { timeout: 8000 },
    )
    .toBe(true);
  const observed = (await callsOf(page)).slice(count);
  expect(
    observed.filter((c) => c.payload?.id?.startsWith('harness:codex:other-')),
  ).toEqual([]);
  await expect(card).toBeVisible();
  await expect(page.locator('[data-id="new-version-banner"]')).toHaveCount(0);
});

test('existing Codex chat opens while the index list is stalled', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.addInitScript(() => {
    Object.assign(window, { __stallList: true });
  });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  await expect(page.locator('[data-id="composer-input"]')).toBeVisible();
  expect((await callsOf(page)).some((c) => c.payload?.method === 'list')).toBe(
    true,
  );
});

test('edit an active goal without losing the composer draft', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  const input = page.locator('[data-id="composer-input"]');
  await expect(input).toBeVisible();
  await input.fill('Keep this draft');
  await page.evaluate(() => {
    const emit = (window as unknown as { __emit: (e: unknown) => void }).__emit;
    emit({ type: 'goal', objective: 'Original' });
    emit({
      type: 'warning',
      text: 'Goal · active · Original · 123 / 456 tokens',
    });
  });
  const panel = page.locator('[data-id="goal-panel"]');
  await expect(panel).toContainText('123 / 456 tokens');
  await expect(page.getByText(/Original/)).toHaveCount(1);
  await page.getByRole('button', { name: 'Collapse goal' }).click();
  await expect(panel).not.toContainText('Original');
  await page.getByRole('button', { name: 'Expand goal' }).click();
  await expect(panel).toContainText('Original');
  await page.locator('[data-id="goal-edit"]').click();
  const field = page.getByRole('textbox', { name: 'Goal objective' });
  await expect(field).toHaveValue('Original');
  const save = page.locator('[data-id="goal-save"]');
  await expect(save).toBeDisabled();
  await field.fill('clear');
  await expect(save).toBeDisabled();
  await field.fill('New objective\nKeep tests green');
  await save.click();
  await expect(field).toHaveCount(0);
  await expect(input).toHaveValue('Keep this draft');
  expect(
    (await callsOf(page)).find((c) => c.payload?.method === 'send')?.payload
      .payload,
  ).toMatchObject({ text: '/goal New objective\nKeep tests green' });
});

test('phone waits for a complete large approval and sends its review receipt', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>)['__AUTH_TOKEN__'] =
      'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
  });
  await scriptedSocket(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const computerId = 'linked-mac';
  const approval = {
    id: 'big',
    toolName: 'Bash',
    askedAt: 42,
    canAlwaysAllow: true,
    input: { command: 'echo ' + 'abc '.repeat(6200) + 'FINAL_ARGUMENT' },
  };
  const { approvalTransfer } =
    await import('../../client/harness/proxy/approvalTransfer');
  const reviews = approvalTransfer(() => approval);
  const { trimPending } = await import('../../shared/harness/remote');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let count = 0,
    answered = false;
  await page.route('**/api/remoteComputers', (route) =>
    route.fulfill({
      json: {
        result: {
          computers: [
            { computerId, name: 'Mac', lastSeen: Date.now(), status: 'online' },
          ],
        },
      },
    }),
  );
  await page.route('**/api/remoteCall', async (route) => {
    const { input } = route.request().postDataJSON();
    let result: unknown = { ok: true };
    if (input.method === 'attach')
      result = {
        snap: { ...SNAPSHOT, pending: trimPending([approval]).pending },
        seq: 0,
        run: 'run-1',
        direct: true,
        supportsTargetRun: true,
        trimmed: true,
      };
    if (input.method === 'list')
      result = {
        computer: { id: computerId, name: 'Mac' },
        sessions: [
          { ...CODEX_ROW, status: 'needs_you', repo: 'payments', pending: 1 },
        ],
      };
    if (input.method === 'approvalChunk') {
      count++;
      if (count === 2) await gate;
      result = reviews.chunk(input.payload);
    }
    if (input.method === 'answer') {
      reviews.verify(input.payload.approvalId, input.payload.reviewToken);
      answered = true;
    }
    await page.evaluate(
      (frame) => {
        window.dispatchEvent(
          new CustomEvent('push-notification-received', { detail: frame }),
        );
      },
      {
        r: 'ugly-code/1',
        kind: 'reply',
        computerId,
        viewerId: input.viewerId,
        callId: input.callId,
        ok: true,
        result,
      },
    );
    await route.fulfill({ json: { result: { delivered: 1 } } });
  });
  await page.goto('/' + computerId + '/' + SID);
  await expect.poll(() => count, { timeout: 30000 }).toBe(2);
  await expect(page.locator('[data-id="approval-allow"]')).toHaveCount(0);
  release();
  await expect(page.locator('[data-id="approval-target"]')).toContainText(
    'FINAL_ARGUMENT',
  );
  await page.locator('[data-id="approval-allow"]').click();
  await expect.poll(() => answered).toBe(true);
});

test('quiet turns show elapsed time, keep diagnostic details and resume on output', async ({
  page,
}) => {
  const start = Date.now();
  await page.clock.setFixedTime(start);
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  await expect(page.locator('[data-id="composer-input"]')).toBeVisible();
  const emit = (e: unknown) =>
    page.evaluate(
      (event) =>
        (window as unknown as { __emit: (e: unknown) => void }).__emit(event),
      e,
    );
  await emit({ type: 'pending', pending: [] });
  await emit({ type: 'state', state: 'running' });
  const indicator = page.locator('[data-id="working-indicator"]');
  await expect(indicator).toBeVisible();
  await page.clock.setFixedTime(start + 130000);
  await emit({ type: 'queued', queued: ['next'] });
  await emit({
    type: 'warning',
    text: "Codex couldn't save diagnostic logs to its local database. Run codex doctor.",
  });
  await expect(indicator).toContainText('2m 10s');
  const details = page.locator('[data-id="session-warning"] details');
  await details.locator('summary').click();
  await expect(details).toContainText('codex doctor');
  await emit({
    type: 'items',
    items: [
      {
        kind: 'tool',
        id: 'running-cmd',
        turn: 1,
        name: 'Bash',
        status: 'running',
        input: { command: 'sleep 1' },
        paths: [],
      },
    ],
  });
  await expect(indicator).toHaveText('Bash');
  await emit({ type: 'streaming', text: 'New output' });
  await expect(indicator).toHaveText('Writing…');
  await emit({ type: 'state', state: 'idle' });
  await expect(indicator).toHaveCount(0);
});

test('a saved Guardian review URL opens its parent without starting a second writer', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/review-helper?cwd=${encodeURIComponent(CWD)}&h=codex`);
  await expect(page.locator('[data-id="composer-input"]')).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/s/' + SID);
  const starts = (await callsOf(page))
    .filter((c) => c.channel === 'task.start')
    .map((c) => c.payload.id);
  expect(starts).toContain(TASK);
  expect(starts).not.toContain('harness:codex:review-helper');
});

test('phone home refreshes the computer list on socket recovery', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>)['__AUTH_TOKEN__'] =
      'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
  });
  await scriptedSocket(page);
  let requests = 0;
  await page.route('**/api/remoteComputers', async (route) => {
    requests++;
    await route.fulfill({ json: { result: { computers: [] } } });
  });
  await page.goto('/remote');
  await expect(page.locator('[data-id="remote-home-empty"]')).toBeVisible();
  const prior = requests;
  await page.evaluate(() =>
    window.dispatchEvent(
      new CustomEvent('ws-connection-state', {
        detail: { state: 'connected', wasReconnect: true },
      }),
    ),
  );
  await expect.poll(() => requests, { timeout: 3000 }).toBeGreaterThan(prior);
});

test('phone reconnects after startup disconnect without showing login', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>)['__AUTH_TOKEN__'] =
      'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
  });
  let resume!: () => void;
  await scriptedSocket(
    page,
    new Promise<void>((resolve) => {
      resume = resolve;
    }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  const computerId = 'linked-mac';
  await page.route('**/api/remoteComputers', (route) =>
    route.fulfill({
      json: {
        result: {
          computers: [
            { computerId, name: 'Mac', lastSeen: Date.now(), status: 'online' },
          ],
        },
      },
    }),
  );
  await page.route('**/api/remoteCall', async (route) => {
    const { input } = route.request().postDataJSON();
    let result: unknown = { ok: true };
    if (input.method === 'list')
      result = {
        computer: { id: computerId, name: 'Mac', history: true },
        sessions: [
          {
            ...CLAUDE_ROW,
            status: 'not_running',
            repo: 'payments',
            pending: 0,
          },
        ],
      };
    await page.evaluate(
      (frame) => {
        window.dispatchEvent(
          new CustomEvent('push-notification-received', { detail: frame }),
        );
      },
      {
        r: 'ugly-code/1',
        kind: 'reply',
        computerId,
        viewerId: input.viewerId,
        callId: input.callId,
        ok: true,
        result,
      },
    );
    await route.fulfill({ json: { result: { delivered: 1 } } });
  });
  await page.goto('/linked-mac/claude-2');
  await expect(page.locator('[data-id="code-reconnecting"]')).toBeVisible();
  await expect(page.getByText('Continue with ugly.bot')).toHaveCount(0);
  resume();
  await expect(
    page.locator('[data-id="remote-session-stopped"]'),
  ).toBeVisible();
  await expect(page).toHaveURL(/linked-mac\/claude-2/);
});

test('phone can wait or confirm stopping the previous session before sending once', async ({
  page,
}) => {
  await page.addInitScript(() => {
    (window as unknown as Record<string, unknown>)['__AUTH_TOKEN__'] =
      'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
  });
  await scriptedSocket(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const computerId = 'linked-mac';
  const token = '4493927a-178d-4b43-939f-2ee9ca677dda';
  let forced = 0,
    sends = 0;
  const snap = { ...SNAPSHOT, state: 'idle', pending: [] };
  await page.route('**/api/remoteComputers', (route) =>
    route.fulfill({
      json: {
        result: {
          computers: [
            { computerId, name: 'Mac', lastSeen: Date.now(), status: 'online' },
          ],
        },
      },
    }),
  );
  await page.route('**/api/remoteCall', async (route) => {
    const { input } = route.request().postDataJSON();
    let result: unknown = { ok: true };
    if (input.method === 'list')
      result = {
        computer: { id: computerId, name: 'Mac', history: true },
        sessions: [
          { ...CODEX_ROW, status: 'not_running', repo: 'payments', pending: 0 },
        ],
      };
    if (input.method === 'sessionHistory') result = { snap, before: 0 };
    if (input.method === 'start') {
      if (
        input.payload.upgrade?.force &&
        input.direct &&
        input.targetRun === 'run-1' &&
        input.payload.upgrade.token === token
      )
        forced++;
      if (!forced)
        result = {
          ok: false,
          run: 'run-1',
          token,
          canForce: true,
          unsupported: false,
          stopping: false,
        };
    }
    if (input.method === 'attach')
      result = {
        snap,
        seq: 0,
        run: 'run-1',
        direct: true,
        supportsTargetRun: true,
        trimmed: false,
      };
    if (input.method === 'send') sends++;
    await page.evaluate(
      (frame) => {
        window.dispatchEvent(
          new CustomEvent('push-notification-received', { detail: frame }),
        );
      },
      {
        r: 'ugly-code/1',
        kind: 'reply',
        computerId,
        viewerId: input.viewerId,
        callId: input.callId,
        ok: true,
        result,
      },
    );
    await route.fulfill({ json: { result: { delivered: 1 } } });
  });
  await page.goto('/' + computerId + '/' + SID);
  const input = page.locator('[data-id="composer-input"]');
  await expect(input).toBeVisible({ timeout: 30000 });
  await input.fill('continue');
  await page.locator('[data-id="composer-send"]').click();
  await page
    .locator('[data-id="phone-upgrade"] [data-id="modal-close"]')
    .click();
  await expect(input).toHaveValue('continue');
  expect(sends).toBe(0);
  await page.locator('[data-id="composer-send"]').click();
  const force = page.locator('[data-id="upgrade-force"]');
  await force.click();
  await page.locator('[data-id="upgrade-cancel"]').click();
  expect(forced).toBe(0);
  expect(sends).toBe(0);
  await force.click();
  await page.locator('[data-id="upgrade-confirm"]').click();
  await expect.poll(() => sends).toBe(1);
  expect(forced).toBe(1);
  await expect(page.locator('[data-id="phone-upgrade"]')).toHaveCount(0);
});
