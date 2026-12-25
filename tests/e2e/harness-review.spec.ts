import { expect, test, type Page } from '@playwright/test';
import { expectSessionLayout } from './helpers/sessionLayout';
import { setDevice } from 'ugly-app/playwright';

// The desktop @ai flow end to end against a scripted UglyNative: insert from a turn diff,
// the tray and send sheet filling the composer, and the outcome cards. The plan revision
// with a quote is covered in harness-session.spec.ts ("ExitPlanMode shows the whole plan").
// Nothing here reaches a real model: the index task and the session proxy are both mocks.
const SID = 's1';
const CWD = '/w/app';
const TASK = `harness:claude:${SID}`;

const base = {
  repo: CWD,
  endLine: 0,
  opener: '//',
  insertedHere: false,
  inSessionChange: false,
};
// 1: mine and uncommitted. 2: committed by me but added by the agent. 3: someone else's.
const C1 = {
  ...base,
  absPath: `${CWD}/server/rooms.ts`,
  relPath: 'server/rooms.ts',
  line: 44,
  endLine: 44,
  body: 'Why a Map here and not the DB? Is this safe with two servers?',
  rawLines: [
    '// @ai Why a Map here and not the DB? Is this safe with two servers?',
  ],
  origin: { kind: 'uncommitted' },
  byAgent: false,
};
const C2 = {
  ...base,
  absPath: `${CWD}/client/Chat.tsx`,
  relPath: 'client/Chat.tsx',
  line: 12,
  endLine: 12,
  body: 'make the socket a hook',
  rawLines: ['// @ai make the socket a hook'],
  origin: { kind: 'committed', author: 'Me', at: 1, mine: true },
  byAgent: true,
};
const C3 = {
  ...base,
  absPath: `${CWD}/README.md`,
  relPath: 'README.md',
  opener: '<!--',
  line: 5,
  endLine: 5,
  body: 'add setup steps for Windows',
  rawLines: ['<!-- @ai add setup steps for Windows -->'],
  origin: { kind: 'committed', author: 'Ada', at: 1, mine: false },
  byAgent: false,
};

const FENCE = '```';
// The spec's message template (design spec, "The message"), written out here on purpose:
// the test must not import the builder it checks.
const INSTRUCTIONS = [
  'How to handle them:',
  '- A request: make the change, then delete the comment.',
  '- A question: answer it in your reply, then delete the comment. Change code only if',
  '  the answer shows a bug I would want fixed, and say so.',
  '- If you think it should not be done: leave the comment and the code as they are,',
  '  and say why.',
  '- If you need a decision from me: leave the comment and ask.',
  '- Only touch the @ai comments listed here; leave any others. Do not commit unless a',
  '  comment asks you to.',
  '- End your reply with this block, one entry per number:',
  `${FENCE}ai-comments`,
  '[{"n":1,"status":"answered","reply":"..."},{"n":2,"status":"done","reply":"..."}]',
  FENCE,
  'status is one of: done, answered, declined, needs_you. reply is one or two',
  'sentences: what you changed, your answer, why not, or your question.',
].join('\n');

function message(list: string[]): string {
  return [
    'Please handle these @ai comments. Each one is a request or a question from me,',
    'written as a code comment about the code right below it.',
    '',
    list.join('\n'),
    '',
    INSTRUCTIONS,
  ].join('\n');
}
const REF1 =
  '1. server/rooms.ts:44 "Why a Map here and not the DB? Is this safe with two servers?"';
const REF2 = '2. client/Chat.tsx:12 "make the socket a hook"';

// dedupe.ts as it is on disk: the two added lines sit at 11 and 12.
const FILE = [
  ...Array.from({ length: 9 }, (_, i) => `// filler ${i + 1}`),
  '  const seen = new Set();',
  '  const byPhone = leads.filter((l) => !seen.has(l.phone));',
  '  return byPhone;',
  '}',
  '',
].join('\n');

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
  '',
].join('\n');

const SNAPSHOT = {
  sessionId: SID,
  cwd: CWD,
  harness: 'claude',
  state: 'idle',
  items: [
    { kind: 'user', id: 'u1', turn: 1, text: 'Dedupe by phone.' },
    { kind: 'assistant', id: 'a1', turn: 1, text: 'Done.' },
    {
      kind: 'turnEnd',
      id: 'e1',
      turn: 1,
      summary: 'leads are matched by phone.',
      paths: ['server/leads/dedupe.ts'],
    },
  ],
  pending: [],
  streamingText: '',
  usage: {},
  slashCommands: [],
  model: 'opus',
  turn: 1,
  queued: [],
};

