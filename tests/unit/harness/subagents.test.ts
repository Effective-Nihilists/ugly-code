import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SDKMessage, SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import {
  initialAdapterState,
  itemsFromHistory,
  reduceSdkMessage,
  reduceTranscriptRecord,
  type AdapterState,
} from '../../../client/harness/claude/adapter';
import { parseAgentToolResult, parseTaskNotification } from '../../../client/harness/claude/subagentText';
import type { ChatItem, ProxyEvent } from '../../../shared/harness/types';

type Sub = Extract<ChatItem, { kind: 'subagent' }>;

function lines(name: string): unknown[] {
  return readFileSync(join(__dirname, 'fixtures', name), 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as unknown];
      } catch {
        return [];
      }
    });
}

function sdk(m: Record<string, unknown>): SDKMessage {
  return { session_id: 's', uuid: 'u-' + Math.random().toString(36).slice(2), ...m } as unknown as SDKMessage;
}

function run(msgs: SDKMessage[], s: AdapterState = initialAdapterState(), now = 1000) {
  const events: ProxyEvent[] = [];
  for (const m of msgs) {
    const r = reduceSdkMessage(s, m, now);
    s = r.state;
    events.push(...r.events);
  }
  return { state: s, events };
}

const subOf = (s: AdapterState, id: string): Sub => {
  const it = s.items.get(id);
  if (it?.kind !== 'subagent') throw new Error(`no subagent ${id}`);
  return it;
};

const agentUse = (id: string, input: Record<string, unknown>, parent: string | null = null) =>
  sdk({
    type: 'assistant',
    parent_tool_use_id: parent,
    message: { content: [{ type: 'tool_use', id, name: 'Agent', input }] },
  });

const toolResult = (id: string, text: string, extra: Record<string, unknown> = {}) =>
  sdk({
    type: 'user',
    parent_tool_use_id: null,
    message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }], ...extra }] },
  });

const NOTE = (status: string) =>
  [
    '<task-notification>',
    '<task-id>a1</task-id>',
    '<tool-use-id>T1</tool-use-id>',
    '<output-file>/tmp/a1.output</output-file>',
    `<status>${status}</status>`,
    '<summary>Agent "Fix it" finished</summary>',
    '<result>All fixed.\n\nTests pass.</result>',
    '<usage><subagent_tokens>9</subagent_tokens><tool_uses>39</tool_uses><duration_ms>321773</duration_ms></usage>',
    '</task-notification>',
  ].join('\n');

describe('subagentText', () => {
  it('parses an async launch result', () => {
    const r = parseAgentToolResult('Async agent launched successfully. (internal)\nagentId: a9116159d5a28549b (internal ID)\nThe agent is working');
    expect(r).toMatchObject({ launched: true, agentId: 'a9116159d5a28549b' });
  });

  it('parses a foreground hand-back with report and usage lines', () => {
    const r = parseAgentToolResult(
      "[Subagent hand-back] The text below is the final report.\n\nI wrote ten levels.\nagentId: a65 (use SendMessage with to: 'a65')\n<usage>subagent_tokens: 135904\ntool_uses: 26\nduration_ms: 695807</usage>",
    );
    expect(r).toEqual({ launched: false, agentId: 'a65', report: 'I wrote ten levels.', toolUses: 26, durationMs: 695807 });
  });

  it('parses a task notification with xml usage', () => {
    expect(parseTaskNotification(NOTE('completed'))).toEqual({
      taskId: 'a1',
      toolUseId: 'T1',
      status: 'done',
      result: 'All fixed.\n\nTests pass.',
      toolUses: 39,
      durationMs: 321773,
    });
    expect(parseTaskNotification(NOTE('killed'))?.status).toBe('stopped');
    expect(parseTaskNotification('hello')).toBeNull();
  });
});

