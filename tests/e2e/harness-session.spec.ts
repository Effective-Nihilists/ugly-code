import { expectSessionLayout } from './helpers/sessionLayout';
import { scriptedSocket } from './helpers/scriptedSocket';
import { expect, test, type Page } from '@playwright/test';
import { expectClean, setDevice } from 'ugly-app/playwright';

// Session page against a scripted UglyNative. The proxy task replays a recorded
// stream: attach() returns the init snapshot (meta, user + assistant text, a tool
// item, one pending approval); a late `items` event arrives after attach. The
// task's state lives in sessionStorage so a reload re-attaches to the same
// "running task", like Studio's real per-session task.
const SID = 'sess-1';
const CWD = '/w/overhaul';
const TASK = `harness:claude:${SID}`;

const SNAPSHOT = {
  sessionId: SID,
  cwd: CWD,
  harness: 'claude',
  state: 'needs_you',
  items: [
    {
      kind: 'user',
      id: 'u1',
      turn: 1,
      text: 'Dedupe Meta leads by phone number.',
    },
    {
      kind: 'assistant',
      id: 'a1',
      turn: 1,
      text: 'I added a check in dedupe.ts and call it from metaWebhook.ts.',
    },
    {
      kind: 'tool',
      id: 't1',
      turn: 1,
      name: 'Edit',
      input: { file_path: 'server/leads/dedupe.ts' },
      status: 'done',
      paths: ['server/leads/dedupe.ts'],
    },
    {
      kind: 'assistant',
      id: 'a3',
      turn: 1,
      text: 'Never touch /etc/passwd, ../x.ts or ~/.ssh/id_rsa.',
    },
    {
      kind: 'turnEnd',
      id: 'e1',
      turn: 1,
      summary: 'new leads are matched by phone before saving.',
      paths: ['server/leads/dedupe.ts', 'server/leads/metaWebhook.ts'],
    },
  ],
  pending: [
    {
      id: 'ap1',
      toolName: 'Bash',
      input: {
        command: 'pnpm run test:e2e -- tests/leads.spec.ts',
        decisionReason: 'Claude cannot rule out a destructive shell command.',
      },
      askedAt: Date.now() - 4 * 60_000,
      canAlwaysAllow: true,
    },
  ],
  streamingText: '',
  usage: { weekPct: 78, contextPct: 42 },
  slashCommands: ['compact', 'clear', 'review'],
  model: 'opus',
  turn: 1,
  queued: [],
};

// A session started outside ugly-code (e.g. `claude` in a terminal): on disk, no proxy of ours.
const OUTSIDE_ROW = {
  sessionId: 'term-3',
  harness: 'claude',
  title: 'Studio sync',
  cwd: '/w/ugly-studio',
  lastActive: Date.now(),
  diskBytes: 1000,
  status: 'not_running',
};

const DIFF = [
  'diff --git a/server/leads/dedupe.ts b/server/leads/dedupe.ts',
  'index 111..222 100644',
  '--- a/server/leads/dedupe.ts',
  '+++ b/server/leads/dedupe.ts',
  '@@ -10,3 +10,4 @@ export function dedupe() {',
  '   const seen = new Set();',
  '-  return leads;',
  '+  const byPhone = leads.filter((l) => !seen.has(l.phone));',
  '+  return byPhone;',
  ' }',
  'diff --git a/logo.png b/logo.png',
  'index 1..2 100644',
  'Binary files a/logo.png and b/logo.png differ',
  '',
].join('\n');

const CODE = [
  'export function dedupe(leads) {',
  '  const seen = new Set();',
  '  return leads.filter((l) => !seen.has(l.phone));',
  '}',
  '',
].join('\n');

async function installScriptedNative(
  page: Page,
  usage: Record<string, number> = SNAPSHOT.usage,
): Promise<void> {
  await scriptedSocket(page);
  await page.addInitScript(
    ([snapshot, taskId, sid, outsideRow, diffText, codeText]) => {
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
      const answered = (): boolean =>
        sessionStorage.getItem('answered') === '1';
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
            payload?: {
              approvalId?: string;
              sessionId?: string;
              cwd?: string;
              before?: string;
              exact?: boolean;
            };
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
            const path = (payload as unknown as { path: string }).path;
            // metaWebhook.ts stands in for a binary file; everything else is a small source file.
            if (path.endsWith('crlf.ts'))
              return Promise.resolve({ data: 'a\r\nb\r\n' });
            if (path.endsWith('metaWebhook.ts'))
              return Promise.resolve({ data: 'ab\u0000cd' });
            return Promise.resolve({ data: codeText });
          }
          if (channel === 'fs.realpath') {
            // A folder called linkout is a symlink that leads outside the project.
            const path = (payload as unknown as { path: string }).path;
            return Promise.resolve({
              path: path.includes('/linkout') ? '/elsewhere/secret' : path,
            });
          }
          if (channel === 'fs.readdir') {
            return Promise.resolve({
              entries: [
                { name: 'server', isDirectory: true },
                { name: 'linkout', isDirectory: true },
                { name: 'crlf.ts', isDirectory: false },
                { name: 'README.md', isDirectory: false },
              ],
            });
          }
          // Studio's view of Claude Code, in the shape claudeCliDetect.ts checks.
          if (channel === 'cli.status')
            return Promise.resolve({
              home: '/Users/u',
              platform: 'darwin',
              path: '/Users/u/.local/bin/claude',
              version: '2.1.0',
              managed: false,
            });
          if (channel === 'fs.exists') return Promise.resolve({ exists: true });
          if (channel === 'fs.stat')
            return Promise.resolve({
              size: 1,
              isDirectory: false,
              isFile: true,
              mtimeMs: Number(sessionStorage.getItem('mtime') ?? '1'),
            });
          if (channel === 'task.enum')
            return Promise.resolve({
              tasks: started(),
              lifecycle: sessionStorage.getItem('upgrade') !== null,
            });
          if (channel === 'task.stop') {
            sessionStorage.setItem(
              'tasks',
              JSON.stringify(started().filter((t) => t.id !== payload.id)),
            );
            return Promise.resolve({ stopped: true });
          }
          if (channel === 'terminal.open')
            return Promise.resolve({ id: 'term-1' });
          if (channel === 'task.start') {
            const p = payload as unknown as {
              id: string;
              entry: string;
              kind: string;
            };
            if (
              p.id === taskId &&
              sessionStorage.getItem('upgrade') === 'wait' &&
              (payload as { forceUpgradeInstanceId?: string })
                .forceUpgradeInstanceId !== 'retiring'
            ) {
              sessionStorage.setItem(
                'tasks',
                JSON.stringify([
                  ...started().filter((t) => t.id !== p.id),
                  {
                    ...p,
                    status: 'running',
                    instanceId: 'retiring',
                    draining: true,
                    canForceUpgrade: true,
                  },
                ]),
              );
              return Promise.reject(
                new Error('Task upgrade deferred until shutdown completes'),
              );
            }
            if (p.id === taskId && sessionStorage.getItem('upgrade') === 'wait')
              sessionStorage.setItem('upgrade', 'done');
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
            if (payload.method === 'historyPage') {
              const { before, exact } = payload.payload ?? {};
              if (exact && before === 'trimmed')
                return Promise.resolve({
                  items: [
                    {
                      id: before,
                      kind: 'assistant',
                      turn: 3,
                      text: 'Latest searchword',
                    },
                  ],
                  more: false,
                });
              if (before === 'recent-0')
                return Promise.resolve({
                  items: Array.from({ length: 70 }, (_, i) => ({
                    id: 'older-' + i,
                    kind: 'assistant',
                    turn: 1,
                    text: 'Previous ' + i,
                  })),
                  more: false,
                });
              if (before === 'trimmed')
                return Promise.resolve({
                  items: [
                    {
                      id: 'middle',
                      kind: 'user',
                      turn: 2,
                      text: 'Other conversation',
                    },
                  ],
                  more: true,
                });
              if (before === 'middle')
                return Promise.resolve({
                  items: [
                    {
                      id: 'oldest',
                      kind: 'assistant',
                      turn: 1,
                      text: 'First SEARCHWORD',
                    },
                  ],
                  more: false,
                });
              throw new Error('Unexpected history cursor');
            }
            if (payload.method === 'outputChunk') {
              const data =
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+cXP8AAAAASUVORK5CYII=';
              return Promise.resolve({ data, size: atob(data).length });
            }
            if (payload.method === 'status')
              return Promise.resolve({
                state: answered() ? 'running' : 'needs_you',
                pending: answered() ? 0 : 1,
              });
            if (payload.method === 'attach') {
              // A late event lands right after the snapshot, like a live stream.
              setTimeout(() => {
                emit({
                  type: 'items',
                  items: [
                    {
                      kind: 'assistant',
                      id: 'a2',
                      turn: 2,
                      text: 'Streamed after attach.',
                    },
                  ],
                });
              }, 300);
              const choice = sessionStorage.getItem('choice');
              const snap = {
                ...(snapshot as object),
                ...(sessionStorage.getItem('emptySession')
                  ? { items: [], usage: {}, pending: [], state: 'idle' }
                  : {}),
                ...(answered() ? { pending: [], state: 'running' } : {}),
                ...(choice !== null ? JSON.parse(choice) : {}),
              };
              return Promise.resolve(snap);
            }
            if (payload.method === 'steerQueued')
              return Promise.resolve({ ok: true });
            if (payload.method === 'undoPreview') {
              return Promise.resolve({
                turn: 1,
                files: [
                  {
                    path: 'server/leads/dedupe.ts',
                    action: 'restore',
                    changedLater: true,
                    byTurn: true,
                  },
                  {
                    path: 'notes.md',
                    action: 'delete',
                    changedLater: false,
                    byTurn: false,
                  },
                ],
                skipped: [{ path: 'foo', reason: 'directory-in-the-way' }],
              });
            }
            if (payload.method === 'undoTurn') {
              return Promise.resolve({
                recoveryRef: 'refs/ugly-code/x/recovery-1',
                restored: ['server/leads/dedupe.ts'],
                deleted: ['notes.md'],
                skipped: [{ path: 'foo', reason: 'directory-in-the-way' }],
              });
            }
            if (payload.method === 'recoveries') return Promise.resolve([]);
            if (payload.method === 'models')
              return Promise.resolve([
                {
                  value: 'default',
                  displayName: 'Default (recommended)',
                  description: 'Opus 5.5',
                  resolvedModel: 'claude-opus-5-5',
                  effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
                },
                {
                  value: 'claude-sonnet-5-5',
                  displayName: 'Sonnet 5.5',
                  effortLevels: ['low', 'medium', 'high'],
                },
                {
                  value: 'claude-haiku-5-5',
                  displayName: 'Haiku 5.5',
                  effortLevels: [],
                },
              ]);
            if (payload.method === 'setClaudePermission') {
              emit({
                type: 'meta',
                model: '',
                slashCommands: [],
                claudePermission: payload.payload,
              });
              return Promise.resolve({ ok: true });
            }
            if (payload.method === 'setChoice') {
              // Like the proxy: keep the pick (it survives a reload) and say so.
              const c = (
                payload as unknown as { payload: Record<string, unknown> }
              ).payload;
              const model =
                typeof c['model'] === 'string' ? c['model'] : 'claude-opus-5-5';
              sessionStorage.setItem(
                'choice',
                JSON.stringify({ choice: c, model }),
              );
              emit({ type: 'meta', slashCommands: [], model, choice: c });
              return Promise.resolve({ choice: c });
            }
            if (payload.method === 'answer') {
              sessionStorage.setItem('answered', '1');
              setTimeout(() => {
                emit({ type: 'pending', pending: [] });
                emit({ type: 'state', state: 'running' });
              }, 50);
              return Promise.resolve({ ok: true });
            }
          }
          // Any other session's proxy: a resting one whose chat came from the transcript.
          if (
            channel === 'task.call' &&
            payload.id?.startsWith('harness:claude:') === true &&
            payload.id !== taskId
          ) {
            const other = outsideRow as { sessionId: string; cwd: string };
            if (payload.method === 'status')
              return Promise.resolve({ state: 'idle', pending: 0 });
            if (payload.method === 'attach') {
              return Promise.resolve({
                ...(snapshot as object),
                sessionId: other.sessionId,
                cwd: other.cwd,
                state: 'idle',
                pending: [],
                items: [
                  {
                    kind: 'user',
                    id: 'h1',
                    turn: 1,
                    text: 'History from the terminal.',
                  },
                ],
              });
            }
            if (payload.method === 'ping') return Promise.resolve({ ok: true });
          }
          if (channel === 'task.call' && payload.id === 'harness-index') {
            if (
              payload.method === 'gitWorkspace' &&
              (payload.payload as { op?: string })?.op === 'resolveBlob'
            ) {
              if (sessionStorage.getItem('holdCheckout'))
                return new Promise((resolve) => {
                  window.addEventListener(
                    'checkoutReady',
                    () => resolve({ path: '/w/overhaul/docs/plan.md' }),
                    { once: true },
                  );
                });
              return Promise.resolve({ path: '/w/overhaul/docs/plan.md' });
            }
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

            if (payload.method === 'list') return Promise.resolve([outsideRow]);
            if (payload.method === 'codeReview')
              return Promise.resolve({
                kind: 'projects',
                projects:
                  payload.payload?.sessionId === 'term-3'
                    ? [
                        {
                          root: '/w/ugly-studio',
                          active: '/w/ugly-studio',
                          trees: [{ root: '/w/ugly-studio', label: 'main' }],
                          commits: [],
                        },
                      ]
                    : [],
              });
            if (payload.method === 'turns') return Promise.resolve([1]);
            if (payload.method === 'aiScan')
              return Promise.resolve({
                comments: [],
                truncated: false,
                timedOut: false,
                scannedAt: 0,
                errors: [],
              });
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
            if (payload.method === 'commits')
              return Promise.resolve([
                {
                  sha: 'abc1234def',
                  subject: 'Earlier work',
                  author: 'Ada',
                  date: '2026-12-01T10:00:00+00:00',
                },
              ]);
            if (payload.method === 'diff')
              return Promise.resolve({ diff: diffText });
            if (payload.method === 'repos')
              return Promise.resolve({
                kind: 'single',
                root: payload.payload?.cwd ?? '/w/overhaul',
              });
            if (payload.method === 'listFavorites')
              return Promise.resolve({
                ids: JSON.parse(
                  sessionStorage.getItem('favs') ?? '[]',
                ) as string[],
              });
            if (payload.method === 'listSeen' || payload.method === 'markSeen')
              return Promise.resolve({ since: Date.now(), seen: {} });
            if (payload.method === 'setFavorite') {
              const p = (
                payload as unknown as {
                  payload: { sessionId: string; favorite: boolean };
                }
              ).payload;
              const ids = p.favorite ? [p.sessionId] : [];
              sessionStorage.setItem('favs', JSON.stringify(ids));
              return Promise.resolve({ ids });
            }
          }
          if (channel === 'task.call' && payload.id === 'harness-index')
            return Promise.resolve([]);
          void sid;
          return Promise.resolve(undefined);
        },
      };
    },
    [{ ...SNAPSHOT, usage }, TASK, SID, OUTSIDE_ROW, DIFF, CODE] as const,
  );
}

