import { scriptedSocket } from './helpers/scriptedSocket';
import { expect, test, type Page } from '@playwright/test';
import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { expectClean } from 'ugly-app/playwright';
import { itemsFromHistory } from '../../client/harness/claude/adapter';

// Sub-agents against a scripted UglyNative: the proxy's snapshot has two sub-agent
// cards (one running in the background, one done); the index task serves their
// transcripts; the proxy serves live items and emits a live `subItems` event.
const SID = 'sess-sub';
const CWD = '/w/overhaul';
const TASK = `harness:claude:${SID}`;
const RUN = 'toolu_run1';
const DONE = 'toolu_done1';
const now = Date.now();

const SNAPSHOT = {
  sessionId: SID,
  cwd: CWD,
  harness: 'claude',
  state: 'running',
  items: [
    {
      kind: 'user',
      id: 'u1',
      turn: 1,
      text: 'Find why leads are duplicated, and fix it.',
    },
    {
      kind: 'assistant',
      id: 'a1',
      turn: 1,
      text: 'I will look at the webhook and the dedupe code in parallel.',
    },
    {
      kind: 'subagent',
      id: DONE,
      turn: 1,
      description: 'Audit the dedupe module',
      prompt:
        'Read server/leads/dedupe.ts and report how duplicates get through.',
      subagentType: 'Explore',
      model: 'sonnet',
      background: false,
      status: 'done',
      agentId: 'adone',
      startedAt: now - 200_000,
      endedAt: now - 15_000,
      durationMs: 185_000,
      toolUses: 12,
      activity: 'Duplicates get through when the phone number has spaces.',
      report: 'Duplicates get through when the phone number has spaces.',
    },
    {
      kind: 'subagent',
      id: RUN,
      turn: 1,
      description: 'Fix the webhook',
      prompt: 'Normalise phone numbers in metaWebhook.ts before the lookup.',
      subagentType: 'general-purpose',
      model: 'opus',
      background: true,
      status: 'running',
      agentId: 'arun',
      taskId: 'arun',
      startedAt: now - 42_000,
      toolUses: 5,
      activity: 'Edit: server/leads/metaWebhook.ts',
    },
  ],
  pending: [],
  streamingText: '',
  usage: { weekPct: 40, contextPct: 20 },
  slashCommands: ['compact'],
  model: 'opus',
  turn: 1,
  queued: [],
};

const HISTORY: Record<string, unknown> = {
  [DONE]: {
    meta: {
      agentId: 'adone',
      toolUseId: DONE,
      description: 'Audit the dedupe module',
      agentType: 'Explore',
      model: 'sonnet',
      background: false,
      finished: true,
      path: '/x/agent-adone.jsonl',
    },
    items: [
      {
        kind: 'user',
        id: 'd-u',
        turn: 1,
        text: 'Read server/leads/dedupe.ts and report how duplicates get through.',
      },
      {
        kind: 'tool',
        id: 'd-t1',
        turn: 1,
        name: 'Read',
        input: { file_path: '/w/overhaul/server/leads/dedupe.ts' },
        status: 'done',
        resultText: 'export function dedupe',
        paths: [],
      },
      {
        kind: 'tool',
        id: 'd-t2',
        turn: 1,
        name: 'Grep',
        input: { pattern: 'phone' },
        status: 'done',
        resultText: '3 matches',
        paths: [],
      },
      {
        kind: 'assistant',
        id: 'd-a',
        turn: 1,
        text: '## Finding\n\nDuplicates get through when the phone number has **spaces**. `dedupe.ts` compares raw strings.',
      },
    ],
    omitted: 0,
    bytes: 1200,
  },
  [RUN]: {
    meta: {
      agentId: 'arun',
      toolUseId: RUN,
      description: 'Fix the webhook',
      agentType: 'general-purpose',
      model: 'opus',
      background: true,
      finished: false,
      path: '/x/agent-arun.jsonl',
    },
    items: [
      {
        kind: 'user',
        id: 'r-u',
        turn: 1,
        text: 'Normalise phone numbers in metaWebhook.ts before the lookup.',
      },
      {
        kind: 'tool',
        id: 'r-t1',
        turn: 1,
        name: 'Edit',
        input: { file_path: '/w/overhaul/server/leads/metaWebhook.ts' },
        status: 'done',
        paths: [],
      },
    ],
    omitted: 0,
    bytes: 1200,
  },
};