async function install(page: Page, comments: unknown[]): Promise<void> {
  await page.addInitScript(
    ([snapshot, taskId, scan, diffText, fileText]) => {
      const w = window as unknown as Record<string, unknown>;
      w['__AUTH_TOKEN__'] =
        'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
      const calls: { channel: string; payload: unknown }[] = [];
      w['__nativeCalls'] = calls;
      w['__scan'] = scan;
      const subs = new Map<string, ((d: unknown) => void)[]>();
      w['__emit'] = (e: unknown): void => {
        for (const cb of subs.get(`task.event:${taskId}`) ?? [])
          cb({ event: 'proxy', data: e });
      };
      const started = (): { id: string; status: string; entry: string }[] => {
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
          payload: { id?: string; method?: string; path?: string },
        ) => {
          calls.push({ channel, payload });
          // No harness-lsp task in this canned host: its calls fail, as on an older Studio.
          if (channel === 'task.call' && payload.id === 'harness-lsp')
            return Promise.reject(new Error('unknown task: harness-lsp'));
          if (
            channel === 'cli.status' &&
            (payload as { cli?: string }).cli === 'codex'
          )
            return Promise.resolve({ path: '/opt/codex/bin/codex' });
          // Another session in the repo, run by Codex (the send sheet's Codex target).
          if (channel === 'task.call' && payload.id === 'harness:codex:x1') {
            if (payload.method === 'status')
              return Promise.resolve({ state: 'idle', pending: 0 });
            if (payload.method === 'ping') return Promise.resolve({ ok: true });
            if (payload.method === 'attach')
              return Promise.resolve({
                ...snapshot,
                sessionId: 'x1',
                harness: 'codex',
                model: 'gpt-5.5',
                items: [],
                turn: 0,
              });
          }
          if (channel === 'permissions.query')
            return Promise.resolve({
              granted: {
                fs: 'granted',
                process: 'granted',
                terminal: 'granted',
              },
            });
          if (channel === 'fs.readFileBytes')
            return Promise.resolve({ data: fileText });
          if (channel === 'fs.realpath')
            return Promise.resolve({ path: payload.path });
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
            sessionStorage.setItem(
              'tasks',
              JSON.stringify([
                ...started().filter((t) => t.id !== p.id),
                { id: p.id, status: 'running', entry: p.entry, kind: p.kind },
              ]),
            );
            return Promise.resolve({ id: p.id });
          }
          if (channel === 'task.call' && payload.id === taskId) {
            if (payload.method === 'status')
              return Promise.resolve({ state: 'idle', pending: 0 });
            if (payload.method === 'ping') return Promise.resolve({ ok: true });
            if (payload.method === 'attach') return Promise.resolve(snapshot);
            if (payload.method === 'send') return Promise.resolve({ ok: true });
          }
          if (channel === 'task.call' && payload.id === 'harness-index') {
            switch (payload.method) {
              case 'aiScan':
                return Promise.resolve({
                  comments: w['__scan'],
                  truncated: false,
                  timedOut: false,
                  scannedAt: 0,
                  errors: [],
                });
              case 'aiInsert':
                return Promise.resolve({ ok: true, line: 11 });
              case 'turns':
                return Promise.resolve([1]);
              case 'diff':
                return Promise.resolve({ diff: diffText });
              case 'repos':
                return Promise.resolve({ kind: 'single', root: '/w/app' });
              case 'listFavorites':
                return Promise.resolve({ ids: [] });
              case 'listSeen':
              case 'markSeen':
                return Promise.resolve({ since: 0, seen: {} });
              case 'list':
                return Promise.resolve([
                  {
                    sessionId: 'x1',
                    harness: 'codex',
                    title: 'Port the socket',
                    cwd: '/w/app',
                    lastActive: 2,
                    diskBytes: 1,
                    status: 'not_running',
                  },
                ]);
              default:
                return Promise.resolve([]);
            }
          }
          return Promise.resolve(undefined);
        },
      };
    },
    [SNAPSHOT, TASK, comments, DIFF, FILE] as const,
  );
}