function callsOf(page: Page): Promise<
  {
    channel: string;
    payload: {
      id?: string;
      method?: string;
      payload?: { approvalId?: string; decision?: unknown };
    };
  }[]
> {
  return page.evaluate(
    () => (window as unknown as { __nativeCalls: never[] }).__nativeCalls,
  );
}

test('approval card renders, Allow answers by id, and a reload re-attaches', async ({
  page,
}) => {
  // WebKit requests the production manifest even on the Vite test server.
  await page.route('**/manifest.webmanifest', (route) =>
    route.fulfill({ json: {} }),
  );
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (
      m.type() === 'error' &&
      !/\[socket\]|fetching the script/.test(m.text())
    )
      errors.push(m.text());
  });
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);

  const card = page.locator('[data-id="approval-card-ap1"]');
  await expect(card).toBeVisible();
  await expect(card.locator('[data-id="approval-reason"]')).toContainText(
    'Claude cannot rule out a destructive shell command.',
  );
  await expect(card.locator('[data-id="approval-scope"]')).not.toContainText(
    'decisionReason',
  );
  await expect(card.locator('[data-id="approval-target"]')).toHaveText(
    'pnpm run test:e2e -- tests/leads.spec.ts',
  );
  await expect(page.locator('[data-id="user-u1"]')).toContainText(
    'Dedupe Meta leads',
  );
  // Finished steps fold into one small line that opens to every step in full.
  await expect(page.locator('[data-id="tools-t1-summary"]')).toHaveText(
    'Edited 1 file',
  );
  await expect(page.locator('[data-id="tool-t1"]')).toHaveCount(0);
  await page.locator('[data-id="tools-t1-toggle"]').click();
  await expect(page.locator('[data-id="tool-t1"]')).toContainText('dedupe.ts');
  await expect(page.locator('[data-id="turn-end-1"]')).toContainText(
    'Review 2 files',
  );
  await expect(page.locator('[data-id="assistant-a2"]')).toHaveText(
    'Streamed after attach.',
  );
  await expect(page.locator('[data-id="usage-badge"]')).toContainText(
    '78% of week',
  );

  // Desktop and phone layouts are clean (no overlaps, no safe-area violations).
  await expectSessionLayout(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await setDevice(page, 'ios');
  await expect(page.locator('[data-id="approval-card-ap1"]')).toBeVisible();
  await expectSessionLayout(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await setDevice(page, 'desktop');

  // Reload: same card, rebuilt from attach().
  await page.reload();
  await expect(page.locator('[data-id="approval-card-ap1"]')).toBeVisible();
  const attaches = (await callsOf(page)).filter(
    (c) => c.channel === 'task.call' && c.payload.method === 'attach',
  );
  expect(attaches.length).toBeGreaterThan(0);

  await page.locator('[data-id="approval-allow"]').click();
  await expect(page.locator('[data-id="approval-card-ap1"]')).toHaveCount(0);
  const answers = (await callsOf(page)).filter(
    (c) => c.channel === 'task.call' && c.payload.method === 'answer',
  );
  expect(answers).toHaveLength(1);
  expect(answers[0].payload.payload).toMatchObject({
    approvalId: 'ap1',
    decision: { behavior: 'allow' },
  });
  expect(errors).toEqual([]);
});

test('Review opens the Changes view: files, line numbers, and Ask Claude to commit prefills the composer', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await page.locator('[data-id="review-turn-1"]').click();
  await expect(page.locator('[data-id="changes-view"]')).toBeVisible();
  await expect(page.locator('[data-id="scope-turn"]')).toHaveText('Last turn');
  const diffCalls = (await callsOf(page)).filter(
    (c) => c.channel === 'task.call' && c.payload.method === 'diff',
  );
  expect(JSON.stringify(diffCalls[0].payload.payload)).toContain(
    '"kind":"lastTurn"',
  );

  const file = page.locator('[data-id="diff-file-server/leads/dedupe.ts"]');
  await expect(file).toBeVisible();
  await expect(file).toContainText('+2');
  await expect(file).toContainText('-1');
  const added = file.locator('[data-id="diff-line-add"]').first();
  await expect(added).toContainText('const byPhone');
  await expect(added.locator('span').nth(1)).toHaveText('11');
  await expect(page.locator('[data-id="binary-logo.png"]')).toBeVisible();
  await expect(page.locator('[data-id="changes-summary"]')).toContainText(
    '2 files',
  );

  await page.locator('[data-id="reviewed-server/leads/dedupe.ts"]').click();
  await expect(page.locator('[data-id="changes-summary"]')).toContainText(
    '1 of 2 reviewed',
  );

  await page.waitForTimeout(600); // tab indicator animation
  await expectSessionLayout(page);

  await page.locator('[data-id="scope-commit"]').click();
  await expect(page.locator('[data-id="commit-row-abc1234"]')).toContainText(
    'Earlier work',
  );
  await page.locator('[data-id="scope-turn"]').click();

  // Committing waits while Claude still needs an answer or is working.
  await expect(page.locator('[data-id="commit-open"]')).toBeDisabled();
  await expect(page.locator('[data-id="commit-wait"]')).toBeVisible();
  await page.evaluate(() => {
    const emit = (window as unknown as { __emit: (e: unknown) => void }).__emit;
    emit({ type: 'pending', pending: [] });
    emit({ type: 'state', state: 'idle' });
  });
  await expect(page.locator('[data-id="commit-open"]')).toBeEnabled();

  await page.locator('[data-id="ask-claude-commit"]').click();
  await expect(page.locator('[data-id="composer-input"]')).toHaveValue(
    'Commit these changes with a clear message.',
  );
});

function emitFromPage(page: Page, events: unknown[]): Promise<void> {
  return page.evaluate((evs) => {
    const emit = (window as unknown as { __emit: (e: unknown) => void }).__emit;
    for (const e of evs) emit(e);
  }, events);
}

test('AskUserQuestion shows the questions and sends the answers back', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await expect(page.locator('[data-id="approval-card-ap1"]')).toBeVisible();
  const question = {
    id: 'q1',
    toolName: 'AskUserQuestion',
    askedAt: Date.now(),
    canAlwaysAllow: false,
    input: {
      questions: [
        {
          question: 'Which phone format?',
          header: 'Format',
          options: [
            { label: 'E.164', description: 'Plus and country code' },
            { label: 'Local', description: 'As typed' },
          ],
          multiSelect: false,
        },
      ],
    },
  };
  await emitFromPage(page, [{ type: 'pending', pending: [question] }]);
  const card = page.locator('[data-id="question-card-q1"]');
  await expect(card).toContainText('Which phone format?');
  await expect(card).not.toContainText('{');
  await expect(page.locator('[data-id="question-submit"]')).toBeDisabled();
  await page.locator('[data-id="question-0-option-E.164"]').click();
  await page.locator('[data-id="question-submit"]').click();
  await expect
    .poll(async () =>
      (await callsOf(page))
        .filter(
          (c) => c.channel === 'task.call' && c.payload.method === 'answer',
        )
        .map((c) => c.payload.payload?.decision),
    )
    .toContainEqual({
      behavior: 'allow',
      answers: { 'Which phone format?': 'E.164' },
    });
});

test('ExitPlanMode shows the whole plan, not 200 characters', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await expect(page.locator('[data-id="approval-card-ap1"]')).toBeVisible();
  const plan = `# Plan\n\n${'Step one is long. '.repeat(30)}\n\nFINAL STEP: ship it.`;
  await emitFromPage(page, [
    {
      type: 'pending',
      pending: [
        {
          id: 'p1',
          toolName: 'ExitPlanMode',
          askedAt: Date.now(),
          canAlwaysAllow: false,
          input: { plan },
        },
      ],
    },
  ]);
  await expect(page.locator('[data-id="plan-text"]')).toContainText(
    'FINAL STEP: ship it.',
  );
  await expect(page.locator('[data-id="plan-deny"]')).toHaveCount(0);
  await page.locator('[data-id="plan-revise"]').click();
  // Drag-selecting text in a block ends in a click, which must not toggle Quote.
  const rect = await page.locator('[data-id="plan-block-1"]').boundingBox();
  if (!rect) throw new Error('plan block 1 has no box');
  await page.mouse.move(rect.x + 4, rect.y + 8);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width - 20, rect.y + 8, { steps: 8 });
  await page.mouse.up();
  expect(await page.evaluate(() => window.getSelection()?.toString())).not.toBe(
    '',
  );
  await expect(page.locator('[data-id="plan-quote-1"]')).toHaveCount(0);
  await page.locator('[data-id="plan-block-0"]').click();
  await page.locator('[data-id="plan-quote-0"]').click();
  const box = page.locator('[data-id="plan-revise-text"]');
  await expect(box).toHaveValue('> # Plan\n\n');
  await box.pressSequentially('Add tests first');
  // A reload keeps the draft and reopens straight in revision mode.
  await page.reload();
  await expect(page.locator('[data-id="approval-card-ap1"]')).toBeVisible();
  await emitFromPage(page, [
    {
      type: 'pending',
      pending: [
        {
          id: 'p1',
          toolName: 'ExitPlanMode',
          askedAt: Date.now(),
          canAlwaysAllow: false,
          input: { plan },
        },
      ],
    },
  ]);
  await expect(box).toHaveValue('> # Plan\n\nAdd tests first');
  await page.locator('[data-id="plan-revise-send"]').click();
  await expect
    .poll(async () =>
      (await callsOf(page))
        .filter(
          (c) => c.channel === 'task.call' && c.payload.method === 'answer',
        )
        .map((c) => c.payload.payload?.decision),
    )
    .toContainEqual({
      behavior: 'deny',
      message: '> # Plan\n\nAdd tests first',
    });
  await expectSessionLayout(page);
});

test('Undo lists the files it will touch, then tells Claude which ones', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  // Undo is in the session menu.
  await expect(page.locator('[data-id="turn-end-1"]')).toBeVisible();
  await expect(page.locator('[data-id="undo-turn-1"]')).toHaveCount(0);
  await expect(page.locator('[data-id="turn-end-1"]')).not.toContainText(
    'Undo',
  );
  await page.locator('[data-id="session-menu-open"]').click();
  await page.locator('[data-id="menu-turns"]').click();
  await expect(page.locator('[data-id="undo-turn-1"]')).toBeDisabled();
  await expect(page.locator('[data-id="session-turns"]')).toContainText(
    'Wait until the running turn ends',
  );
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-id="session-turns"]')).toHaveCount(0);
  await emitFromPage(page, [
    { type: 'pending', pending: [] },
    { type: 'state', state: 'idle' },
  ]);
  await page.locator('[data-id="session-menu-open"]').click();
  await page.locator('[data-id="menu-turns"]').click();
  await page.locator('[data-id="undo-turn-1"]').click();
  await expect(page.locator('[data-id="session-turns"]')).toHaveCount(0);
  const modal = page.locator('[data-id="undo-turn-modal"]');
  await expect(modal).toContainText('server/leads/dedupe.ts');
  await expect(modal).toContainText('changed again after the turn');
  await expect(modal).toContainText('notes.md');
  await expect(modal).toContainText('removed (added since turn 1)');
  await expect(page.locator('[data-id="undo-turn-skipped"]')).toContainText(
    'foo: a folder with files in it stands there now',
  );
  await page.locator('[data-id="undo-turn-confirm"]').click();
  await expect(page.locator('[data-id="composer-input"]')).toHaveValue(
    /I reverted turn 1\..*server\/leads\/dedupe\.ts, notes\.md/,
  );
});