describe('adapter: sub-agent cards', () => {
  it('Agent tool_use becomes a running subagent item with description, type, model, background', () => {
    const { state, events } = run([
      agentUse('T1', { description: 'Fix it', prompt: 'Please fix', subagent_type: 'Explore', model: 'sonnet', run_in_background: 'true' }),
    ]);
    expect(subOf(state, 'T1')).toEqual({
      kind: 'subagent',
      id: 'T1',
      turn: 0,
      description: 'Fix it',
      prompt: 'Please fix',
      subagentType: 'Explore',
      model: 'sonnet',
      background: true,
      status: 'running',
      startedAt: 1000,
      toolUses: 0,
    });
    expect(events[0]).toMatchObject({ type: 'items' });
  });

  it('foreground tool_result marks done with report, agentId, toolUses, duration', () => {
    const { state } = run([
      agentUse('T1', { description: 'Fix it', prompt: 'p' }),
      toolResult('T1', '[Subagent hand-back] head\n\nDone it.\nagentId: a7 (x)\n<usage>tool_uses: 3\nduration_ms: 4000</usage>'),
    ], initialAdapterState(), 5000);
    expect(subOf(state, 'T1')).toMatchObject({ status: 'done', report: 'Done it.', agentId: 'a7', toolUses: 3, durationMs: 4000, endedAt: 5000, activity: 'Done it.' });
  });

  it('async launch result keeps running and records agentId', () => {
    const { state } = run([
      agentUse('T1', { description: 'Fix it', prompt: 'p' }),
      toolResult('T1', 'Async agent launched successfully.\nagentId: a9 (internal)'),
    ]);
    expect(subOf(state, 'T1')).toMatchObject({ status: 'running', agentId: 'a9', background: true });
  });

  it('is_error result marks failed, interrupted marks stopped', () => {
    const a = run([agentUse('T1', { description: 'x', prompt: 'p' }), toolResult('T1', 'boom', { is_error: true })]);
    expect(subOf(a.state, 'T1').status).toBe('failed');
    const b = run([
      agentUse('T2', { description: 'x', prompt: 'p' }),
      toolResult('T2', '[Request interrupted by user for tool use]', { is_error: true }),
    ]);
    expect(subOf(b.state, 'T2').status).toBe('stopped');
  });

  it('task-notification text is not a user bubble and completes the card', () => {
    const base = run([agentUse('T1', { description: 'Fix it', prompt: 'p' }), toolResult('T1', 'Async agent launched successfully.\nagentId: a1')]);
    const turn = base.state.turn;
    // History: getSessionMessages drops `origin`, only the text is left.
    const { state } = run([sdk({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: NOTE('completed') } })], base.state, 9000);
    expect(state.turn).toBe(turn);
    expect([...state.items.values()].some((i) => i.kind === 'user')).toBe(false);
    expect(subOf(state, 'T1')).toMatchObject({ status: 'done', report: 'All fixed.\n\nTests pass.', toolUses: 39, durationMs: 321773, taskId: 'a1' });
    // Live, with origin set, and failed.
    const live = run(
      [sdk({ type: 'user', origin: { kind: 'task-notification' }, parent_tool_use_id: null, message: { role: 'user', content: NOTE('failed') } })],
      base.state,
    );
    expect(subOf(live.state, 'T1').status).toBe('failed');
  });

  it('system task_started / task_progress / task_updated / task_notification update the card', () => {
    const { state } = run([
      agentUse('T1', { description: 'Fix it', prompt: 'p' }),
      sdk({ type: 'system', subtype: 'task_started', task_id: 'k1', tool_use_id: 'T1', description: 'Fix it', subagent_type: 'Plan', is_backgrounded: true }),
      sdk({ type: 'system', subtype: 'task_progress', task_id: 'k1', tool_use_id: 'T1', description: 'Fix it', usage: { total_tokens: 1, tool_uses: 7, duration_ms: 1200 }, last_tool_name: 'Grep' }),
    ]);
    expect(subOf(state, 'T1')).toMatchObject({ taskId: 'k1', subagentType: 'Plan', background: true, toolUses: 7, activity: 'Grep', status: 'running' });
    const withSummary = run([
      sdk({ type: 'system', subtype: 'task_progress', task_id: 'k1', tool_use_id: 'T1', description: 'Fix it', usage: { total_tokens: 1, tool_uses: 8, duration_ms: 1 }, summary: 'Reading the tests' }),
    ], state);
    expect(subOf(withSummary.state, 'T1').activity).toBe('Reading the tests');
    const killed = run([sdk({ type: 'system', subtype: 'task_updated', task_id: 'k1', patch: { status: 'killed' } })], state, 3000);
    expect(subOf(killed.state, 'T1')).toMatchObject({ status: 'stopped', endedAt: 3000 });
    const note = run([
      sdk({ type: 'system', subtype: 'task_notification', task_id: 'k1', tool_use_id: 'T1', status: 'completed', output_file: '', summary: 'Agent finished', usage: { total_tokens: 1, tool_uses: 9, duration_ms: 5000 } }),
    ], state);
    expect(subOf(note.state, 'T1')).toMatchObject({ status: 'done', toolUses: 9, durationMs: 5000 });
  });

  it('messages with parent_tool_use_id go to subItems only', () => {
    const { state, events } = run([
      agentUse('T1', { description: 'Fix it', prompt: 'p' }),
      sdk({ type: 'user', parent_tool_use_id: 'T1', message: { role: 'user', content: 'Please fix' } }),
      sdk({ type: 'assistant', parent_tool_use_id: 'T1', message: { content: [{ type: 'text', text: 'Looking around.' }, { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'ls -la' } }] } }),
      sdk({ type: 'user', parent_tool_use_id: 'T1', message: { content: [{ type: 'tool_result', tool_use_id: 'b1', content: 'a\nb' }] } }),
    ]);
    const main = [...state.items.values()];
    expect(main.map((i) => i.kind)).toEqual(['subagent']);
    const card = subOf(state, 'T1');
    expect(card.toolUses).toBe(1);
    expect(card.activity).toBe('Bash: ls -la');
    const sub = [...(state.sub?.get('T1')?.items.values() ?? [])];
    expect(sub.map((i) => i.kind)).toEqual(['user', 'assistant', 'tool']);
    expect(sub[2]).toMatchObject({ status: 'done', resultText: 'a\nb' });
    const subEvents = events.filter((e) => e.type === 'subItems');
    expect(subEvents.length).toBeGreaterThan(0);
    expect(subEvents.every((e) => e.type === 'subItems' && e.toolUseId === 'T1')).toBe(true);
    // The main chat never receives the sub-agent's items.
    const mainIds = events.flatMap((e) => (e.type === 'items' ? e.items.map((i) => i.id) : []));
    expect(mainIds.every((id) => id === 'T1')).toBe(true);
  });

  it('nested Agent calls inside a sub-agent become cards in its sub items', () => {
    const { state } = run([
      agentUse('T1', { description: 'Outer', prompt: 'p' }),
      agentUse('T2', { description: 'Inner', prompt: 'q' }, 'T1'),
      sdk({ type: 'assistant', parent_tool_use_id: 'T2', message: { content: [{ type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '/w/a.ts' } }] } }),
    ]);
    const inner = state.sub?.get('T1')?.items.get('T2');
    expect(inner).toMatchObject({ kind: 'subagent', toolUses: 1, activity: 'Read: /w/a.ts' });
    expect(state.sub?.get('T2')?.items.has('r1')).toBe(true);
  });
});