function indexCalls(page: Page, method: string): Promise<unknown[]> {
  return page.evaluate(
    (m) =>
      (
        (window as unknown as { __nativeCalls: { payload: unknown }[] })
          .__nativeCalls as { channel: string; payload: unknown }[]
      )
        .filter(
          (c) =>
            c.channel === 'task.call' &&
            (c.payload as { method?: string }).method === m,
        )
        .map((c) => (c.payload as { payload?: unknown }).payload),
    method,
  );
}

function open(page: Page): Promise<unknown> {
  return page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
}

test('insert from a turn diff', async ({ page }) => {
  await install(page, []);
  await open(page);
  await page.locator('[data-id="review-turn-1"]').click();
  await expect(page.locator('[data-id="changes-view"]')).toBeVisible();
  const adds = page.locator('[data-id="diff-line-add"]');
  await expect(adds).toHaveCount(2);
  await adds.nth(0).hover();
  const from = await adds
    .nth(0)
    .locator('[data-id="diff-ai-add"]')
    .boundingBox();
  const to = await adds.nth(1).boundingBox();
  if (!from || !to) throw new Error('diff rows have no box');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 200, to.y + to.height / 2, { steps: 6 });
  await page.mouse.up();
  await page.locator('[data-id="ai-input"]').fill('make this a hook');
  await page.locator('[data-id="ai-input"]').press('Enter');
  await expect(page.locator('[data-id="ai-input-box"]')).toHaveCount(0);
  const inserts = await indexCalls(page, 'aiInsert');
  expect(inserts).toHaveLength(1);
  expect(inserts[0]).toMatchObject({
    path: `${CWD}/server/leads/dedupe.ts`,
    beforeLine: 11,
    expectLine: '  const byPhone = leads.filter((l) => !seen.has(l.phone));',
    rangeLines: 2,
    text: 'make this a hook',
  });
  await expectSessionLayout(page);
});