test('Changes view is clean on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await setDevice(page, 'ios');
  await page.locator('[data-id="review-turn-1"]').click();
  await expect(
    page.locator('[data-id="diff-file-server/leads/dedupe.ts"]'),
  ).toBeVisible();
  await page.waitForTimeout(600);
  await expectSessionLayout(page);
});

const proxyStarts = (
  calls: { channel: string; payload: unknown }[],
  sessionId: string,
) =>
  calls.filter(
    (c) =>
      c.channel === 'task.start' &&
      JSON.stringify(c.payload).includes(`harness:claude:${sessionId}`),
  );

test('a session started outside ugly-code opens through a resuming proxy, with composer and commit', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/term-3?cwd=${encodeURIComponent('/w/ugly-studio')}`);
  await expect(page.locator('[data-id="user-h1"]')).toHaveText(
    'History from the terminal.',
  );
  await expect(page.locator('[data-id="composer-input"]')).toBeVisible();
  await expect(page.locator('[data-id="composer-watch-only"]')).toHaveCount(0);
  await expect(page.locator('[data-id="take-over-open"]')).toHaveCount(0);
  const starts = proxyStarts(await callsOf(page), 'term-3');
  expect(starts).toHaveLength(1);
  expect(JSON.stringify(starts[0].payload)).toContain('"resume":true');
  await page.locator('[data-id="tab-code"]').click();
  await page
    .locator('[data-id="include-/w/ugly-studio/server/leads/dedupe.ts"]')
    .click();
  await expect(
    page.locator('[data-id="commit-open-/w/ugly-studio"]'),
  ).toBeVisible();
});

test('Open in terminal confirms, stops the task, and Open here again starts the proxy again', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await expect(page.locator('[data-id="approval-card-ap1"]')).toBeVisible();
  await page.locator('[data-id="session-menu-open"]').click();
  await page.locator('[data-id="menu-open-terminal"]').click();
  await expect(page.locator('[data-id="terminal-confirm"]')).toContainText(
    'Claude is still working. Stop this turn and continue in a terminal?',
  );
  await page.locator('[data-id="terminal-confirm-yes"]').click();
  await expect(page.locator('[data-id="handed-off"]')).toBeVisible();
  const before = await callsOf(page);
  expect(before.some((c) => c.channel === 'task.stop')).toBe(true);
  expect(before.some((c) => c.channel === 'terminal.open')).toBe(true);
  const startsBefore = proxyStarts(before, SID).length;

  await page.locator('[data-id="handed-off-reopen"]').click();
  await expect(page.locator('[data-id="composer-input"]')).toBeVisible();
  await expect
    .poll(async () => proxyStarts(await callsOf(page), SID).length)
    .toBe(startsBefore + 1);
});

test('the session menu opens under its button, in the harness look', async ({
  page,
}) => {
  for (const size of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await installScriptedNative(page);
    await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
    await expect(page.locator('[data-id="approval-card-ap1"]')).toBeVisible();
    const button = page.locator('[data-id="session-menu-open"]');
    await button.click();
    const menu = page.locator('[data-id="session-menu"]');
    await expect(menu).toBeVisible();
    await expect(menu.locator('[data-id="menu-phone-access"]')).toBeVisible();
    const b = await button.boundingBox();
    const m = await menu.boundingBox();
    if (b === null || m === null) throw new Error('missing box');
    // Under the button, inside the window, rows aligned left.
    expect(m.y).toBeGreaterThanOrEqual(b.y + b.height);
    expect(m.x).toBeGreaterThanOrEqual(0);
    expect(m.x + m.width).toBeLessThanOrEqual(size.width);
    expect(
      await menu
        .locator('[data-id="menu-open-terminal"]')
        .evaluate((e) => getComputedStyle(e).textAlign),
    ).toBe('left');
    await page.screenshot({
      path: `test-results/harness-session-menu-${size.width}.png`,
    });
    // A click outside closes it.
    await page.mouse.click(5, size.height - 5);
    await expect(menu).toHaveCount(0);
  }
});

test('a link without a cwd shows a clear error and a Back button', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}`);
  await expect(page.locator('[data-id="session-bad-params"]')).toContainText(
    'project folder',
  );
  await expect(page.locator('[data-id="session-error-back"]')).toBeVisible();
});

test('file links render in chat and the files popup lists the asset (desktop and phone)', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  const abs = `${CWD}/server/leads/dedupe.ts`;
  // The scripted fs.stat says every path is a file, so prose paths become links.
  await expect(
    page.locator(
      '[data-id="assistant-a1"] [data-id^="file-link-/w/overhaul/dedupe.ts"]',
    ),
  ).toBeVisible();
  await page.locator('[data-id="tools-t1-toggle"]').click();
  await expect(
    page.locator('[data-id="tool-t1"]').locator(`[data-id="file-link-${abs}"]`),
  ).toBeVisible();
  await expect(page.locator('[data-id="assets-rail"]')).toHaveCount(0);
  await page.locator('[data-id="session-menu-open"]').click();
  await page.locator('[data-id="assets-button"]').click();
  const rail = page.locator('[data-id="assets-popup"]');
  await expect(rail).toBeVisible();
  await expect(rail.locator(`[data-id="asset-${abs}"]`)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(rail).toHaveCount(0);
  await expectSessionLayout(page);

  // Outside-repo and home paths in prose are never linked (fs.stat says yes to everything here).
  await expect(page.locator('[data-id="assistant-a3"]')).toContainText(
    '/etc/passwd',
  );
  await expect(
    page.locator('[data-id="assistant-a3"] [data-id^="file-link-"]'),
  ).toHaveCount(0);

  // Hover a tool-row link (inside an overflow:hidden row): the card shows and stays on screen.
  // Wait for the late streamed item first so the list is done moving under the pointer.
  await expect(page.locator('[data-id="assistant-a2"]')).toBeVisible();
  await page.waitForTimeout(500);
  await page
    .locator(`[data-id="tool-t1"] [data-id="file-link-open-${abs}"]`)
    .hover();
  const card = page.locator('[data-id="file-hover-preview"]');
  await expect(card).toBeVisible();
  const box = await card.boundingBox();
  const vp = page.viewportSize();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(vp!.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(vp!.height);
  await page.mouse.move(5, 5);
  await expect(card).toHaveCount(0);

  // Click opens the popup with a preview.
  await page
    .locator(`[data-id="tool-t1"] [data-id="file-link-open-${abs}"]`)
    .click();
  await expect(page.locator('[data-id="file-preview-popup"]')).toBeVisible();
  await page.keyboard.press('Escape');

  // Phone: a "Files (N)" button that opens the list in a popup.
  await page.setViewportSize({ width: 390, height: 844 });
  await setDevice(page, 'ios');
  await expect(page.locator('[data-id="assets-rail"]')).toHaveCount(0);
  const button = page.locator('[data-id="assets-button"]');
  await expect(button).toContainText('Files (');
  await expectSessionLayout(page);
  await button.click();
  await expect(
    page
      .locator('[data-id="assets-popup"]')
      .locator(`[data-id="asset-${abs}"]`),
  ).toBeVisible();
});

test('clicking a link in history does not move the chat list', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  const abs = `${CWD}/server/leads/dedupe.ts`;
  const list = page.locator('[data-id="chat-list"]');
  const link = page.locator(
    `[data-id="tool-t1"] [data-id="file-link-open-${abs}"]`,
  );
  await page.locator('[data-id="tools-t1-toggle"]').click();
  await expect(link).toBeVisible();
  await expect(page.locator('[data-id="assistant-a2"]')).toBeVisible();
  await page.waitForTimeout(500);
  // Before the fix the list sat above its bottom with a stale "stuck" flag, and the first
  // press re-fired the size callback and jumped it (the click then missed its row).
  const before = await list.evaluate((el) => el.scrollTop);
  await link.click();
  await expect(page.locator('[data-id="file-preview-popup"]')).toBeVisible();
  expect(await list.evaluate((el) => el.scrollTop)).toBe(before);

  // Same for a manual scroll up: reading history, then clicking, leaves the list alone.
  // A short window makes the content clearly taller than the view (more than 80 px above the bottom).
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1280, height: 360 });
  await expect
    .poll(() => list.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeGreaterThan(200);
  await list.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);
  // Put the row near the top of the list ourselves and click by coordinates, so
  // Playwright's own scroll-into-view retries cannot move the list.
  await link.evaluate((n) => {
    const l = document.querySelector('[data-id="chat-list"]');
    // The floating header covers the top of the scroll container.
    const bar = document.querySelector('[data-id="session-header"]');
    if (l !== null && bar !== null)
      l.scrollTop +=
        n.getBoundingClientRect().top -
        Math.max(
          l.getBoundingClientRect().top,
          bar.getBoundingClientRect().bottom,
        ) -
        20;
  });
  await page.waitForTimeout(300);
  const reading = await list.evaluate((el) => el.scrollTop);
  expect(reading).toBeGreaterThan(0);
  const box = await link.boundingBox();
  expect(box).not.toBeNull();
  expect(
    await link.evaluate((n) => {
      const r = n.getBoundingClientRect();
      return n.contains(
        document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
      );
    }),
  ).toBe(true);
  await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await expect(page.locator('[data-id="file-preview-popup"]')).toBeVisible();
  expect(await list.evaluate((el) => el.scrollTop)).toBe(reading);
});

test('Code view: pick a changed file, select lines, Explain fills the composer in Chat (desktop and phone)', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await page.getByText('Code', { exact: true }).first().click();
  await expect(page.locator('[data-id="code-view"]')).toBeVisible();
  await expect(page.locator('[data-id="code-scope-changed"]')).toBeVisible();
  await page
    .locator(`[data-id="code-file-${CWD}/server/leads/dedupe.ts"]`)
    .click();
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).toContainText('const seen = new Set();');
  // An editable file opens in Edit; Read stays one tap away.
  await expect(page.locator('[data-id="code-mode-edit"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).toHaveAttribute('contenteditable', 'true');
  await expect(page.locator('[data-id="code-mode-read"]')).toBeVisible();
  await expect(page.locator('[data-id="selection-bar"]')).toHaveCount(0);
  await page.waitForTimeout(600); // tab indicator animation
  await expectSessionLayout(page);

  // Select lines 2-3 by dragging, as a user would.
  const dragLines = async (): Promise<void> => {
    const l2 = (await page
      .locator('[data-id="code-editor"] .cm-line')
      .nth(1)
      .boundingBox())!;
    const l3 = (await page
      .locator('[data-id="code-editor"] .cm-line')
      .nth(2)
      .boundingBox())!;
    await page.mouse.move(l2.x + 2, l2.y + l2.height / 2);
    await page.mouse.down();
    await page.mouse.move(l3.x + l3.width - 2, l3.y + l3.height / 2, {
      steps: 6,
    });
    await page.mouse.up();
  };
  await dragLines();
  const bar = page.locator('[data-id="selection-bar"]');
  await expect(bar).toBeVisible();
  await expect(page.locator('[data-id="selection-ask"]')).toBeDisabled();
  // The bar does not cover the selected lines.
  const barBox = await bar.boundingBox();
  const lastSel = await page
    .locator('[data-id="code-editor"] .cm-line')
    .nth(2)
    .boundingBox();
  expect(barBox!.y).toBeGreaterThanOrEqual(lastSel!.y + lastSel!.height - 1);
  // The bar floats over the editor pane on purpose, so overlap is allowed for this check only.
  await expectClean(page, { allowOverlaps: true });

  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await dragLines();
  await expect(bar).toBeVisible();

  await page.locator('[data-id="selection-explain"]').click();
  await expect(page.locator('[data-id="composer-input"]')).toHaveValue(
    [
      'About server/leads/dedupe.ts lines 2-3:',
      '```typescript',
      '  const seen = new Set();',
      '  return leads.filter((l) => !seen.has(l.phone));',
      '```',
      'Explain this code.',
    ].join('\n'),
  );

  // Phone: the list and the editor take turns, and the bar fits.
  await page.setViewportSize({ width: 390, height: 844 });
  await setDevice(page, 'ios');
  await page.getByText('Code', { exact: true }).first().click();
  await expect(page.locator('[data-id="code-files"]')).toBeVisible();
  await page.waitForTimeout(600);
  await expectSessionLayout(page);
  await page
    .locator(`[data-id="code-file-${CWD}/server/leads/dedupe.ts"]`)
    .click();
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).toContainText('const seen');
  const first = (await page
    .locator('[data-id="code-editor"] .cm-line')
    .first()
    .boundingBox())!;
  await page.mouse.move(first.x + 2, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(first.x + first.width - 2, first.y + first.height / 2, {
    steps: 4,
  });
  await page.mouse.up();
  await expect(page.locator('[data-id="selection-bar"]')).toBeVisible();
  await expectClean(page, { allowOverlaps: true });
});