async function install(
  page: Page,
  snap: unknown = SNAPSHOT,
  status: unknown = { state: 'running', pending: 0 },
  task = TASK,
): Promise<void> {
  await page.addInitScript(
    ([snapshot, taskId, history, liveStatus]) => {
      const w = window as unknown as Record<string, unknown>;
      w['__AUTH_TOKEN__'] =
        'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
      const calls: { channel: string; payload: unknown }[] = [];
      w['__nativeCalls'] = calls;
      const subs = new Map<string, ((d: unknown) => void)[]>();
      w['__emit'] = (e: unknown): void => {
        for (const cb of subs.get(`task.event:${taskId}`) ?? [])
          cb({ event: 'proxy', data: e });
      };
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
            payload?: { toolUseId?: string };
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
          if (channel === 'task.enum')
            return Promise.resolve({ tasks: started() });
          if (channel === 'task.start') {
            const p = payload as unknown as {
              id: string;
              entry: string;
              kind: string;
            };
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
          if (channel === 'task.call' && payload.id === taskId) {
            if (payload.method === 'status') return Promise.resolve(liveStatus);
            if (payload.method === 'attach') return Promise.resolve(snapshot);
            if (payload.method === 'ping') return Promise.resolve({ ok: true });
            if (payload.method === 'subagent')
              return Promise.resolve({ items: [] });
            if (payload.method === 'stopSubagent')
              return Promise.resolve({ ok: true });
          }
          if (channel === 'task.call' && payload.id === 'harness-index') {
            if (payload.method === 'aiScan')
              return Promise.resolve({
                comments: [],
                truncated: false,
                timedOut: false,
                scannedAt: 0,
                errors: [],
              });
            if (payload.method === 'subagentHistory') {
              const id = payload.payload?.toolUseId ?? '';
              const h = (history as Record<string, unknown>)[id];
              return Promise.resolve(
                h ?? { meta: null, items: [], omitted: 0, bytes: 0 },
              );
            }
            if (payload.method === 'list') return Promise.resolve([]);
            if (payload.method === 'listFavorites')
              return Promise.resolve({ ids: [] });
            if (payload.method === 'listSeen' || payload.method === 'markSeen')
              return Promise.resolve({ since: Date.now(), seen: {} });
            if (payload.method === 'repos')
              return Promise.resolve({ kind: 'single', root: '/w/overhaul' });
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
    [snap, task, HISTORY, status] as const,
  );
}

function callsOf(page: Page): Promise<
  {
    channel: string;
    payload?: {
      id?: string;
      method?: string;
      payload?: Record<string, unknown>;
    };
  }[]
> {
  return page.evaluate(
    () => (window as unknown as { __nativeCalls: never[] }).__nativeCalls,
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

const SHOTS = process.env['SUBAGENT_SHOTS'];

test('cards render with status, type, model, elapsed, tool count and activity', async ({
  page,
}) => {
  const errors = errorsOf(page);
  await install(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);

  const run = page.locator(`[data-id="subagent-${RUN}"]`);
  await expect(run).toBeVisible();
  await expect(run.locator('[data-id="subagent-status"]')).toHaveText(
    'Running',
  );
  await expect(run.locator('[data-id="subagent-description"]')).toHaveText(
    'Fix the webhook',
  );
  await expect(run.locator('[data-id="subagent-meta"]')).toContainText(
    'general-purpose · opus · background',
  );
  await expect(run.locator('[data-id="subagent-tools"]')).toHaveText(
    '5 tool calls',
  );
  await expect(run.locator('[data-id="subagent-activity"]')).toHaveText(
    'Edit: server/leads/metaWebhook.ts',
  );
  await expect(run.locator('[data-id="subagent-elapsed"]')).toHaveText(
    /^\d+s$/,
  );

  const done = page.locator(`[data-id="subagent-${DONE}"]`);
  await expect(done.locator('[data-id="subagent-status"]')).toHaveText('Done');
  await expect(done.locator('[data-id="subagent-elapsed"]')).toHaveText(
    '3m 05s',
  );
  await expect(done.locator('[data-id="subagent-meta"]')).toContainText(
    'Explore · sonnet',
  );

  // Above the composer: a strip lists the running sub-agent; the header pill is
  // only for the other tabs.
  const strip = page.locator('[data-id="running-agents-strip"]');
  await expect(strip).toBeVisible();
  await expect(
    strip.locator('[data-id="running-agents-strip-label"]'),
  ).toHaveText('1 agent running');
  await expect(strip.locator(`[data-id="strip-agent-${RUN}"]`)).toContainText(
    'Fix the webhook',
  );
  const badge = page.locator('[data-id="running-agents-badge"]');
  await expect(badge).toHaveCount(0);
  await page.screenshot({ path: 'test-results/subagents-strip-desktop.png' });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/chat-with-cards.png` });
  await page.locator('[data-id="tab-code"]').click();
  await expect(badge).toHaveText('1 agent running');
  await badge.click();
  await expect(page.locator(`[data-id="running-agent-${RUN}"]`)).toContainText(
    'Fix the webhook',
  );
  await page.keyboard.press('Escape');
  await expect(page.locator(`[data-id="running-agent-${RUN}"]`)).toHaveCount(0);
  await page.locator('[data-id="tab-chat"]').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(strip).toBeVisible();
  await page.screenshot({ path: 'test-results/subagents-strip-phone.png' });
  await page.setViewportSize({ width: 1280, height: 800 });
  await strip.locator(`[data-id="strip-agent-${RUN}"]`).click();
  await expect(page.locator('[data-id="subagent-view"]')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`agent=${RUN}`));
  expect(errors).toEqual([]);
});

test('opening a card shows prompt, tools and report; back returns to the chat; reload keeps the view', async ({
  page,
}) => {
  const errors = errorsOf(page);
  await install(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  await page.locator(`[data-id="subagent-${DONE}"]`).click();

  const view = page.locator('[data-id="subagent-view"]');
  await expect(view).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`agent=${DONE}`));
  await expect(view.locator('[data-id="subagent-crumb"]')).toHaveText(
    'Audit the dedupe module',
  );
  await expect(view.locator('[data-id="subagent-status"]')).toHaveText('Done');
  await expect(view.locator('[data-id="user-d-u"]')).toContainText(
    'report how duplicates get through',
  );
  await view.locator('[data-id="tools-d-t1-toggle"]').click();
  await expect(view.locator('[data-id="tool-d-t1"]')).toContainText(
    'dedupe.ts',
  );
  await expect(view.locator('[data-id="tool-d-t2"]')).toContainText('phone');
  await expect(view.locator('[data-id="assistant-d-a"] h2')).toHaveText(
    'Finding',
  );
  await expect(view.locator('[data-id="assistant-d-a"] strong')).toHaveText(
    'spaces',
  );
  // Read only: no composer, no Stop for a finished sub-agent.
  await expect(
    page.locator('[data-id="composer"], [data-id="composer-input"]'),
  ).toHaveCount(0);
  await expect(view.locator('[data-id="subagent-stop"]')).toHaveCount(0);
  // The main chat's own items are not in this view.
  await expect(view.locator('[data-id="user-u1"]')).toHaveCount(0);
  const hist = (await callsOf(page)).filter(
    (c) => c.payload?.method === 'subagentHistory',
  );
  expect(hist[0]?.payload?.payload).toMatchObject({
    cwd: CWD,
    sessionId: SID,
    toolUseId: DONE,
    agentId: 'adone',
  });
  await page.waitForTimeout(400);
  await expectClean(page);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/subagent-history.png` });

  // Reload keeps the view.
  await page.reload();
  await expect(page.locator('[data-id="subagent-view"]')).toBeVisible();
  await expect(page.locator('[data-id="assistant-d-a"]')).toContainText(
    'Duplicates get through',
  );

  // Back: the main chat, without the agent param.
  await page.locator('[data-id="subagent-back"]').click();
  await expect(page.locator('[data-id="subagent-view"]')).toHaveCount(0);
  await expect(page.locator('[data-id="user-u1"]')).toBeVisible();
  await expect(page).not.toHaveURL(/agent=/);
  expect(errors).toEqual([]);
});

test('a running sub-agent: live items arrive, Stop asks the proxy, the transcript is polled', async ({
  page,
}) => {
  const errors = errorsOf(page);
  await install(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&agent=${RUN}`);
  const view = page.locator('[data-id="subagent-view"]');
  await view.locator('[data-id="tools-r-t1-toggle"]').click();
  await expect(view.locator('[data-id="tool-r-t1"]')).toBeVisible();
  await expect(view.locator('[data-id="working-indicator"]')).toBeVisible();

  await page.evaluate(
    ([id]) => {
      const emit = (window as unknown as { __emit: (e: unknown) => void })
        .__emit;
      emit({
        type: 'subItems',
        toolUseId: id,
        items: [
          {
            kind: 'assistant',
            id: 'r-live',
            turn: 1,
            text: 'Normalising now.',
          },
        ],
      });
      emit({
        type: 'subItems',
        toolUseId: 'someone-else',
        items: [
          { kind: 'assistant', id: 'x-live', turn: 1, text: 'Not mine.' },
        ],
      });
    },
    [RUN] as const,
  );
  await expect(view.locator('[data-id="assistant-r-live"]')).toHaveText(
    'Normalising now.',
  );
  await expect(view.locator('[data-id="assistant-x-live"]')).toHaveCount(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/subagent-running.png` });

  await view.locator('[data-id="subagent-stop"]').click();
  await expect
    .poll(async () =>
      (await callsOf(page))
        .filter((c) => c.payload?.method === 'stopSubagent')
        .map((c) => c.payload?.payload),
    )
    .toEqual([{ toolUseId: RUN }]);

  // Polled while it runs.
  await expect
    .poll(
      async () =>
        (await callsOf(page)).filter(
          (c) => c.payload?.method === 'subagentHistory',
        ).length,
      { timeout: 10_000 },
    )
    .toBeGreaterThan(1);
  expect(errors).toEqual([]);
});

test('an unknown agent id says so; a malformed one opens the chat', async ({
  page,
}) => {
  const errors = errorsOf(page);
  await install(page);
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&agent=toolu_nope`);
  await expect(page.locator('[data-id="subagent-no-transcript"]')).toHaveText(
    'Agent not found in this session.',
  );
  await page.goto(
    `/s/${SID}?cwd=${encodeURIComponent(CWD)}&agent=${encodeURIComponent('../../x')}`,
  );
  await expect(page.locator('[data-id="user-u1"]')).toBeVisible();
  await expect(page.locator('[data-id="subagent-view"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});

// Feedback ae44cf25: a background agent that had finished and was messaged with
// SendMessage ran again, but its card said Done and no strip showed it. The snapshot
// is what the real adapter builds from a transcript shaped like that session's.
const RESUMED = 'toolu_tasks67';
const SEND = 'toolu_send2';
const AGENT = 'a2a73d092fae52280';
function resumedSnapshot(): unknown {
  const at = (msAgo: number): string => new Date(now - msAgo).toISOString();
  let n = 0;
  const rec = (
    type: 'user' | 'assistant',
    content: unknown,
    msAgo: number,
    extra: Record<string, unknown> = {},
  ) => ({
    type,
    uuid: `r${++n}`,
    session_id: SID,
    parent_tool_use_id: null,
    timestamp: at(msAgo),
    message: { role: type, content },
    ...extra,
  });
  const msgs = [
    rec(
      'user',
      'Run tasks 6 and 7 with an implementer and a reviewer.',
      600_000,
    ),
    rec(
      'assistant',
      [
        {
          type: 'tool_use',
          id: RESUMED,
          name: 'Agent',
          input: {
            description: 'Tasks 6-7: contract and fsOps',
            prompt: 'You are the implementer for Tasks 6 and 7.',
            subagent_type: 'general-purpose',
          },
        },
      ],
      590_000,
    ),
    rec(
      'user',
      [
        {
          type: 'tool_result',
          tool_use_id: RESUMED,
          content: `Async agent launched successfully.\nagentId: ${AGENT} (internal)`,
        },
      ],
      589_000,
    ),
    rec(
      'user',
      `<task-notification>\n<task-id>${AGENT}</task-id>\n<tool-use-id>${RESUMED}</tool-use-id>\n<status>completed</status>\n<summary>Agent "Tasks 6-7" finished</summary>\n<result>Round 1 done.</result>\n</task-notification>`,
      200_000,
      { origin: { kind: 'task-notification' } },
    ),
    rec(
      'assistant',
      [
        {
          type: 'text',
          text: 'The reviewer found two issues. Sending them back to the implementer.',
        },
      ],
      60_000,
    ),
    rec(
      'assistant',
      [
        {
          type: 'tool_use',
          id: SEND,
          name: 'SendMessage',
          input: {
            to: AGENT,
            summary: 'Tasks 6-7 fix round 2',
            message: 'Fix these two issues.',
          },
        },
      ],
      30_000,
    ),
    rec(
      'user',
      [
        {
          type: 'tool_result',
          tool_use_id: SEND,
          content: `{"success":true,"message":"Resuming agent a2a73d0","resumedAgentId":"${AGENT}"}`,
        },
      ],
      29_000,
    ),
    rec(
      'assistant',
      [{ type: 'text', text: 'The implementer is on fix round 2.' }],
      28_000,
    ),
  ];
  const { items, turn } = itemsFromHistory(
    msgs as unknown as SessionMessage[],
    CWD,
  );
  return { ...SNAPSHOT, state: 'idle', items, turn };
}

for (const vp of [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]) {
  test(`an agent resumed by SendMessage shows as running in the strip and in the chat (${vp.name})`, async ({
    page,
  }) => {
    const errors = errorsOf(page);
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await install(page, resumedSnapshot(), {
      state: 'idle',
      pending: 0,
      agents: 1,
    });
    await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);

    const strip = page.locator('[data-id="running-agents-strip"]');
    await expect(strip).toBeVisible();
    await expect(
      strip.locator('[data-id="running-agents-strip-label"]'),
    ).toHaveText('1 agent running');
    await expect(
      strip.locator(`[data-id="strip-agent-${RESUMED}"]`),
    ).toContainText('Tasks 6-7');

    // Where Claude messaged it, the chat shows the agent's card, running.
    const via = page.locator(`[data-id="subagent-via-${SEND}"]`);
    await expect(via).toBeVisible();
    await expect(via.locator('[data-id="subagent-status"]')).toHaveText(
      'Running',
    );
    await expect(via.locator('[data-id="subagent-activity"]')).toHaveText(
      'Tasks 6-7 fix round 2',
    );
    await expect(page.getByText('Used SendMessage')).toHaveCount(0);
    // Its first card, up in the chat, says the same.
    await expect(
      page.locator(
        `[data-id="subagent-${RESUMED}"] [data-id="subagent-status"]`,
      ),
    ).toHaveText('Running');
    await page.screenshot({
      path: `test-results/subagents-resumed-${vp.name}.png`,
    });

    await via.click();
    await expect(page.locator('[data-id="subagent-view"]')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`agent=${RESUMED}`));
    expect(errors).toEqual([]);
  });
}
test('all running agents are in a scrollable strip without a More popup', async ({
  page,
}) => {
  await scriptedSocket(page);
  const agent = SNAPSHOT.items.find((item) => item.id === RUN);
  const items = Array.from({ length: 8 }, (_, i) => ({
    ...agent,
    id: 'tool' + i,
    agentId: 'agent' + i,
    description: 'Task ' + i,
  }));
  await install(
    page,
    { ...SNAPSHOT, items },
    { state: 'running', pending: 0, agents: 8 },
  );
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}`);
  const list = page.locator('[data-id="running-agents-list"]');
  await expect(
    page.locator('[data-id="running-agents-strip-label"]'),
  ).toHaveText('8 agents running');
  await expect(list.locator('[data-id^="strip-agent-"]')).toHaveCount(8);
  await expect(page.locator('[data-id="running-agents-more"]')).toHaveCount(0);
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(
    true,
  );
  await list.locator('[data-id="strip-agent-tool7"]').scrollIntoViewIfNeeded();
  expect(await list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  const toggle = page.locator('[data-id="running-agents-toggle"]');
  await toggle.click();
  await expect(list).toHaveCount(0);
  await expect(toggle).toContainText('8 agents running');
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(list.locator('[data-id^="strip-agent-"]')).toHaveCount(8);
});

test('a finished Codex card renders its Markdown and opens the child chat', async ({
  page,
}) => {
  const agentId = '01a29c4d-bc72-73c3-8646-adab5a285e88';
  const id = 'call_example:' + agentId;
  const items = SNAPSHOT.items.map((i) =>
    i.id === DONE
      ? { ...i, id, agentId, report: '**Finding** in `payments.ts`.' }
      : i,
  );
  await install(
    page,
    { ...SNAPSHOT, harness: 'codex', items },
    { state: 'running', pending: 0 },
    `harness:codex:${SID}`,
  );
  await page.goto(`/s/${SID}?cwd=${encodeURIComponent(CWD)}&h=codex`);
  const card = page.locator(`[data-id="subagent-${id}"]`);
  await expect(card.locator('strong')).toContainText('Finding');
  await card.locator('[data-id="subagent-description"]').click();
  const view = page.locator('[data-id="subagent-view"]');
  await expect(view).toBeVisible();
  await expect(view).toContainText('Finding');
  await expect(page.locator('[data-id="composer"]')).toHaveCount(0);
  await page.reload();
  await expect(view).toBeVisible();
});
