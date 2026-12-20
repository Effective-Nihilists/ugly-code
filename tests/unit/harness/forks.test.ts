import type { SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import { describe, expect, it } from 'vitest';
import {
  lastAssistantTextAfterTurn,
  lastUuidOfTurn,
} from '../../../client/harness/claude/adapter';
import {
  canFork,
  forkerFor,
  registerForker,
} from '../../../client/harness/forks/forkers';
import {
  ForkRecordSchema,
  type ConversationForker,
} from '../../../shared/harness/forks';

const base = {
  session_id: 's',
  parent_tool_use_id: null,
  parent_agent_id: null,
};
function user(uuid: string, content: unknown): SessionMessage {
  return {
    ...base,
    type: 'user',
    uuid,
    message: { role: 'user', content },
  } as unknown as SessionMessage;
}
function asst(uuid: string, content: unknown[]): SessionMessage {
  return {
    ...base,
    type: 'assistant',
    uuid,
    message: { role: 'assistant', content },
  } as unknown as SessionMessage;
}
const use = (id: string) => ({ type: 'tool_use', id, name: 'Read', input: {} });
const res = (id: string) => [
  { type: 'tool_result', tool_use_id: id, content: 'ok' },
];
const text = (t: string) => ({ type: 'text', text: t });

const three: SessionMessage[] = [
  user('u1', 'one'),
  asst('a1', [use('t1')]),
  user('r1', res('t1')),
  asst('a1b', [text('done one')]),
  user('u2', 'two'),
  asst('a2', [use('t2')]),
  user('r2', res('t2')),
  asst('a2b', [text('done two')]),
  user('u3', 'three'),
  asst('a3', [text('done three')]),
];

describe('lastUuidOfTurn', () => {
  it('returns the last message of turn 2', () => {
    expect(lastUuidOfTurn(three, 2)).toBe('a2b');
    expect(lastUuidOfTurn(three, 1)).toBe('a1b');
    expect(lastUuidOfTurn(three, 3)).toBe('a3');
  });
  it('returns null past the last turn', () => {
    expect(lastUuidOfTurn(three, 4)).toBeNull();
  });
});

describe('lastAssistantTextAfterTurn', () => {
  it('reads the last reply after the fork point', () => {
    expect(lastAssistantTextAfterTurn(three, 1)).toBe('done three');
    expect(lastAssistantTextAfterTurn(three, 3)).toBe('');
  });
});

const record = {
  forkId: 'f1',
  harness: 'claude',
  sourceSessionId: 's1',
  rootSessionId: 's1',
  sourceTurn: 2,
  repoRoot: '/repo',
  sourceCwd: '/repo',
  cwd: '/home/u/.ugly-code/forks/f1',
  worktree: '/home/u/.ugly-code/forks/f1',
  baseCommit: 'abc',
  baseIsTurnEnd: true,
  title: 't',
  createdAt: 1,
  status: 'active',
};

describe('ForkRecordSchema', () => {
  it('accepts an absolute worktree', () => {
    expect(ForkRecordSchema.safeParse(record).success).toBe(true);
  });
  it('rejects a relative worktree path', () => {
    expect(
      ForkRecordSchema.safeParse({ ...record, worktree: '../forks/f1' })
        .success,
    ).toBe(false);
  });
});

describe('forker registry', () => {
  const mk = (n: string): ConversationForker => ({
    harness: 'codex',
    fork: () => Promise.resolve({ sessionId: n }),
  });
  it("forkerFor('codex') is undefined until registered", () => {
    expect(forkerFor('codex')).toBeUndefined();
    expect(canFork('codex')).toBe(false);
  });
  it('registerForker replaces by harness', async () => {
    registerForker(mk('one'));
    registerForker(mk('two'));
    const f = forkerFor('codex');
    expect(canFork('codex')).toBe(true);
    expect(
      await f?.fork({
        sourceSessionId: 'x',
        sourceCwd: '/',
        turn: 0,
        title: '',
        newCwd: '/',
      }),
    ).toEqual({ sessionId: 'two' });
  });
});