test('Code view: a binary file says it cannot be shown, and All files lists the tree', async ({
  page,
}, info) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await page.getByText('Code', { exact: true }).first().click();
  await page
    .locator(`[data-id="code-file-${CWD}/server/leads/metaWebhook.ts"]`)
    .click();
  await expect(page.locator('[data-id="code-cant-show"]')).toContainText(
    "Can't show this file here",
  );
  await expect(page.locator('[data-id="code-open-in-studio"]')).toBeVisible();
  await page.locator('[data-id="code-scope-all"]').click();
  await expect(
    page.locator(`[data-id="code-tree-dir-${CWD}/server"]`),
  ).toBeVisible();
  const readme = page.locator(`[data-id="code-tree-file-${CWD}/README.md"]`);
  await expect(readme.locator('svg')).toBeVisible();
  await expect(readme).not.toHaveCSS('font-family', /monospace/);
  await page.screenshot({
    path: info.outputPath('icons.png'),
    animations: 'disabled',
  });
  await readme.click();
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).toContainText('const seen');
});

test('Code view: Edit saves, and a file changed on disk asks before it is overwritten', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await page.getByText('Code', { exact: true }).first().click();
  await page
    .locator(`[data-id="code-file-${CWD}/server/leads/dedupe.ts"]`)
    .click();
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).toContainText('const seen');
  // Edit is the default: no tap needed before typing.
  await expect(page.locator('[data-id="code-mode-edit"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.locator('[data-id="code-editor"] .cm-content').click();
  await page.keyboard.type('// mine\n');
  await expect(page.locator('[data-id="code-dirty"]')).toBeVisible();
  const writes = async (): Promise<number> =>
    (await callsOf(page)).filter((c) => c.channel === 'fs.writeFile').length;

  // The file changes on disk (Claude edited it) after it was opened: ask first.
  await page.evaluate(() => sessionStorage.setItem('mtime', '2'));
  await page.locator('[data-id="code-save"]').click();
  await expect(page.locator('[data-id="code-confirm-modal"]')).toContainText(
    'changed on disk',
  );
  expect(await writes()).toBe(0);
  await page.locator('[data-id="code-confirm-cancel"]').click();
  expect(await writes()).toBe(0);
  await expect(page.locator('[data-id="code-dirty"]')).toBeVisible();

  await page.locator('[data-id="code-save"]').click();
  await page.locator('[data-id="code-confirm-yes"]').click();
  await expect(page.locator('[data-id="code-dirty"]')).toHaveCount(0);
  expect(await writes()).toBe(1);
});

test('Code view: Explain from Edit mode keeps the unsaved edit when you come back', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await page.getByText('Code', { exact: true }).first().click();
  await page
    .locator(`[data-id="code-file-${CWD}/server/leads/dedupe.ts"]`)
    .click();
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).toContainText('const seen');
  // Edit is the default: no tap needed before typing.
  await expect(page.locator('[data-id="code-mode-edit"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.locator('[data-id="code-editor"] .cm-content').click();
  await page.keyboard.type('// mine\n');
  await expect(page.locator('[data-id="code-dirty"]')).toBeVisible();
  const l2 = (await page
    .locator('[data-id="code-editor"] .cm-line')
    .nth(1)
    .boundingBox())!;
  const l3 = (await page
    .locator('[data-id="code-editor"] .cm-line')
    .nth(2)
    .boundingBox())!;
  await page.mouse.move(l2.x + 2, l2.y + l2.height / 2);
  await page.mouse.down();
  await page.mouse.move(l3.x + l3.width - 2, l3.y + l3.height / 2, {
    steps: 6,
  });
  await page.mouse.up();
  await page.locator('[data-id="selection-explain"]').click();
  await expect(page.locator('[data-id="composer-input"]')).toHaveValue(
    /Explain this code\.$/,
  );

  await page.getByText('Code', { exact: true }).first().click();
  await expect(page.locator('[data-id="code-dirty"]')).toBeVisible();
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).toContainText('// mine');
  await expect(page.locator('[data-id="code-path"]')).toContainText(
    'server/leads/dedupe.ts',
  );
  await expect(page.locator('[data-id="selection-bar"]')).toHaveCount(0);
});

test('Code view: links outside the project are refused, CRLF files open read-only', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await page.getByText('Code', { exact: true }).first().click();
  await page.locator('[data-id="code-scope-all"]').click();
  await page.locator(`[data-id="code-tree-dir-${CWD}/linkout"]`).click();
  await expect(page.locator('[data-id="code-tree-error"]')).toContainText(
    'outside this project',
  );
  const reads = (await callsOf(page)).filter(
    (c) =>
      c.channel === 'fs.readdir' &&
      JSON.stringify(c.payload).includes('linkout'),
  );
  expect(reads).toHaveLength(0);

  await page.locator(`[data-id="code-tree-file-${CWD}/crlf.ts"]`).click();
  await expect(page.locator('[data-id="code-locked-note"]')).toContainText(
    'Editing is off for this file',
  );
  await expect(page.locator('[data-id="code-mode-edit"]')).toHaveCount(0);
});

test('Code view: a hidden Code tab does not poll the file', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await page.getByText('Code', { exact: true }).first().click();
  await page
    .locator(`[data-id="code-file-${CWD}/server/leads/dedupe.ts"]`)
    .click();
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).toContainText('const seen');
  // While Code is visible the open file is polled every 2 s.
  const dedupeStats = async (): Promise<number> =>
    (await callsOf(page)).filter(
      (c) =>
        c.channel === 'fs.stat' &&
        JSON.stringify(c.payload).includes('dedupe.ts'),
    ).length;
  const shown = await dedupeStats();
  await expect.poll(dedupeStats, { timeout: 8000 }).toBeGreaterThan(shown);

  await page.getByText('Chat', { exact: true }).first().click();
  await expect(page.locator('[data-id="composer-input"]')).toBeVisible();
  await page.waitForTimeout(500);
  const before = await dedupeStats();
  await page.waitForTimeout(5000);
  expect(await dedupeStats()).toBe(before);
});

test('Code view: a file changed on disk never replaces unsaved edits; a notice shows instead', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await page.getByText('Code', { exact: true }).first().click();
  await page
    .locator(`[data-id="code-file-${CWD}/server/leads/dedupe.ts"]`)
    .click();
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).toContainText('const seen');
  // Edit is the default: no tap needed before typing.
  await expect(page.locator('[data-id="code-mode-edit"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.locator('[data-id="code-editor"] .cm-content').click();
  await page.keyboard.press('ControlOrMeta+ArrowUp');
  await page.keyboard.type('// mine\n');
  await expect(page.locator('[data-id="code-dirty"]')).toBeVisible();
  await expect(page.locator('[data-id="code-disk-changed"]')).toHaveCount(0);

  await page.getByText('Chat', { exact: true }).first().click();
  await expect(page.locator('[data-id="composer-input"]')).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('mtime', '9'));
  await page.getByText('Code', { exact: true }).first().click();
  await expect(page.locator('[data-id="code-disk-changed"]')).toContainText(
    'This file changed on disk.',
  );
  await expect(page.locator('[data-id="code-dirty"]')).toBeVisible();
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).toContainText('// mine');
  // The poll keeps running while it is shown and still leaves the edit alone.
  await page.waitForTimeout(2500);
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).toContainText('// mine');
  expect(
    (await callsOf(page)).filter((c) => c.channel === 'fs.writeFile'),
  ).toHaveLength(0);

  // Keep mine: the notice goes, the edit stays, and it does not come back on the next poll.
  await page.locator('[data-id="code-disk-keep"]').click();
  await expect(page.locator('[data-id="code-disk-changed"]')).toHaveCount(0);
  await page.waitForTimeout(2500);
  await expect(page.locator('[data-id="code-disk-changed"]')).toHaveCount(0);
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).toContainText('// mine');
  await page.locator('[data-id="code-save"]').click();
  await expect(page.getByText('This file changed on disk')).toBeVisible();
  await page.getByText('Cancel', { exact: true }).click();

  // Undo back to clean: the buffer must follow the disk again (the kept mtime no longer applies).
  const reads = async (): Promise<number> =>
    (await callsOf(page)).filter((c) => c.channel === 'fs.readFileBytes')
      .length;
  const readsBefore = await reads();
  // Undo takes the typed text back out.
  await page.locator('[data-id="code-editor"] .cm-content').click();
  for (let i = 0; i < 4; i++) {
    if ((await page.locator('[data-id="code-dirty"]').count()) === 0) break;
    await page.keyboard.press('ControlOrMeta+z');
  }
  await expect(page.locator('[data-id="code-dirty"]')).toHaveCount(0);
  await expect.poll(reads, { timeout: 8000 }).toBeGreaterThan(readsBefore);
});

test('Code view: Reload drops the edits and shows the disk text', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await page.getByText('Code', { exact: true }).first().click();
  await page
    .locator(`[data-id="code-file-${CWD}/server/leads/dedupe.ts"]`)
    .click();
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).toContainText('const seen');
  await page.locator('[data-id="code-editor"] .cm-content').click();
  await page.keyboard.type('// mine\n');
  await expect(page.locator('[data-id="code-dirty"]')).toBeVisible();
  await page.getByText('Chat', { exact: true }).first().click();
  await page.evaluate(() => sessionStorage.setItem('mtime', '9'));
  await page.getByText('Code', { exact: true }).first().click();
  await expect(page.locator('[data-id="code-disk-changed"]')).toBeVisible();
  await page.locator('[data-id="code-disk-reload"]').click();
  await expect(page.locator('[data-id="code-disk-changed"]')).toHaveCount(0);
  await expect(page.locator('[data-id="code-dirty"]')).toHaveCount(0);
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).not.toContainText('// mine');
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).toContainText('const seen');
});

test('Code view: without a harness-lsp task the chip offers Retry, and the file still edits and undoes', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (
      m.type() === 'error' &&
      !/\[socket\]|fetching the script/.test(m.text())
    )
      errors.push(m.text());
  });
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await page.getByText('Code', { exact: true }).first().click();
  await page
    .locator(`[data-id="code-file-${CWD}/server/leads/dedupe.ts"]`)
    .click();
  const chip = page.locator('[data-id="code-lsp-status"]');
  await expect(chip).toHaveAttribute('data-state', 'error');
  await expect(chip).toContainText('TypeScript stopped');
  await expect(page.locator('[data-id="code-lsp-retry"]')).toBeVisible();

  await page.locator('[data-id="code-editor"] .cm-content').click();
  await page.keyboard.press('ControlOrMeta+ArrowUp');
  await page.keyboard.type('// mine\n');
  await expect(page.locator('[data-id="code-dirty"]')).toBeVisible();
  await expect(page.locator('[data-id="code-save"]')).toBeVisible();
  for (let i = 0; i < 4; i++) {
    if ((await page.locator('[data-id="code-dirty"]').count()) === 0) break;
    await page.keyboard.press('ControlOrMeta+z');
  }
  await expect(page.locator('[data-id="code-dirty"]')).toHaveCount(0);
  await expect(
    page.locator('[data-id="code-editor"] .cm-content'),
  ).not.toContainText('// mine');

  // Retry asks the task again and lands in the same quiet state.
  const lspCalls = async (): Promise<number> =>
    (await callsOf(page)).filter(
      (c) => c.channel === 'task.call' && c.payload.id === 'harness-lsp',
    ).length;
  const before = await lspCalls();
  expect(before).toBeGreaterThanOrEqual(1);
  await page.locator('[data-id="code-lsp-retry"]').click();
  await expect.poll(lspCalls).toBeGreaterThan(before);
  await expect(chip).toHaveAttribute('data-state', 'error');
  expect(errors).toEqual([]);
});

const MARKDOWN = [
  '## Plan',
  '',
  'I changed **two files**, see `server/leads/dedupe.ts`:',
  '',
  '- *dedupe* by phone',
  '- call it from the webhook',
  '',
  '```ts',
  'const byPhone = new Set<string>();',
  '```',
  '',
  '| File | Lines |',
  '|---|---|',
  '| dedupe.ts | 4 |',
].join('\n');

