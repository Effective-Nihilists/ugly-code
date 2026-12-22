import { SubagentHistoryPayloadSchema } from '../../../shared/harness/schemas';
// Codex sub-agent history and fork summaries from rollout files (codex spec
// ruling 11, forks spec ruling 12). Record shapes follow real codex-cli 0.179
// rollouts (~/.codex/sessions), trimmed.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  appendFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialAdapterState } from '../../../client/harness/claude/adapter';
import {
  codexRolloutRunning,
  codexToolItem,
  foldCodexRolloutRecord,
} from '../../../client/harness/index/codexRolloutItems';
import {
  clearCodexCache,
  type CodexDeps,
} from '../../../client/harness/index/codexSessions';
import {
  codexForkSummary,
  codexSubagentHistory,
  codexTitle,
  lastReplyAfter,
  rolloutOf,
} from '../../../client/harness/index/codexSubagents';
import {
  clearSubagentCache,
  MAX_ITEMS,
} from '../../../client/harness/index/subagentHistory';

const PARENT = '01a26c06-e8ad-7d20-bdc2-793a4025875e';
const CHILD = '01a26d89-3b2e-7671-ad39-da404dbcece3';

let home: string;

const meta = (id: string, over: Record<string, unknown> = {}) => ({
  timestamp: '2026-12-13T03:54:01.515Z',
  type: 'session_meta',
  payload: {
    id,
    cwd: '/repo',
    source: 'vscode',
    cli_version: '0.179.0',
    ...over,
  },
});
const childSource = {
  forked_from_id: PARENT,
  source: { subagent: { thread_spawn: { parent_thread_id: PARENT } } },
  thread_source: 'subagent',
};
const item = (payload: Record<string, unknown>) => ({
  timestamp: '2026-12-13T03:54:01.515Z',
  ordinal: 8,
  type: 'response_item',
  payload,
});
const event = (type: string) => ({
  timestamp: '2026-12-13T03:54:01.515Z',
  type: 'event_msg',
  payload: { type },
});
const msg = (role: string, text: string, id?: string) =>
  item({
    type: 'message',
    ...(id !== undefined ? { id } : {}),
    role,
    content: [
      { type: role === 'assistant' ? 'output_text' : 'input_text', text },
    ],
  });
const execCall = (callId: string, cmd: string) =>
  item({
    type: 'custom_tool_call',
    call_id: callId,
    name: 'exec',
    input: `text(await tools.exec_command({cmd:${JSON.stringify(cmd)},"workdir":"/repo"}));\n`,
  });
const execOut = (callId: string, text: string) =>
  item({
    type: 'custom_tool_call_output',
    call_id: callId,
    output: [{ type: 'input_text', text }],
  });

function fold(recs: unknown[]) {
  return recs.reduce(foldCodexRolloutRecord, initialAdapterState());
}

