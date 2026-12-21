// A tool call without a result shows as running only while it can still be running.
// The history here is shaped like the real session it was reported on: the command's
// result sits on a side branch the SDK does not return, so the call looks unanswered.
import type {
  SDKMessage,
  SessionMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import {
  initialAdapterState,
  itemsFromHistory,
  reduceSdkMessage,
  stopRunning,
  type AdapterState,
} from '../../../client/harness/claude/adapter';
import {
  oneLineTarget,
  shownTool,
  toolStateLabel,
  type ToolItem,
} from '../../../client/harness/ui/toolText';
import type { ChatItem } from '../../../shared/harness/types';

const call = (id: string, messageId: string, command = 'node live5.mjs') => ({
  type: 'assistant',
  uuid: `u-${id}`,
  session_id: 's',
  parent_tool_use_id: null,
  message: {
    id: messageId,
    role: 'assistant',
    content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }],
  },
});
const says = (messageId: string, text: string) => ({
  type: 'assistant',
  uuid: `u-${messageId}`,
  session_id: 's',
  parent_tool_use_id: null,
  message: {
    id: messageId,
    role: 'assistant',
    content: [{ type: 'text', text }],
  },
});
const user = (text: string) => ({
  type: 'user',
  uuid: `u-${text}`,
  session_id: 's',
  parent_tool_use_id: null,
  message: { role: 'user', content: text },
});
const result = (id: string, content: string, is_error = false) => ({
  type: 'user',
  uuid: `r-${id}`,
  session_id: 's',
  parent_tool_use_id: null,
  message: {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: id, content, is_error }],
  },
});
const live = (msgs: object[]): AdapterState =>
  msgs.reduce<AdapterState>(
    (s, m) => reduceSdkMessage(s, m as SDKMessage).state,
    initialAdapterState(1),
  );
const tool = (items: Iterable<ChatItem>, id: string): ToolItem => {
  const it = [...items].find((x) => x.id === id);
  if (it?.kind !== 'tool') throw new Error(`no tool ${id}`);
  return it;
};
const label = (s: AdapterState, id: string) =>
  toolStateLabel(tool(s.items.values(), id));

describe('live', () => {
  it('a running command says running, a finished one nothing', () => {
    const s = live([call('a', 'm1'), call('b', 'm1'), result('a', 'ok')]);
    expect(label(s, 'a')).toBeNull();
    expect(label(s, 'b')).toBe('running');
    expect(
      toolStateLabel(shownTool(tool(s.items.values(), 'b'), 'running', 1)),
    ).toBe('running');
    expect(
      toolStateLabel(shownTool(tool(s.items.values(), 'b'), 'needs_you', 1)),
    ).toBe('running');
  });

  it('is stopped when its turn ends without a result, and the viewers are told', () => {
    const s = live([call('a', 'm1')]);
    const r = reduceSdkMessage(s, {
      type: 'result',
      subtype: 'error_during_execution',
    } as unknown as SDKMessage);
    expect(label(r.state, 'a')).toBe('stopped');
    expect(r.events[0]).toMatchObject({
      type: 'items',
      items: [{ id: 'a', status: 'error', stopped: true }],
    });
  });

  it('is stopped once a newer message arrives: a resumed turn left it behind', () => {
    expect(label(live([call('a', 'm1'), says('m2', 'On it.')]), 'a')).toBe(
      'stopped',
    );
  });

  it('a result that says interrupted, or a killed command, is stopped; a plain error failed', () => {
    for (const [text, want] of [
      [
        "[Tool call interrupted: the session ended before this call's result was recorded]",
        'stopped',
      ],
      ['[Request interrupted by user for tool use]', 'stopped'],
      ['Exit code 144\n##### deny', 'stopped'],
      ['Exit code 1\nno such file', 'failed'],
    ] as const)
      expect(label(live([call('a', 'm1'), result('a', text, true)]), 'a')).toBe(
        want,
      );
  });

  it('a late real result replaces stopped', () => {
    const s = stopRunning(live([call('a', 'm1')])).state;
    expect(label(s, 'a')).toBe('stopped');
    const done = reduceSdkMessage(s, result('a', 'ok') as SDKMessage).state;
    expect(tool(done.items.values(), 'a')).not.toHaveProperty('stopped');
    expect(label(done, 'a')).toBeNull();
  });
});

describe('reopened history', () => {
  const items = itemsFromHistory(
    [
      user('look at it'),
      call('a', 'm1'),
      user('you there?'),
      says('m2', 'Yes.'),
      call('z', 'm3'),
    ] as unknown as SessionMessage[],
    '/w',
  ).items;

  it('a call with a later message is stopped even while the session runs again', () => {
    expect(toolStateLabel(tool(items, 'a'))).toBe('stopped');
  });

  it('the last call is stopped when nothing runs', () => {
    const last = items.reduce((n, i) => Math.max(n, i.turn), 0);
    expect(toolStateLabel(shownTool(tool(items, 'z'), 'idle', last))).toBe(
      'stopped',
    );
    expect(toolStateLabel(shownTool(tool(items, 'z'), 'error', last))).toBe(
      'stopped',
    );
    expect(
      toolStateLabel(shownTool(tool(items, 'z'), 'running', last + 1)),
    ).toBe('stopped');
  });
});

it('a script is one line', () => {
  expect(oneLineTarget("cd /w || exit 1\ncat > x <<'E'\n  a\nE")).toBe(
    "cd /w || exit 1 cat > x <<'E' a E",
  );
  expect(oneLineTarget('x'.repeat(9000)).length).toBe(300);
});