test('tool steps fold into one small line; open shows every step in full; failures fold separately and running steps stay visible', async ({
  page,
}) => {
  const long = `cd ~/Documents/GitHub/ugly-app/src && grep -rn "listHosts\\|presence:query" --include=*.ts server/adapter/workers/ | head -40 && echo ${'x'.repeat(160)}`;
  for (const size of [
    { width: 1280, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    await installScriptedNative(page);
    await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
    await expect(page.locator('[data-id="assistant-a2"]')).toBeVisible();
    const script = `cd /w || exit 1\ncat > live.mjs <<'EOF'\n${'console.log("a line of the script");\n'.repeat(40)}EOF\nnode live.mjs`;
    const tool = (
      id: string,
      name: string,
      input: object,
      status = 'done',
    ) => ({
      kind: 'tool',
      id,
      turn: 9,
      name,
      input,
      status,
      paths: [],
    });
    await page.evaluate(
      (items) => {
        (window as unknown as { __emit: (e: unknown) => void }).__emit({
          type: 'items',
          items,
        });
      },
      [
        { kind: 'assistant', id: 'g-a', turn: 9, text: 'Reading around.' },
        tool('g1', 'Bash', { command: long }),
        tool('g2', 'Read', { file_path: 'server/leads/dedupe.ts' }),
        {
          ...tool('g3', 'Bash', { command: 'pnpm test' }),
          clipped: true,
          resultText: 'Details at https://example.net/run/1',
          blocks: [
            { kind: 'text', text: 'Details at https://example.net/run/1' },
            {
              kind: 'image',
              text: 'Example',
              mime: 'image/png',
              ref: '9331a8e4-8540-4e08-91ee-a50434534434',
            },
          ],
        },
        tool('g4', 'Bash', { command: 'pnpm run lint' }, 'error'),
        tool('g5', 'Bash', { command: 'pnpm run build' }, 'running'),
        tool('g6', 'Bash', { command: script }, 'running'),
      ],
    );
    const group = page.locator('[data-id="tools-g1"]');
    await expect(group.locator('[data-id="tools-g1-summary"]')).toHaveText(
      'Ran 2 commands, read 1 file',
    );
    const links = group.locator('[data-id="tool-link"]');
    await expect(links).toHaveCount(0);
    await expect(group).toContainText('1 media file');
    // Completed and failed groups toggle independently.
    await expect(page.locator('[data-id="tool-g1"]')).toHaveCount(0);
    const failures = group.locator('[data-id="tools-g1-failed"]');
    await expect(failures).toHaveText('1 failed step');
    await expect(page.locator('[data-id="tool-g4"]')).toHaveCount(0);
    await failures.click();
    await expect(page.locator('[data-id="tool-g4"]')).toContainText(
      'pnpm run lint',
    );
    await failures.click();
    await expect(page.locator('[data-id="tool-g5"]')).toBeVisible();
    // The turn runs: its open commands run, each on one line however long.
    const row = page.locator('[data-id="tool-g6"]');
    await emitFromPage(page, [{ type: 'state', state: 'running' }]);
    await expect(row).toContainText('running');
    expect((await row.boundingBox())?.height ?? 99).toBeLessThan(30);
    await page.locator('[data-id="tool-g6-toggle"]').click();
    await expect(page.locator('[data-id="tool-g6-full"]')).toContainText(
      'node live.mjs',
    );
    await page.locator('[data-id="tool-g6-toggle"]').click();
    await expect(page.locator('[data-id="tool-g6-full"]')).toHaveCount(0);
    // It ended without their results (an interrupt): they are stopped, not running.
    await emitFromPage(page, [{ type: 'state', state: 'idle' }]);
    await expect(row).toContainText('stopped');
    await expect(page.locator('[data-id="tool-g5"]')).toContainText('stopped');
    await expect(failures).toHaveAttribute('aria-expanded', 'false');
    await page.locator('[data-id="tools-g1-toggle"]').click();
    await expect(links).toHaveCount(0);
    await expect(group.locator('[data-id="load-full-message"]')).toHaveCount(0);
    await page.locator('[data-id="tool-g3-toggle"]').click();
    await expect(group.locator('[data-id="load-full-message"]')).toHaveCount(1);
    await expect(links).toHaveAttribute('href', 'https://example.net/run/1');
    await expect(page.locator('[data-id="tool-g3-full"]')).toContainText(
      'Details at https://example.net/run/1',
    );
    await page
      .locator('[data-id="tool-g3-full"] [data-id="load-tool-output"]')
      .click();
    await expect(page.locator('[data-id="tool-g3-full"] img')).toBeVisible();
    const step = page.locator('[data-id="tool-g1"]');
    // The whole command, wrapped, never cut off.
    await expect(step).toContainText(`echo ${'x'.repeat(160)}`);
    const cut = await step.evaluate((el) =>
      [...el.querySelectorAll('span')].some(
        (s) => s.scrollWidth > s.clientWidth + 1,
      ),
    );
    expect(cut).toBe(false);
    await page.screenshot({
      path: `test-results/harness-tool-steps-${size.width}.png`,
    });
    await page.locator('[data-id="tools-g1-toggle"]').click();
    await expect(page.locator('[data-id="tool-g1"]')).toHaveCount(0);
  }
});

test('assistant text renders as markdown with file links, user text in a bubble, tabs as a glass tablist', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await expect(page.locator('[data-id="assistant-a2"]')).toBeVisible();
  await page.evaluate((text) => {
    (window as unknown as { __emit: (e: unknown) => void }).__emit({
      type: 'items',
      items: [{ kind: 'assistant', id: 'md1', turn: 1, text }],
    });
  }, MARKDOWN);

  const md = page.locator('[data-id="assistant-md1"]');
  await expect(md.locator('h2')).toHaveText('Plan');
  await expect(md.locator('strong')).toHaveText('two files');
  await expect(md.locator('li')).toHaveCount(2);
  await expect(md.locator('em')).toHaveText('dedupe');
  await expect(md.locator('pre .hljs-keyword').first()).toHaveText('const');
  await expect(md.locator('td').first()).toHaveText('dedupe.ts');
  await expect(md).not.toContainText('**');
  // A path in inline code still becomes a file link.
  await expect(
    md.locator(
      'code [data-id="file-link-open-/w/overhaul/server/leads/dedupe.ts"]',
    ),
  ).toBeVisible();

  // The user's message sits in a right-aligned bubble.
  const bubble = page.locator('[data-id="user-u1"] [data-id="user-bubble"]');
  const box = await bubble.boundingBox();
  const row = await page.locator('[data-id="user-u1"]').boundingBox();
  expect(
    box && row && Math.abs(box.x + box.width - (row.x + row.width)) < 2,
  ).toBe(true);

  const tabs = page.locator('[data-id="session-tabs"]');
  await expect(tabs).toHaveAttribute('role', 'tablist');
  await expect(page.locator('[data-id="tab-chat"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.locator('[data-id="tab-code"]').click();
  await expect(page.locator('[data-id="tab-code"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.locator('[data-id="tab-chat"]')).toHaveAttribute(
    'aria-selected',
    'false',
  );
  await page.locator('[data-id="tab-code"]').press('ArrowLeft');
  await expect(page.locator('[data-id="tab-chat"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );

  // The header's star favorites this session.
  const star = page.locator(
    `[data-id="session-header"] [data-id="favorite-${SID}"]`,
  );
  await expect(star).toHaveAttribute('aria-pressed', 'false');
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(page.locator(`[data-id="favorite-${SID}"]`)).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(errors).toEqual([]);
});

for (const mode of ['finish', 'force']) {
  test(
    'pending session upgrade can ' + mode + ' and reconnect',
    async ({ page }) => {
      await installScriptedNative(page);
      await page.addInitScript(() => sessionStorage.setItem('upgrade', 'wait'));
      await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
      const force = page.locator('[data-id="upgrade-force"]');
      await expect(force).toBeVisible();
      const notice = await page
        .locator('[data-id="session-notice"]')
        .boundingBox();
      const content = await page
        .locator('[data-id="session-upgrade"]')
        .boundingBox();
      const button = await force.boundingBox();
      if (!notice || !content || !button)
        throw new Error('Missing upgrade controls');
      expect(
        Math.abs(content.y + content.height / 2 - notice.y - notice.height / 2),
      ).toBeLessThan(2);
      expect(
        Math.abs(button.x + button.width / 2 - notice.x - notice.width / 2),
      ).toBeLessThan(2);
      await expect(page.locator('[data-id="session-load-error"]')).toHaveCount(
        0,
      );
      if (mode === 'force') {
        await force.click();
        await page.locator('[data-id="upgrade-cancel"]').click();
        await force.click();
        await page.locator('[data-id="upgrade-confirm"]').click();
      } else {
        await page.evaluate(() => {
          sessionStorage.setItem('upgrade', 'done');
          sessionStorage.setItem('tasks', '[]');
        });
      }
      await expect(page.locator('[data-id="assistant-a3"]')).toBeVisible();
      await expect(page.locator('[data-id="session-upgrade"]')).toHaveCount(0);
    },
  );
}

test('history opens at the bottom through initial row measurement', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'choice',
      JSON.stringify({
        pending: [],
        state: 'idle',
        items: Array.from({ length: 85 }, (_, i) => ({
          kind: 'assistant',
          id: 'opening' + i,
          turn: 1,
          text: 'Saved message. '.repeat(60),
        })),
      }),
    );
    const observer = new MutationObserver(() => {
      const list = document.querySelector<HTMLElement>('[data-id="chat-list"]');
      if (!list?.querySelector('[role="listitem"]')) return;
      observer.disconnect();
      const spinner = document.querySelector('[data-id="session-loading"] svg');
      list.dataset.masked = String(
        getComputedStyle(list).visibility === 'hidden' &&
          spinner !== null &&
          spinner.getBoundingClientRect().width > 0,
      );
      // Reproduce a late change to the composer inset before the first paint.
      const tail = list.lastElementChild as HTMLElement;
      tail.style.paddingBottom = '440px';
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          list.dataset.initialGap = String(
            list.scrollHeight - list.clientHeight - list.scrollTop,
          );
          tail.style.removeProperty('padding-bottom');
        }),
      );
    });
    observer.observe(document, { subtree: true, childList: true });
  });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  const list = page.locator('[data-id="chat-list"]');
  await expect(list).toHaveAttribute('data-masked', 'true');
  await expect(list).toHaveAttribute('data-initial-gap', /^[012]$/);
  await expect(list.locator('[data-id="assistant-opening84"]')).toBeVisible();
  await expect(page.locator('[data-id="session-loading"]')).toHaveCount(0);
});

for (const count of [8, 85]) {
  test(`previous message centers successive starts across ${count} replies`, async ({
    page,
  }) => {
    await installScriptedNative(page);
    await page.setViewportSize({
      width: count === 8 ? 320 : 1100,
      height: 700,
    });
    await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
    const list = page.locator('[data-id="chat-list"]');
    await expect(page.locator('[data-id="assistant-a2"]')).toBeVisible();
    const reply = 'A paragraph of the long assistant response.\n\n'.repeat(40);
    await emitFromPage(page, [
      { type: 'pending', pending: [] },
      { type: 'state', state: 'running' },
      {
        type: 'items',
        items: Array.from({ length: count }, (_, i) => ({
          kind: 'assistant',
          id: `msg${i}`,
          turn: 2,
          text: i < count - 3 ? 'One line' : reply,
        })),
      },
      { type: 'streaming', text: reply },
    ]);
    const previous = page.locator('[data-id="chat-jump-previous"]');
    await expect(page.locator('[data-id="streaming-text"]')).toBeVisible();
    await expect
      .poll(() =>
        list.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop),
      )
      .toBeLessThan(3);
    await list.evaluate((el) => {
      el.scrollTop -= 100;
    });
    await expect(previous).toBeVisible();
    const expectCentered = async (id: string) => {
      await expect
        .poll(
          () =>
            list.evaluate((el, target) => {
              const row = el.querySelector(`[data-id="${target}"]`);
              const overlap =
                parseFloat(
                  getComputedStyle(el).getPropertyValue('--chat-overlap'),
                ) || 0;
              return row
                ? Math.abs(
                    row.getBoundingClientRect().top -
                      el.getBoundingClientRect().top -
                      (el.clientHeight - overlap) / 2,
                  )
                : Infinity;
            }, id),
          { timeout: 3500 },
        )
        .toBeLessThan(6);
    };
    for (const id of [
      'streaming-text',
      `assistant-msg${count - 1}`,
      `assistant-msg${count - 2}`,
    ]) {
      const reduce = id === `assistant-msg${count - 2}`;
      await page.emulateMedia({
        reducedMotion: reduce ? 'reduce' : 'no-preference',
      });
      await list.evaluate((el) => {
        el.dataset.positions = '';
        const capture = () => {
          el.dataset.positions += String(el.scrollTop) + ',';
        };
        el.addEventListener('scroll', capture);
        setTimeout(() => el.removeEventListener('scroll', capture), 400);
      });
      await previous.click();
      await expectCentered(id);
      const steps = await list.evaluate(
        (el) => new Set(el.dataset.positions?.split(',').filter(Boolean)).size,
      );
      if (reduce) expect(steps).toBeLessThanOrEqual(1);
      else expect(steps).toBeGreaterThan(1);
    }
    await page.locator('[data-id="chat-jump-latest"]').click();
    await expect(previous).toHaveCount(0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await list.evaluate((el) => {
      el.scrollTop -= 100;
    });
    await previous.dblclick();
    await expectCentered(`assistant-msg${count - 1}`);
  });
}