async function rollout(
  id: string,
  lines: unknown[],
  day = '2026/12/13',
): Promise<string> {
  const dir = join(home, 'sessions', ...day.split('/'));
  await mkdir(dir, { recursive: true });
  const p = join(dir, `rollout-2026-12-13T03-54-00-${id}.jsonl`);
  await writeFile(p, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await utimes(p, 1_797_000_000, 1_797_000_000);
  return p;
}

function deps(): CodexDeps {
  return {
    codexHome: home,
    stat: async (p) => {
      try {
        const s = await lstat(p);
        return {
          size: s.size,
          mtimeMs: s.mtimeMs,
          isDirectory: s.isDirectory(),
        };
      } catch {
        return null;
      }
    },
    readdir: (p) => readdir(p),
    readRange: async (p, start, length) => {
      const fh = await open(p, 'r');
      try {
        const buf = Buffer.alloc(length);
        const { bytesRead } = await fh.read(buf, 0, length, start);
        return buf.subarray(0, bytesRead).toString('utf8');
      } finally {
        await fh.close();
      }
    },
    rm: (p) => rm(p, { force: true }),
    pruneRefs: async () => {},
  };
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'codex-sub-'));
  clearCodexCache();
  clearSubagentCache();
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('rollout records to chat items', () => {
  it('maps messages and tool calls, skips plumbing, and pairs outputs by call id', () => {
    const s = fold([
      msg('developer', '<command_sessions>none</command_sessions>'),
      msg('user', '<environment_context>\n</environment_context>'),
      msg('user', 'Fix the cache stripe', 'u1'),
      item({ type: 'reasoning', summary: [], encrypted_content: 'x' }),
      execCall('c1', 'git status --short'),
      execOut('c1', 'M a.ts'),
      item({
        type: 'function_call',
        call_id: 'c2',
        name: 'send_message',
        arguments: '{"target":"/root"}',
      }),
      item({ type: 'function_call_output', call_id: 'c2', output: '' }),
      item({
        type: 'function_call',
        call_id: 'c3',
        name: 'exec_command',
        arguments: '{"cmd":"ls -la"}',
      }),
      item({
        type: 'custom_tool_call',
        call_id: 'c4',
        name: 'apply_patch',
        input:
          '*** Begin Patch\n*** Update File: client/a.ts\n@@\n-x\n+y\n*** Add File: b.ts\n+z\n*** End Patch',
      }),
      item({
        type: 'agent_message',
        author: '/root',
        recipient: '/root/x',
        content: [{ type: 'input_text', text: 'Message Type: MESSAGE' }],
      }),
      msg('assistant', 'Done: the stripe marks ready passages.', 'a1'),
    ]);
    const items = [...s.items.values()];
    expect(items.map((i) => i.kind)).toEqual([
      'user',
      'tool',
      'tool',
      'tool',
      'assistant',
    ]);
    expect(items[0]).toEqual({
      kind: 'user',
      id: 'u1',
      turn: 1,
      text: 'Fix the cache stripe',
    });
    expect(items[1]).toMatchObject({
      name: 'Bash',
      input: { command: 'git status --short' },
      status: 'done',
      resultText: 'M a.ts',
    });
    expect(items[2]).toMatchObject({
      name: 'Bash',
      input: { command: 'ls -la' },
      status: 'running',
    });
    expect(items[3]).toMatchObject({
      name: 'Edit',
      paths: ['client/a.ts', 'b.ts'],
    });
    expect(items[4]).toMatchObject({ kind: 'assistant', turn: 1 });
  });

  it("drops a forked sub-agent's copy of its parent's history", () => {
    const s = fold([
      msg('user', 'parent prompt', 'p1'),
      msg('assistant', 'parent reply', 'p2'),
      msg('developer', 'You are now a newly spawned agent. Your task...'),
      msg('assistant', 'child reply', 'c1'),
    ]);
    expect([...s.items.values()].map((i) => i.id)).toEqual(['c1']);
  });

  it('knows whether the turn is still open', () => {
    expect(codexRolloutRunning(fold([event('task_started')]))).toBe(true);
    expect(
      codexRolloutRunning(
        fold([event('task_started'), event('task_complete')]),
      ),
    ).toBe(false);
    expect(codexRolloutRunning(fold([]))).toBe(false);
  });

  it('shows an unknown tool by its name with its parsed arguments', () => {
    expect(
      codexToolItem(
        {
          type: 'function_call',
          call_id: 'x',
          name: 'view_image',
          arguments: '{"path":"/a.png"}',
        },
        2,
      ),
    ).toEqual({
      kind: 'tool',
      id: 'x',
      turn: 2,
      status: 'running',
      name: 'view_image',
      input: { path: '/a.png' },
      paths: [],
    });
  });
});

