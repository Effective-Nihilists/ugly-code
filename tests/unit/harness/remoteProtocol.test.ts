import { describe, expect, it } from 'vitest';
import {
  RELAY_TAG,
  RelayFrameSchema,
  RemoteCallInputSchema,
  defaultComputerName,
  jsonBytes,
  makeComputerId,
  trimSnapshot,
} from '../../../shared/harness/remote';
import type { ProxySnapshot } from '../../../shared/harness/types';

const ids = { computerId: 'mbp-abcd1234', callId: 'call-0001-xyz', viewerId: 'view-0001-xyz' };

function snap(items: ProxySnapshot['items']): ProxySnapshot {
  return {
    sessionId: 's1',
    cwd: '/w',
    harness: 'claude',
    state: 'idle',
    items,
    pending: [],
    streamingText: '',
    usage: {},
    slashCommands: [],
    model: '',
    turn: 1,
    queued: [],
  };
}

describe('relay protocol', () => {
  it('round-trips call, reply and event frames', () => {
    const frames = [
      { r: RELAY_TAG, kind: 'call', ...ids, sessionId: 's1', method: 'send', payload: { text: 'hi' } },
      { r: RELAY_TAG, kind: 'reply', ...ids, ok: true, result: { a: 1 } },
      { r: RELAY_TAG, kind: 'event', computerId: ids.computerId, sessionId: 's1', seq: 3, event: { type: 'streaming', text: 'x' } },
    ];
    for (const f of frames) expect(RelayFrameSchema.parse(f)).toEqual(f);
  });

  it('refuses an unknown method and a frame without the tag', () => {
    expect(RemoteCallInputSchema.safeParse({ ...ids, method: 'undoTurn' }).success).toBe(false);
    expect(RelayFrameSchema.safeParse({ kind: 'reply', ...ids, ok: true }).success).toBe(false);
  });

  it('refuses ids with odd characters', () => {
    expect(RemoteCallInputSchema.safeParse({ ...ids, computerId: '../x', method: 'list' }).success).toBe(false);
    expect(RemoteCallInputSchema.safeParse({ ...ids, sessionId: 'a/b', method: 'attach' }).success).toBe(false);
  });

  it('makes a readable, stable-format computer id', () => {
    expect(makeComputerId('Justin\u2019s MacBook Pro.local', () => 'AB12CD34EF')).toBe('justins-macbook-pro-ab12cd34');
    expect(makeComputerId('...', () => 'zz')).toBe('computer-zz000000');
    expect(defaultComputerName('studio-mac.local')).toBe('studio mac');
  });

  it('trims a snapshot to the newest items and cuts long tool output', () => {
    const items: ProxySnapshot['items'] = [];
    for (let i = 0; i < 200; i++) items.push({ kind: 'assistant', id: `a${i}`, turn: 1, text: `t${i}` });
    items.push({ kind: 'tool', id: 't', turn: 1, name: 'Bash', input: {}, status: 'done', resultText: 'x'.repeat(5000), paths: [] });
    const r = trimSnapshot(snap(items));
    expect(r.trimmed).toBe(true);
    expect(r.snap.items).toHaveLength(150);
    const last = r.snap.items.at(-1);
    expect(last?.kind === 'tool' && last.resultText?.length).toBe(2003);
  });

  it('leaves a small snapshot alone', () => {
    const s = snap([{ kind: 'user', id: 'u', turn: 1, text: 'hi' }]);
    const r = trimSnapshot(s);
    expect(r).toEqual({ snap: s, trimmed: false });
    expect(jsonBytes({ a: '\u00e9' })).toBe(10);
  });
});