test('the chat follows new and streaming messages at the bottom, and offers a jump when scrolled up', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  const list = page.locator('[data-id="chat-list"]');
  await expect(page.locator('[data-id="assistant-a3"]')).toBeVisible();
  const gap = (): Promise<number> =>
    list.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  const para = (n: number): string =>
    Array.from({ length: n }, (_, i) => `Line ${i + 1} of the reply.`).join(
      '\n\n',
    );

  // History taller than the view, then the reader is at the bottom.
  await emitFromPage(page, [
    { type: 'pending', pending: [] },
    { type: 'state', state: 'running' },
    {
      type: 'items',
      items: Array.from({ length: 12 }, (_, i) => ({
        kind: 'assistant',
        id: `h${i}`,
        turn: 2,
        text: para(4),
      })),
    },
  ]);
  await expect.poll(gap).toBeLessThan(4);

  const activity = page.locator('[data-id="working-indicator"]');
  await expect(activity).toHaveText('Working…');
  const input = page.locator('[data-id="composer-input"]');
  await input.fill('First line\nSecond line\nThird line\nFourth line');
  await input.pressSequentially(' of my draft', { delay: 20 });
  await expect.poll(gap).toBeLessThan(4);
  await expect(page.locator('[data-id="chat-jump-latest"]')).toHaveCount(0);
  await input.fill('');

  // Grow a row with the chat pinned. A frame should land partway through
  // the change. Reduced motion instead settles on the first observer pass.
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    await page.emulateMedia({ reducedMotion });
    await expect.poll(gap).toBeLessThan(4);
    const intermediate = await list.evaluate(async (el) => {
      const row = el.lastElementChild as HTMLElement;
      const top = el.scrollTop;
      row.style.paddingBottom = '320px';
      let moved = false;
      for (let i = 0; i < 5; i++) {
        await new Promise(requestAnimationFrame);
        if (
          el.scrollTop > top &&
          el.scrollTop + el.clientHeight < el.scrollHeight - 2
        )
          moved = true;
      }
      const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
      row.style.paddingBottom = '';
      return { moved, remaining };
    });
    expect(intermediate.moved).toBe(reducedMotion === 'no-preference');
    if (reducedMotion === 'reduce')
      expect(intermediate.remaining).toBeLessThan(4);
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  // A reply streams in fast, many updates per frame: the view stays pinned.
  for (let i = 1; i <= 40; i++) {
    await emitFromPage(page, [{ type: 'streaming', text: para(i) }]);
  }
  await expect(page.locator('[data-id="streaming-text"]')).toContainText(
    'Line 40 of the reply.',
  );
  await expect(activity).toHaveText('Writing…');
  await expect.poll(gap).toBeLessThan(4);
  await expect(page.locator('[data-id="chat-jump-latest"]')).toHaveCount(0);

  // The view gets shorter (window resized, composer grew): still pinned, though nothing
  // inside the list changed.
  await page.setViewportSize({ width: 1280, height: 560 });
  await expect.poll(gap).toBeLessThan(4);
  // Content that grows without a DOM change (an image loading, a font swap) is followed too.
  await page.evaluate(() => {
    const s = document.querySelector('[data-id="streaming-text"]');
    const img = document.createElement('img');
    img.src =
      'data:image/svg+xml,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"></svg>',
      );
    s?.appendChild(img);
  });
  await expect.poll(gap).toBeLessThan(4);

  // New messages arrive whole: still pinned.
  await emitFromPage(page, [
    { type: 'streaming', text: '' },
    {
      type: 'items',
      items: [{ kind: 'assistant', id: 'n1', turn: 2, text: para(30) }],
    },
  ]);
  await expect(page.locator('[data-id="assistant-n1"]')).toBeVisible();
  await expect.poll(gap).toBeLessThan(4);

  // The reader scrolls up: new content does not pull them down.
  await list.hover();
  await page.mouse.wheel(0, -1500);
  await expect.poll(gap).toBeGreaterThan(400);
  const reading = await list.evaluate((el) => el.scrollTop);
  await emitFromPage(page, [
    {
      type: 'items',
      items: [{ kind: 'assistant', id: 'n2', turn: 2, text: para(10) }],
    },
  ]);
  await expect(page.locator('[data-id="assistant-n2"]')).toBeAttached();
  await page.waitForTimeout(300);
  expect(await list.evaluate((el) => el.scrollTop)).toBe(reading);

  // The first message starts clear of the fixed header, then scrolls behind it.
  await list.evaluate((el) => {
    el.scrollTop = 0;
  });
  const first = page.locator('[data-id="user-u1"]');
  const header = page.locator('[data-id="session-header"]');
  const bar = (await header.boundingBox())!;
  const initial = (await first.boundingBox())!;
  expect(initial.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
  await list.evaluate((el) => {
    el.scrollTop = 48;
  });
  expect((await first.boundingBox())!.y).toBeLessThan(bar.y + bar.height);
  expect((await header.boundingBox())!.y).toBe(bar.y);

  // A small control jumps back to the latest and the view follows again.
  const jump = page.locator('[data-id="chat-jump-latest"]');
  await expect(jump).toBeVisible();
  await jump.click();
  await expect.poll(gap).toBeLessThan(4);
  await expect(jump).toHaveCount(0);
  await emitFromPage(page, [{ type: 'streaming', text: para(20) }]);
  await expect.poll(gap).toBeLessThan(4);
});

test('composer: Enter adds a line, Cmd or Ctrl+Enter sends, and the box grows with the text', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  const input = page.locator('[data-id="composer-input"]');
  await expect(input).toBeVisible();
  await expect(input).toHaveAttribute('placeholder', /to send/);
  const sends = async (): Promise<unknown[]> =>
    (await callsOf(page))
      .filter((c) => c.channel === 'task.call' && c.payload.method === 'send')
      .map((c) => c.payload.payload);

  const h0 = (await input.boundingBox())?.height ?? 0;
  await input.click();
  await page.keyboard.type('first line');
  await page.keyboard.press('Enter');
  await page.keyboard.type('second line');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('fourth line');
  await expect(input).toHaveValue('first line\nsecond line\n\nfourth line');
  expect(await sends()).toEqual([]);
  // Four lines fit without a scrollbar: the box grew.
  const h1 = (await input.boundingBox())?.height ?? 0;
  expect(h1).toBeGreaterThan(h0 + 20);
  expect(await input.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(
    0,
  );
  // Very long text stops growing at a cap and scrolls inside.
  await input.fill(Array.from({ length: 60 }, (_, i) => `l${i}`).join('\n'));
  const h2 = (await input.boundingBox())?.height ?? 0;
  expect(h2).toBeLessThanOrEqual(330);
  expect(await input.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(
    true,
  );

  await input.fill('ship it');
  await input.press('ControlOrMeta+Enter');
  await expect.poll(sends).toEqual([{ text: 'ship it' }]);
  // (This scripted host does not answer send, so the box gets its text back.)
  // Emptied, the box is back to its resting height.
  await input.fill('');
  await expect
    .poll(async () => (await input.boundingBox())?.height ?? 0)
    .toBeLessThanOrEqual(h0 + 1);

  // With the slash menu open, Enter picks the highlighted command.
  await input.fill('/rev');
  await expect(page.locator('[data-id="slash-menu"]')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(input).toHaveValue('/review ');
  expect(await sends()).toHaveLength(1);
});

test('the model chip opens a picker: model, effort and ultracode apply and survive a reload', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  const chip = page.locator('[data-id="composer-model"]');
  await expect(chip).toHaveText('opus');
  await chip.click();
  const picker = page.locator('[data-id="model-picker"]');
  await expect(
    picker.locator('[data-id="model-option-default"]'),
  ).toBeVisible();
  await picker.locator('[data-id="model-option-claude-sonnet-5-5"]').click();
  await expect(chip).toHaveText('claude-sonnet-5-5');
  // Only the levels this model offers.
  await expect(picker.locator('[data-id="effort-high"]')).toBeVisible();
  await expect(picker.locator('[data-id="effort-max"]')).toHaveCount(0);
  await picker.locator('[data-id="effort-high"]').click();
  await expect(chip).toHaveText('claude-sonnet-5-5 · high');
  await picker.locator('[data-id="ultracode-toggle"]').click();
  await expect(chip).toHaveText('claude-sonnet-5-5 · high · Ultracode');
  const sent = (await callsOf(page))
    .filter(
      (c) => c.channel === 'task.call' && c.payload.method === 'setChoice',
    )
    .map((c) => c.payload.payload);
  expect(sent.at(-1)).toEqual({
    model: 'claude-sonnet-5-5',
    effort: 'high',
    ultracode: true,
  });
  // A model without effort levels drops the effort.
  await picker.locator('[data-id="model-option-claude-haiku-5-5"]').click();
  await expect(chip).toHaveText('claude-haiku-5-5 · Ultracode');
  await expect(picker.locator('[data-id="effort-options"]')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.reload();
  await expect(page.locator('[data-id="composer-model"]')).toHaveText(
    'claude-haiku-5-5 · Ultracode',
  );
});

// The composer and the message list share one column: same left and right edge.
async function columnEdges(page: Page): Promise<{
  list: { left: number; right: number };
  composer: { left: number; right: number };
}> {
  return page.evaluate(() => {
    const content = (el: Element) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        left: r.left + parseFloat(cs.paddingLeft),
        right: r.right - parseFloat(cs.paddingRight),
      };
    };
    const list = document.querySelector('[data-id="chat-list"]')!;
    const composer = document.querySelector('[data-id="composer"]')!;
    const r = list.getBoundingClientRect();
    return {
      list: { left: r.left, right: r.right },
      composer: content(composer),
    };
  });
}

async function expectAligned(page: Page): Promise<void> {
  await expect(page.locator('[data-id="chat-list"]')).toBeVisible();
  await expect(page.locator('[data-id="composer"]')).toBeVisible();
  await page.waitForTimeout(300);
  const { list, composer } = await columnEdges(page);
  expect(Math.abs(list.left - composer.left)).toBeLessThanOrEqual(2);
  expect(Math.abs(list.right - composer.right)).toBeLessThanOrEqual(2);
}

test('the composer lines up with the message column in every layout', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await expect(page.locator('[data-id="session-menu-open"]')).toBeVisible();
  await expect(page.locator('[data-id="assets-rail"]')).toHaveCount(0);
  const panel = page.locator('[data-id="session-panel"]');
  if ((await panel.count()) === 0) {
    await page.locator('[data-id="panel-toggle"]').click();
  }
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-id="usage-badge"]')).toBeVisible();
  await expect(page.locator('[data-id="panel-toggle"]')).toHaveCount(0);
  const header = page.locator('[data-id="session-header"]');
  await expect(
    header.locator('[data-id="usage-badge"],[data-id="assets-button"]'),
  ).toHaveCount(0);
  const list = page.locator('[data-id="chat-list"]');
  expect((await list.boundingBox())!.y).toBeLessThanOrEqual(
    (await header.boundingBox())!.y,
  );
  await page.screenshot({ path: 'test-results/align-panel-open.png' });
  await expectAligned(page);
  // The header stays on one line with the session panel open: the title shrinks, nothing wraps.
  const ys = await Promise.all(
    [
      'panel-manage',
      'panel-collapse',
      'session-back',
      'tab-chat',
      'session-menu-open',
    ].map(async (id) => {
      const b = await page.locator(`[data-id="${id}"]`).boundingBox();
      expect(b, id).not.toBeNull();
      return b!.y + b!.height / 2;
    }),
  );
  expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(4);
  // Side panel collapsed.
  await page.locator('[data-id="panel-collapse"]').click();
  await expect(panel).toHaveCount(0);
  await expectAligned(page);
  await page.screenshot({ path: 'test-results/align-panel-closed.png' });
  await page.locator('[data-id="session-menu-open"]').click();
  await page.locator('[data-id="menu-usage"]').click();
  await expect(page.locator('[data-id="usage-details"]')).toBeVisible();
  await page.keyboard.press('Escape');

  // Narrow window: the column fills the width.
  await page.setViewportSize({ width: 640, height: 800 });
  await expect(page.locator('[data-id="assets-rail"]')).toHaveCount(0);
  await expectAligned(page);
});

test('chat text and tool rows remain selectable while the sidebar stays inert', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await page.locator('[data-id="tools-t1-toggle"]').click();
  for (const id of ['assistant-a1', 'user-u1', 'tool-t1', 'session-panel']) {
    const el = page.locator(`[data-id="${id}"]`).first();
    await expect(el).toBeVisible();
    const selectable = await el.evaluate((node) => {
      const w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let n = w.nextNode();
      while (n && !n.textContent?.trim()) n = w.nextNode();
      if (!n) return false;
      return getComputedStyle(n.parentElement!).userSelect !== 'none';
    });
    expect(selectable, id).toBe(id !== 'session-panel');
  }
  // Let the tool expansion finish before measuring a screen coordinate.
  await page.locator('[data-id="assistant-a1"]').scrollIntoViewIfNeeded();
  // Drag across the message, as a reader does.
  const box = (await page.locator('[data-id="assistant-a1"]').boundingBox())!;
  await page.mouse.move(box.x + 2, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 4, box.y + box.height - 4, {
    steps: 8,
  });
  await page.mouse.up();
  const picked = await page.evaluate(() => window.getSelection()?.toString());
  expect(picked).toContain('added a check');
});