describe('codexSubagentHistory', () => {
  it("finds the child rollout under the session's thread and reads it incrementally", async () => {
    await rollout(PARENT, [meta(PARENT), msg('user', 'Build it', 'u0')]);
    const child = await rollout(CHILD, [
      meta(CHILD, childSource),
      msg('user', 'parent prompt', 'p1'),
      msg('developer', 'You are now a newly spawned agent.'),
      event('task_started'),
      execCall('c1', 'npm test'),
    ]);
    const d = deps();
    const h = await codexSubagentHistory(d, PARENT, 'card-1', CHILD);
    expect(h.meta).toMatchObject({
      agentId: CHILD,
      toolUseId: 'card-1',
      finished: false,
      path: child,
    });
    expect(h.items.map((i) => i.id)).toEqual(['c1']);

    await appendFile(
      child,
      [
        execOut('c1', 'ok'),
        msg('assistant', 'All green', 'a1'),
        event('task_complete'),
      ]
        .map((l) => JSON.stringify(l))
        .join('\n') + '\n',
    );
    const again = await codexSubagentHistory(d, PARENT, 'card-1', CHILD);
    expect(again.meta?.finished).toBe(true);
    expect(again.items.map((i) => [i.id, i.kind])).toEqual([
      ['c1', 'tool'],
      ['a1', 'assistant'],
    ]);
  });

  it('answers no meta for an unknown, missing or malformed thread id', async () => {
    await rollout(PARENT, [meta(PARENT), msg('user', 'Build it')]);
    const d = deps();
    for (const id of [undefined, 'not a thread', CHILD])
      expect((await codexSubagentHistory(d, PARENT, 't', id)).meta).toBeNull();
  });

  it('keeps at most MAX_ITEMS items', async () => {
    await rollout(PARENT, [meta(PARENT), msg('user', 'Build it')]);
    const many = Array.from({ length: MAX_ITEMS + 20 }, (_, i) =>
      msg('assistant', `step ${String(i)}`, `a${String(i)}`),
    );
    await rollout(CHILD, [meta(CHILD, childSource), ...many]);
    const h = await codexSubagentHistory(deps(), PARENT, 't', CHILD);
    expect(h.items).toHaveLength(MAX_ITEMS);
    expect(h.omitted).toBe(20);
  });

  it('rolloutOf matches the file name suffix only', () => {
    expect(
      rolloutOf(['/s/rollout-x-abc.jsonl', '/s/rollout-y-abcd.jsonl'], 'abcd'),
    ).toBe('/s/rollout-y-abcd.jsonl');
    expect(rolloutOf(['/s/rollout-x-abc.jsonl'], 'bc')).toBeNull();
  });
});

describe('Codex fork compare', () => {
  it('summary is the last reply since the fork point, capped; title from the scan', async () => {
    const long = 'x'.repeat(400);
    await rollout(PARENT, [
      meta(PARENT),
      event('task_started'),
      msg('user', 'Port the socket'),
      msg('assistant', 'turn one reply'),
      event('task_complete'),
      event('task_started'),
      msg('assistant', 'turn two, first'),
      msg('assistant', long),
      event('task_complete'),
      event('task_started'),
      msg('user', 'and the tests?'),
    ]);
    const d = deps();
    expect(await codexForkSummary(d, PARENT, 0)).toBe('x'.repeat(300));
    expect(await codexForkSummary(d, PARENT, 1)).toBe('x'.repeat(300));
    // Turn 3 has no reply yet.
    expect(await codexForkSummary(d, PARENT, 2)).toBe('');
    expect(await codexForkSummary(d, 'ffffffff-0000', 0)).toBe('');
    expect(await codexTitle(d, PARENT)).toBe('Port the socket');
    expect(await codexTitle(d, 'ffffffff-0000')).toBe('');
  });

  it('lastReplyAfter skips empty turns and turns before the fork', () => {
    expect(lastReplyAfter(['a', 'b', ''], 1)).toBe('b');
    expect(lastReplyAfter(['a', '', ''], 1)).toBe('');
    expect(lastReplyAfter([], 0)).toBe('');
  });
});

it('accepts Codex composite tool ids without widening filesystem ids', () => {
  const agentId = '01a29c4d-bc72-73c3-8646-adab5a285e88';
  const req = {
    cwd: '/repo',
    sessionId: 'parent',
    toolUseId: 'call_example:' + agentId,
    agentId,
    harness: 'codex',
  };
  expect(SubagentHistoryPayloadSchema.safeParse(req).success).toBe(true);
  expect(
    SubagentHistoryPayloadSchema.safeParse({ ...req, agentId: req.toolUseId })
      .success,
  ).toBe(false);
  expect(
    SubagentHistoryPayloadSchema.safeParse({
      ...req,
      toolUseId: 'call:../child',
    }).success,
  ).toBe(false);
});