describe('fixtures from a real session', () => {
  it('parent transcript yields cards with final statuses', () => {
    const msgs = lines('subagent-parent.jsonl').map((r) => ({ ...(r as object), parent_tool_use_id: null, parent_agent_id: null })) as SessionMessage[];
    const { items, turn } = itemsFromHistory(msgs, '/w');
    expect(turn).toBe(0);
    const subs = items.filter((i): i is Sub => i.kind === 'subagent');
    expect(subs).toHaveLength(2);
    const bg = subs.find((s) => s.id === 'toolu_01MK8fTeH5h2ZnhAr1op7eWW');
    expect(bg).toMatchObject({ background: true, status: 'done', agentId: 'a9116159d5a28549b', description: 'Fix double launch', subagentType: 'general-purpose' });
    // Times come from the record timestamps, not the clock.
    expect(new Date(bg?.startedAt ?? 0).toISOString().slice(0, 16)).toBe('2026-12-03T04:01');
    expect(new Date(bg?.endedAt ?? 0).toISOString().slice(0, 16)).toBe('2026-12-03T04:06');
    expect(bg?.report).toContain('I fixed the double launch');
    const fg = subs.find((s) => s.id === 'toolu_011SCpuVFtn3HAzmmUpWr7BS');
    expect(fg).toMatchObject({ background: false, status: 'done', model: 'sonnet', subagentType: 'Explore', toolUses: 26, durationMs: 695807 });
    expect(items.some((i) => i.kind === 'user')).toBe(false);
  });

  it('agent transcript yields prompt, tools and report via reduceTranscriptRecord', () => {
    let s = initialAdapterState();
    for (const r of lines('subagent-agent.jsonl')) s = reduceTranscriptRecord(s, r);
    const items = [...s.items.values()];
    expect(items[0]).toMatchObject({ kind: 'user', text: expect.stringContaining('Fix the double launch') });
    expect(items.filter((i) => i.kind === 'tool').length).toBeGreaterThan(0);
    const last = items[items.length - 1];
    expect(last).toMatchObject({ kind: 'assistant', text: expect.stringContaining('reuses its open window') });
  });
});