test('first send retains the composer and tab positions', async ({ page }) => {
  await installScriptedNative(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('emptySession', '1');
  });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&new=1&tab=chat`);
  const input = page.locator('[data-id="composer-input"]');
  await expect(input).toBeVisible();
  const oldInput = await input.elementHandle();
  const tabs = page.locator('[data-id="tab-chat"]');
  const before = await tabs.boundingBox();
  await emitFromPage(page, [
    { type: 'items', items: [SNAPSHOT.items[0]] },
    { type: 'usage', usage: SNAPSHOT.usage },
  ]);
  await expect(page).not.toHaveURL(/new=1/);
  await expect(page).toHaveURL(/tab=chat/);
  await expect(page.locator('[data-id="usage-badge"]')).toContainText('78%');
  expect(await oldInput?.evaluate((el) => el.isConnected)).toBe(true);
  expect((await tabs.boundingBox())?.x).toBe(before?.x);
});

test('adding files keeps the chat still and Claude suggestions only fill an empty draft', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('emptySession', '1');
  });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  const input = page.locator('[data-id="composer-input"]');
  await expect(input).toBeVisible();
  await expect(page.locator('[data-id="assets-button"]')).toHaveCount(0);
  const before = await input.boundingBox();
  await input.fill('my draft');
  await emitFromPage(page, [
    { type: 'suggestion', text: 'Check the tests' },
    { type: 'items', items: [SNAPSHOT.items[2]] },
  ]);
  await page.locator('[data-id="session-menu-open"]').click();
  await expect(page.locator('[data-id="assets-button"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-id="assets-rail"]')).toHaveCount(0);
  expect((await input.boundingBox())?.x).toBe(before?.x);
  await expect(input).toHaveValue('my draft');
  await input.fill('');
  await expect(input).toHaveAttribute('placeholder', 'Check the tests');
  await input.press('Tab');
  await expect(input).toHaveValue('Check the tests');
  await expect(input).toBeFocused();
});

test('Claude permission menu confirms full access and allows switching back', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await expect(page.locator('[data-id="composer-input"]')).toBeVisible();
  await emitFromPage(page, [
    { type: 'state', state: 'idle' },
    { type: 'meta', model: '', slashCommands: [], claudePermission: 'default' },
  ]);
  const chip = page.locator('[data-id="composer-permissions"]');
  await chip.click();
  await page.locator('[data-id="claude-mode-bypassPermissions"]').click();
  await page.locator('[data-id="claude-access-cancel"]').click();
  await expect(chip).toHaveText('Ask first');
  await chip.click();
  await page.locator('[data-id="claude-mode-bypassPermissions"]').click();
  await page.locator('[data-id="claude-access-yes"]').click();
  await expect(chip).toHaveText('Full access');
  await chip.click();
  await page.locator('[data-id="claude-mode-default"]').click();
  await expect(chip).toHaveText('Ask first');
});

test('explicit artifact links open outside the repo', async ({ page }) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await expect(page.locator('[data-id="assistant-a3"]')).toBeVisible();
  const path = '/Users/admin/Documents/Brick-Volley-Supernova-Mockup.png';
  await emitFromPage(page, [
    {
      type: 'items',
      items: [
        {
          kind: 'assistant',
          id: 'external',
          turn: 1,
          text: `[Open the Supernova design mockup](${path}) [details](../notes%20from%20today) [file][local]\n\n[local]: file:///tmp/output.zip`,
        },
      ],
    },
  ]);
  await expect(
    page.locator('[data-id="file-link-open-/w/notes from today"]'),
  ).toBeVisible();
  await expect(
    page.locator('[data-id="file-link-open-/tmp/output.zip"]'),
  ).toBeVisible();
  await page.locator(`[data-id="file-link-open-${path}"]`).click();
  await expect(page.locator('[data-id="file-preview-popup"]')).toBeVisible();
  await expect(page.locator('[data-id="file-outside-repo"]')).toBeVisible();
});

test('app settings from the panel and session menu update chat without losing a draft', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  const byId = (id: string) => page.locator(`[data-id="${id}"]`);
  const field = byId('composer-input');
  await field.fill('Keep this draft');
  await byId('panel-settings').click();
  await byId('preference-text-17').click();
  await byId('app-settings-close').click();
  await expect(byId('assistant-a3')).toHaveCSS('font-size', '17px');
  await byId('session-menu-open').click();
  await byId('menu-app-settings').click();
  await byId('settings-section-Chat').click();
  await byId('preference-enter-Send').click();
  await page.keyboard.press('Escape');
  await expect(field).toHaveValue('Keep this draft');
  await expect(byId('app-settings')).toHaveCount(0);
  await field.click();
  await field.press('End');
  await field.press('Shift+Enter');
  await expect(field).toHaveValue('Keep this draft\n');
  await field.press('Enter');
  await expect
    .poll(async () =>
      (await callsOf(page))
        .filter((c) => c.channel === 'task.call' && c.payload.method === 'send')
        .map((c) => c.payload.payload),
    )
    .toEqual([{ text: 'Keep this draft' }]);
});

test('the rounded session indicator follows selection and honors reduced motion', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.emulateMedia({
    reducedMotion: 'no-preference',
    colorScheme: 'light',
  });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  const tabs = page.locator('[data-id="session-tabs"]');
  const track = tabs.locator('.gt-pill');
  const chat = tabs.getByRole('tab', { name: 'Chat' });
  const code = tabs.getByRole('tab', { name: 'Code' });
  await expect(chat).toBeVisible();
  await expect(tabs).toHaveCSS('background-color', 'rgb(243, 238, 230)');
  await expect(tabs).toHaveCSS('border-radius', '8px');
  await expect(tabs).toHaveCSS('box-shadow', /inset/);
  await expect(tabs).toHaveCSS('overflow', 'clip');
  await expect(track.locator('span')).toHaveCSS('box-shadow', /0px 3px 6px/);
  await expect(track).toHaveCSS('transition-property', 'transform');
  await expect(track.locator('span')).toHaveCSS('border-radius', '8px');
  await expect(track.locator('span')).toHaveCSS(
    'background-color',
    'rgb(147, 29, 53)',
  );
  await code.click();
  await expect(track.locator('span')).toHaveCSS('animation-name', 'gt-flow');
  await expect
    .poll(async () =>
      Math.abs((await track.boundingBox())!.x - (await code.boundingBox())!.x),
    )
    .toBeLessThan(1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await code.press('ArrowLeft');
  await expect(track).toHaveCSS('transition-property', 'none');
  await expect(track.locator('span')).toHaveCSS('animation-name', 'none');
  expect((await track.boundingBox())!.x).toBeCloseTo(
    (await chat.boundingBox())!.x,
    0,
  );
});

test('rich assistant previews require no external requests', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await expect(page.locator('[data-id="assistant-a2"]')).toBeVisible();
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith('https://example.org/'))
      sent.push(request.url());
  });
  await emitFromPage(page, [
    {
      type: 'items',
      items: [
        {
          kind: 'assistant',
          id: 'rich',
          turn: 2,
          text: '[Guide](https://example.org/guide)\n\n![Sample](https://example.org/image.png)\n\n$y=x^2$ and \\(a_i\\) with $$z$$.\n\n$`x_i`$\n\n```katex\n\\frac{1}{2}\n```\n\n```mermaid\nflowchart TD\nGame --> Engine[Engine 3.2]\nGame --> UI[UI 1.4]\nEngine --> Text[Text 2.4.9]\nUI --> Text\nstyle Text fill:#287a45,color:#fff\n```\n\n```dot\ndigraph { A -> B }\n```\n\n```svg\n<svg width="50" height="50" onload="window.injected=true"><image href="https://example.org/unwanted.png"/><circle r="12"/></svg>\n```\n\n```mermaid\nnot-a-diagram\n```',
        },
      ],
    },
  ]);
  const md = page.locator('[data-id="assistant-rich"]');
  await expect(md.getByRole('link', { name: 'Guide' })).toBeVisible();
  await expect(md.locator('[data-id="preview-shared-image"]')).toBeVisible();
  await expect(md.locator('math')).toHaveCount(5);
  await expect(md.locator('math[display="block"]')).toHaveCount(2);
  for (const name of ['Mermaid', 'Graphviz', 'SVG']) {
    const img = md.getByRole('img', { name: name + ' diagram' });
    await expect(img).toBeVisible();
    await expect
      .poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBeGreaterThan(0);
  }
  await expect(md.locator('svg[onload]')).toHaveCount(0);
  await expect(md.locator('pre')).toHaveText('not-a-diagram');
  const formula = md.locator('[data-id="math-preview"]');
  await formula.click();
  await expect(md).toContainText('\\frac{1}{2}');
  await formula.click();
  await expect(md.locator('math')).toHaveCount(5);
  const toggle = md.locator('[data-id="diagram-preview"]').first();
  await toggle.click();
  await expect(md).toContainText('Game --> Engine');
  await toggle.click();
  await expect(md.locator('img[alt="Mermaid diagram"]')).toBeVisible();
  expect(sent).toEqual([]);
});

test('chat search reads clipped messages and older pages and navigates matches', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.addInitScript(() =>
    sessionStorage.setItem(
      'choice',
      JSON.stringify({
        earlier: true,
        pending: [],
        state: 'idle',
        items: [
          {
            id: 'trimmed',
            kind: 'assistant',
            turn: 3,
            text: 'Latest…',
            clipped: true,
          },
        ],
      }),
    ),
  );
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await page.locator('[data-id="search-chat"]').click();
  await page.getByPlaceholder('Search chat history').fill('searchword');
  await expect(page.getByText('1 of 2', { exact: true })).toBeVisible();
  const excerpt = page.locator('[data-id="search-excerpt"]');
  await expect(excerpt).toContainText('Latest searchword');
  await page.locator('[data-id="search-next"]').click();
  await expect(excerpt).toContainText('First SEARCHWORD');
  await page.locator('[data-id="search-prev"]').click();
  await expect(excerpt).toContainText('Latest searchword');
  await page.locator('[data-id="search-clear"]').click();
  await expect(page.getByText('Other conversation')).toBeVisible();
});

test('a pinned reply stays still when an older virtual row changes height', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.addInitScript(() => {
    sessionStorage.setItem(
      'choice',
      JSON.stringify({
        pending: [],
        state: 'idle',
        items: Array.from({ length: 180 }, (_, i) => ({
          id: 'history-' + i,
          kind: 'assistant',
          turn: 2,
          text: 'Message ' + i,
        })),
      }),
    );
  });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  // Wait for the fixture's late delivery and its smooth follow to finish.
  const latest = page.locator('[data-id="assistant-a2"]');
  await expect(latest).toBeInViewport();
  const list = page.locator('[data-id="chat-list"]');
  await expect
    .poll(() =>
      list.evaluate((el) =>
        Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop),
      ),
    )
    .toBeLessThan(1);
  const movement = await latest.evaluate(async (reply) => {
    const list = reply.closest<HTMLElement>('[data-id="chat-list"]')!;
    const frame = () => new Promise(requestAnimationFrame);
    await frame();
    const top = list.getBoundingClientRect().top;
    const row = [...list.querySelectorAll<HTMLElement>('[data-index]')]
      .reverse()
      .find((el) => el.getBoundingClientRect().bottom < top - 100);
    if (!row) throw new Error('Expected an overscan row above the viewport');
    const y = reply.getBoundingClientRect().top;
    const start = row.offsetHeight;
    let peak = 0;
    let growth = 0;
    // Model delayed layout of offscreen activity, including a transient resize.
    for (const padding of ['80px', '']) {
      row.style.paddingBottom = padding;
      for (let i = 0; i < 12; i++) {
        await frame();
        peak = Math.max(peak, Math.abs(reply.getBoundingClientRect().top - y));
        growth = Math.max(growth, row.offsetHeight - start);
      }
    }
    return { peak, growth, restored: row.offsetHeight - start };
  });
  expect(movement.growth).toBeGreaterThanOrEqual(79);
  expect(Math.abs(movement.restored)).toBeLessThanOrEqual(1);
  expect(movement.peak).toBeLessThanOrEqual(1);
});

test('virtual chat loads another page on upward scroll and keeps the reading position', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.addInitScript(() =>
    sessionStorage.setItem(
      'choice',
      JSON.stringify({
        earlier: true,
        pending: [],
        state: 'idle',
        items: Array.from({ length: 250 }, (_, i) => ({
          id: 'recent-' + i,
          kind: 'assistant',
          turn: 2,
          text: 'Recent ' + i,
        })),
      }),
    ),
  );
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  const list = page.locator('[data-id="chat-list"]');
  await expect(
    page.locator('[data-id="assistant-recent-249"]'),
  ).toBeInViewport();
  expect(await list.locator('[data-index]').count()).toBeLessThan(80);
  await list.evaluate((el) => {
    el.scrollTop = 50;
  });
  await expect(page.locator('[data-id="live-earlier"]')).toHaveCount(0);
  await expect(page.locator('[data-id="assistant-recent-0"]')).toBeInViewport();
  await list.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(page.locator('[data-id="assistant-older-0"]')).toBeInViewport();
});