async function trayAndSheet(page: Page, phone: boolean): Promise<void> {
  await install(page, [C1, C2, C3]);
  await open(page);
  if (phone) {
    await expect(page.locator('[data-id="session-menu-open"]')).toBeVisible();
    await setDevice(page, 'ios');
  }
  await page.locator('[data-id="session-menu-open"]').click();
  await page.locator('[data-id="menu-ai-comments"]').click();
  await expect(page.locator('[data-id="ai-tray"]')).toContainText(
    '@ai comments (3)',
  );
  await page.locator('[data-id="ai-send"]').click();
  const tick = (id: string) => page.locator(`[data-id="ai-tick-${id}"]`);
  await expect(tick('server/rooms.ts:44')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(tick('client/Chat.tsx:12')).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(tick('README.md:5')).toHaveAttribute('aria-pressed', 'false');
  await expect(
    page.locator('[data-id="ai-send-row-client/Chat.tsx:12"]'),
  ).toContainText('Added by the agent');
  await expect(
    page.locator('[data-id="ai-send-row-README.md:5"]'),
  ).toContainText('Written by others');
  await tick('client/Chat.tsx:12').click();
  await expect(tick('client/Chat.tsx:12')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
}

test('tray and send sheet fill the composer byte for byte', async ({
  page,
}) => {
  await trayAndSheet(page, false);
  await page.locator('[data-id="ai-put"]').click();
  await expect(page.locator('[data-id="ai-send-sheet"]')).toHaveCount(0);
  await expect(page.locator('[data-id="composer-input"]')).toHaveValue(
    message([REF1, REF2]),
  );
  await expectSessionLayout(page);
});

test('tray and send sheet fill the composer on a phone', async ({ page }) => {
  await trayAndSheet(page, true);
  await page.locator('[data-id="ai-put"]').click();
  await expect(page.locator('[data-id="ai-send-sheet"]')).toHaveCount(0);
  await expect(page.locator('[data-id="composer-input"]')).toHaveValue(
    message([REF1, REF2]),
  );
  await expectSessionLayout(page);
});

test('a Codex session in the repo is a target and gets the message in its composer', async ({
  page,
}) => {
  await trayAndSheet(page, false);
  const target = page.locator('[data-id="ai-target-x1"]');
  await expect(target).toHaveText('Port the socket · Codex');
  await target.click();
  await page.locator('[data-id="ai-put"]').click();
  await expect(page).toHaveURL(/\/s\/x1\?.*h=codex/);
  // The session page keeps the one it came from mounted; the Codex one has its own composer.
  const codexComposer = page.locator(
    '[data-id="composer-input"][aria-label="Message Codex"]',
  );
  await expect(codexComposer).toBeVisible();
  await expect(codexComposer).toHaveValue(message([REF1, REF2]));
});

test('append keeps a half-written message', async ({ page }) => {
  await install(page, [C1, C2, C3]);
  await open(page);
  await page.locator('[data-id="composer-input"]').fill('hello');
  await page.locator('[data-id="session-menu-open"]').click();
  await page.locator('[data-id="menu-ai-comments"]').click();
  await expect(page.locator('[data-id="ai-tray"]')).toContainText(
    '@ai comments (3)',
  );
  await page.locator('[data-id="ai-send"]').click();
  await page.locator('[data-id="ai-put"]').click();
  await expect(page.locator('[data-id="ai-send-sheet"]')).toHaveCount(0);
  await expect(page.locator('[data-id="composer-input"]')).toHaveValue(
    `hello\n\n${message([REF1])}`,
  );
  await expectSessionLayout(page);
});

function emit(page: Page, events: unknown[]): Promise<void> {
  return page.evaluate((evs) => {
    const e = (window as unknown as { __emit: (x: unknown) => void }).__emit;
    for (const ev of evs) e(ev);
  }, events);
}

// The user sends the message (here: the proxy echoes it), the agent replies, the turn ends.
async function round(
  page: Page,
  reply: string,
  stillThere: unknown[],
): Promise<void> {
  await install(page, [C1, C2]);
  await open(page);
  await expect(page.locator('[data-id="turn-end-1"]')).toBeVisible();
  await page.evaluate((s) => {
    (window as unknown as { __scan: unknown }).__scan = s;
  }, stillThere);
  await emit(page, [
    {
      type: 'items',
      items: [
        { kind: 'user', id: 'u2', turn: 2, text: message([REF1, REF2]) },
        { kind: 'assistant', id: 'a2', turn: 2, text: reply },
        {
          kind: 'turnEnd',
          id: 'e2',
          turn: 2,
          summary: 'handled the comments.',
          paths: [],
        },
      ],
    },
  ]);
}

test('outcomes with a block', async ({ page }) => {
  const block = `${FENCE}ai-comments\n${JSON.stringify([
    { n: 1, status: 'done', reply: 'Moved it to the DB.' },
    { n: 2, status: 'needs_you', reply: 'Which hook name do you want?' },
  ])}\n${FENCE}`;
  await round(page, `I looked at both.\n\n${block}`, [C1]);
  await expect(page.locator('[data-id="ai-sent-u2"]')).toBeVisible();
  const one = page.locator('[data-id="ai-outcome-1"]');
  await expect(page.locator('[data-id="ai-outcome-pill-1"]')).toHaveText(
    'Done',
  );
  await expect(one).toContainText('Still in the file');
  const two = page.locator('[data-id="ai-outcome-2"]');
  await expect(page.locator('[data-id="ai-outcome-pill-2"]')).toHaveText(
    'Needs you',
  );
  await expect(two).toContainText('Which hook name do you want?');
  await expect(page.locator('[data-id="turn-ai-summary-2"]')).toContainText(
    '1 done, 1 needs you',
  );
  await expect(page.locator('[data-id^="ai-outcome-nosummary-"]')).toHaveCount(
    0,
  );
  expect(await page.locator('body').innerText()).not.toContain(
    `${FENCE}ai-comments`,
  );
  await expectSessionLayout(page);
});

test('outcomes without a block', async ({ page }) => {
  await round(page, 'I handled the first one and left the second.', [C1]);
  await expect(page.locator('[data-id="ai-outcome-nosummary-u2"]')).toHaveText(
    'The reply had no summary block; read it above',
  );
  await expect(page.locator('[data-id="ai-outcome-file-1"]')).toHaveText(
    'Still in the file',
  );
  await expect(page.locator('[data-id="ai-outcome-file-2"]')).toHaveText(
    'Removed',
  );
  await expect(page.locator('[data-id^="ai-outcome-pill-"]')).toHaveCount(0);
  await expectSessionLayout(page);
});