test('GitHub documents open locally without an extra link and explicit URLs stay clickable', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await expect(page.locator('[data-id="assistant-a3"]')).toBeVisible();
  const url = 'https://github.com/example/overhaul/blob/main/docs/plan.md';
  await emitFromPage(page, [
    {
      type: 'items',
      items: [
        {
          kind: 'assistant',
          id: 'linked',
          turn: 1,
          text: '[Migration plan](' + url + ') and <' + url + '>',
        },
      ],
    },
  ]);
  const link = page.getByRole('link', { name: 'Migration plan' });
  await expect(link).toHaveAttribute(
    'data-local-file',
    '/w/overhaul/docs/plan.md',
  );
  await expect(link).toHaveAttribute('href', url);
  const message = page.locator('[data-id="assistant-linked"]');
  await expect(message.getByRole('link')).toHaveCount(2);
  const explicit = message.getByRole('link', { name: url, exact: true });
  await expect(explicit).toHaveAttribute('href', url);
  await expect(explicit).toHaveAttribute('target', '_blank');
  await link.hover();
  await expect(link).toHaveAttribute(
    'title',
    /Open local file.*plan.md\nhttps:\/\/github.com/,
  );
  await link.click();
  await expect(page.locator('[data-id="file-preview-popup"]')).toBeVisible();
});

test('clicking a document while checkout lookup is pending waits for the local file', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await expect(page.locator('[data-id="assistant-a3"]')).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('holdCheckout', 'true'));
  await emitFromPage(page, [
    {
      type: 'items',
      items: [
        {
          kind: 'assistant',
          id: 'pending-doc',
          turn: 1,
          text: '| File |\n|---|\n| [plan.md](https://github.com/example/overhaul/blob/ab12cde/docs/plan.md) |',
        },
      ],
    },
  ]);
  const link = page.getByRole('link', { name: 'plan.md' });
  await expect(link).toHaveAttribute('aria-busy', 'true');
  await link.click();
  await page.evaluate(() => window.dispatchEvent(new Event('checkoutReady')));
  await expect(page.locator('[data-id="file-preview-popup"]')).toBeVisible();
  expect(page.context().pages()).toHaveLength(1);
});

test('brief idle gaps keep the working indicator and never move history', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 580 });
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  // Wait for the scripted follow-up so only the status changes below.
  const last = page.locator('[data-id="assistant-a2"]');
  await expect(last).toBeVisible();
  await emitFromPage(page, [{ type: 'pending', pending: [] }]);
  const indicator = page.locator('[data-id="working-indicator"]');
  const state = (value: string) =>
    emitFromPage(page, [{ type: 'state', state: value }]);
  await expect
    .poll(async () =>
      page
        .locator('[data-id="chat-list"]')
        .evaluate(
          (el) =>
            el.scrollTop > 0 &&
            el.scrollHeight - el.scrollTop - el.clientHeight < 3,
        ),
    )
    .toBe(true);
  const y = (await last.boundingBox())!.y;
  await state('running');
  await expect(indicator).toBeVisible();
  await expect(
    page.locator('[data-id="composer"] [data-id="working-indicator"]'),
  ).toBeVisible();
  expect((await last.boundingBox())!.y).toBeCloseTo(y, 0);
  const original = await indicator.elementHandle();
  await state('idle');
  await page.waitForTimeout(120);
  await state('running');
  expect(await original!.evaluate((el) => el.isConnected)).toBe(true);
  await state('idle');
  await expect(indicator).toHaveCount(0);
  expect((await last.boundingBox())!.y).toBeCloseTo(y, 0);
});

test('long drafts keep the final line and send button visible in a short session pane', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1342, height: 1084 });
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  const input = page.locator('[data-id="composer-input"]');
  await expect(input).toBeVisible();
  // Studio reserves space for its own title bar.
  await page.evaluate(() =>
    document.documentElement.style.setProperty('--safe-area-inset-top', '68px'),
  );
  const gap = () =>
    input.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await input.fill('draft line\n'.repeat(29) + 'last line');
  await input.press('Enter');
  await expect.poll(gap).toBeLessThanOrEqual(1);
  const send = page.locator('[data-id="composer-send"]');
  for (const size of [
    { width: 800, height: 450 },
    { width: 440, height: 360 },
  ]) {
    await page.setViewportSize(size);
    await expect(send).toBeInViewport({ ratio: 1 });
    await expect.poll(gap).toBeLessThanOrEqual(1);
    await input.press('z');
    await expect.poll(gap).toBeLessThanOrEqual(1);
  }
  // Typing near the top of a long draft must not jump to the last line.
  await input.evaluate((el: HTMLTextAreaElement) => {
    el.setSelectionRange(0, 0);
    el.scrollTop = 0;
  });
  await input.press('a');
  expect(await input.evaluate((el) => el.scrollTop)).toBe(0);
});
test('streaming chat commits whole table rows and flushes the final unterminated row', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await expect(page.locator('[data-id="assistant-a2"]')).toBeVisible();
  const md = page.locator('[data-id="streaming-text"]');
  const prefix = 'Results\n\n| Name | Count |\n| --- | ---: |\n| First | 1 |\n';
  const send = async (tail: string) => {
    await emitFromPage(page, [{ type: 'streaming', text: prefix + tail }]);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              resolve();
            }),
          );
        }),
    );
  };
  await send('');
  const rows = md.locator('tbody tr');
  await expect(rows).toHaveCount(1);
  const bounds = () =>
    md
      .locator('table, th')
      .evaluateAll((nodes) =>
        nodes.map((n) => [n.clientWidth, n.clientHeight]),
      );
  const initial = await bounds();
  const name = 'A much longer item name';
  for (const tail of [
    '|',
    '| A much',
    '| ' + name + ' |',
    '| ' + name + ' | 10',
  ]) {
    await send(tail);
    expect(await rows.count()).toBe(1);
    expect(await bounds()).toEqual(initial);
  }
  const complete = '| ' + name + ' | 100 |';
  await send(complete);
  await expect(rows).toHaveCount(2);
  const end = complete + '\n| Final | 3';
  await send(end);
  expect(await rows.count()).toBe(2);
  await emitFromPage(page, [
    { type: 'streaming', text: '' },
    {
      type: 'items',
      items: [
        { kind: 'assistant', id: 'table-answer', turn: 2, text: prefix + end },
      ],
    },
  ]);
  const final = page.locator('[data-id="assistant-table-answer"] tbody tr');
  await expect(final).toHaveCount(3);
  await expect(final.last().locator('td')).toHaveText(['Final', '3']);
});

test('adaptive Mermaid respects natural size, theme, layout controls and zoom', async ({
  page,
  browserName,
}) => {
  await installScriptedNative(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await expect(page.locator('[data-id="assistant-a2"]')).toBeVisible();
  const source =
    'flowchart LR\nA[Model]-->B[Rigging]-->C[Geometry]-->D[Materials]-->E[Textures]-->F[Export]';
  await emitFromPage(page, [
    {
      type: 'items',
      items: [
        {
          kind: 'assistant',
          turn: 2,
          id: 'adaptive',
          text: '~~~mermaid\n' + source + '\n~~~',
        },
      ],
    },
  ]);
  const md = page.locator('[data-id="assistant-adaptive"]');
  const image = md.locator('img');
  await expect(image).toBeVisible();
  const size = () =>
    image.evaluate((img: HTMLImageElement) => [
      img.width,
      img.height,
      img.naturalWidth,
      img.naturalHeight,
    ]);
  await expect
    .poll(async () => {
      const [w, h] = await size();
      return w < h;
    })
    .toBe(true);
  const [w, h, nw, nh] = await size();
  expect(w).toBeLessThanOrEqual(nw);
  expect(h).toBeLessThanOrEqual(nh);
  expect(h).toBeLessThanOrEqual(507);
  await expect(image).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.evaluate(() => {
    localStorage.setItem('ugly-code:preference:theme', 'Dark');
    window.dispatchEvent(new StorageEvent('storage'));
  });
  await expect
    .poll(async () =>
      decodeURIComponent((await image.getAttribute('src')) ?? ''),
    )
    .toContain('#462c32');
  await image.click();
  const dialog = page.locator('[data-id="media-popup"]');
  await expect(dialog).toBeVisible();
  const large = dialog.locator('[data-id="media-zoom"]');
  await dialog.getByText('Original', { exact: true }).click();
  const horizontal = () =>
    large.evaluate(
      (el: HTMLImageElement) => el.naturalWidth > el.naturalHeight,
    );
  await expect.poll(horizontal).toBe(true);
  await dialog.getByText('Vertical', { exact: true }).click();
  await expect.poll(horizontal).toBe(false);
  if (browserName === 'chromium') {
    const area = dialog.locator('[data-id="image-viewport"]');
    const box = (await area.boundingBox())!;
    const touch = await page.context().newCDPSession(page);
    const points = (span: number) =>
      [-1, 1].map((sign, id) => ({
        id,
        x: box.x + box.width / 2 + sign * span,
        y: box.y + box.height / 2,
      }));
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: points(30),
    });
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: points(60),
    });
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await expect(dialog.getByRole('slider')).toHaveValue('200');
    await dialog.getByRole('button', { name: 'Fit image' }).click();
  }
  await dialog.getByRole('button', { name: 'Zoom in' }).click();
  await expect(dialog.getByRole('slider')).toHaveValue('125');
  await dialog.getByRole('button', { name: 'Fit image' }).click();
  await expect(dialog.getByRole('slider')).toHaveValue('100');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await md.locator('[data-id="diagram-preview"]').click();
  await expect(md.locator('pre')).toHaveText(source);
});

test('desktop keeps the sidebar until chat has less than 200px', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.setViewportSize({ width: 800, height: 860 });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  const id = (key: string) => page.locator(`[data-id="${key}"]`).first();
  await expect(id('composer-input')).toBeVisible();
  for (const width of [800, 640, 520, 460, 459, 800]) {
    await page.setViewportSize({ width, height: 860 });
    await expect(id('session-panel')).toBeVisible({ visible: width >= 460 });
    await expect(id('session-page')).toHaveCSS(
      'width',
      String(width >= 460 ? width - 260 : width) + 'px',
    );
    if (width === 460)
      await expect(id('composer-input')).toHaveAttribute(
        'placeholder',
        'Message Claude',
      );
    if (width === 460 || width === 800)
      await page.screenshot({
        path: test.info().outputPath('split-' + String(width) + '.png'),
        animations: 'disabled',
      });
    const pane = (await id('session-page').boundingBox())!;
    const tabs = (await id('session-tabs').boundingBox())!;
    expect(tabs.width).toBeLessThanOrEqual(240);
    expect(
      Math.abs(tabs.x + tabs.width / 2 - pane.x - pane.width / 2),
    ).toBeLessThan(2);
    for (const key of [
      'tab-chat',
      'tab-code',
      'session-menu-open',
      'composer-input',
      'composer-send',
      'composer-attach',
    ]) {
      const box = (await id(key).boundingBox())!;
      expect(box.x, key).toBeGreaterThanOrEqual(pane.x);
      expect(box.x + box.width, key).toBeLessThanOrEqual(width + 1);
    }
  }
  await id('panel-collapse').click();
  await expect(id('session-panel')).toHaveCount(0);
  await page.setViewportSize({ width: 459, height: 860 });
  await expect(id('navigation-menu')).toBeVisible();
  await page.setViewportSize({ width: 800, height: 860 });
  await expect(id('panel-toggle')).toBeVisible();
  await id('panel-toggle').click();
  await expect(id('session-panel')).toBeVisible();
});

test('Claude usage remains visible without a weekly limit event', async ({
  page,
}) => {
  await installScriptedNative(page, { fiveHourPct: 23, costUsd: 1.25 });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  const badge = page.locator('[data-id="usage-badge"]');
  await expect(badge).toContainText('23% of 5-hour');
  await badge.click();
  await expect(page.locator('[data-id="usage-5-hour"]')).toHaveText('23%');
  await expect(page.locator('[data-id="usage-session-cost"]')).toHaveText(
    '$1.2500',
  );
});

test('Claude offers an explicit interrupt for the first queued message', async ({
  page,
}) => {
  await installScriptedNative(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('answered', '1');
    sessionStorage.setItem(
      'choice',
      JSON.stringify({ queued: ['first', 'second'], steerToken: 'run1' }),
    );
  });
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  const first = page.locator('[data-id="queue-send-0"]');
  await expect(first).toHaveText('Interrupt & send');
  await expect(page.locator('[data-id="queue-send-1"]')).toHaveCount(0);
  await first.click();
  await expect
    .poll(async () =>
      (await callsOf(page))
        .filter(
          (c) =>
            c.channel === 'task.call' && c.payload.method === 'steerQueued',
        )
        .map((c) => c.payload.payload),
    )
    .toEqual([{ index: 0, token: 'run1' }]);
  await expect(page.locator('[data-id="queue-receipt"]')).toContainText(
    'Interrupt requested',
  );
});
