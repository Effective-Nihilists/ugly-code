import { describe, expect, it } from 'vitest';
import {
  RELAY_TAG,
  RelayFrameSchema,
  RemoteCallInputSchema,
  defaultComputerName,
  RemoteSnapshotSchema,
  jsonBytes,
  makeComputerId,
  relayOriginAllowed,
  trimInput,
  trimSnapshot,
} from '../../../shared/harness/remote';
import type { ProxySnapshot } from '../../../shared/harness/types';

const device = { id: 'dev-0001-abcd', label: 'Safari on iPhone' };
const ids = {
  computerId: 'mbp-abcd1234',
  callId: 'call-0001-xyz',
  viewerId: 'view-0001-xyz',
};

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
      {
        r: RELAY_TAG,
        kind: 'call',
        ...ids,
        device,
        sessionId: 's1',
        method: 'send',
        payload: { text: 'hi' },
      },
      { r: RELAY_TAG, kind: 'reply', ...ids, ok: true, result: { a: 1 } },
      {
        r: RELAY_TAG,
        kind: 'event',
        computerId: ids.computerId,
        sessionId: 's1',
        run: 'run-0001',
        seq: 3,
        event: { type: 'streaming', text: 'x' },
      },
    ];
    for (const f of frames) expect(RelayFrameSchema.parse(f)).toEqual(f);
  });

  it('refuses an unknown method and a frame without the tag', () => {
    expect(
      RemoteCallInputSchema.safeParse({ ...ids, device, method: 'undoTurn' })
        .success,
    ).toBe(false);
    // Every call names the phone it came from (pairing).
    expect(
      RemoteCallInputSchema.safeParse({ ...ids, method: 'list' }).success,
    ).toBe(false);
    expect(
      RemoteCallInputSchema.safeParse({ ...ids, device, method: 'list' })
        .success,
    ).toBe(true);
    expect(
      RelayFrameSchema.safeParse({ kind: 'reply', ...ids, ok: true }).success,
    ).toBe(false);
  });

  it('refuses ids with odd characters', () => {
    expect(
      RemoteCallInputSchema.safeParse({
        ...ids,
        device,
        computerId: '../x',
        method: 'list',
      }).success,
    ).toBe(false);
    expect(
      RemoteCallInputSchema.safeParse({
        ...ids,
        device,
        sessionId: 'a/b',
        method: 'attach',
      }).success,
    ).toBe(false);
  });

  it('makes a readable, stable-format computer id', () => {
    expect(
      makeComputerId('Justin\u2019s MacBook Pro.local', () => 'AB12CD34EF'),
    ).toBe('justins-macbook-pro-ab12cd34');
    expect(makeComputerId('...', () => 'zz')).toBe('computer-zz000000');
    expect(defaultComputerName('studio-mac.local')).toBe('studio mac');
  });

  it('trims a snapshot to the newest items and cuts long tool output', () => {
    const items: ProxySnapshot['items'] = [];
    for (let i = 0; i < 200; i++)
      items.push({ kind: 'assistant', id: `a${i}`, turn: 1, text: `t${i}` });
    items.push({
      kind: 'tool',
      id: 't',
      turn: 1,
      name: 'Bash',
      input: {},
      status: 'done',
      resultText: 'x'.repeat(5000),
      paths: [],
    });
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

  it('a snapshot names the run its sequence numbers belong to', () => {
    expect(
      RemoteSnapshotSchema.safeParse({ snap: snap([]), seq: 0, trimmed: false })
        .success,
    ).toBe(false);
    expect(
      RemoteSnapshotSchema.safeParse({
        snap: snap([]),
        seq: 0,
        trimmed: false,
        run: 'run-0001',
      }).success,
    ).toBe(true);
  });

  it('cuts long strings in a tool input but keeps the path and a preview', () => {
    const big = 'x'.repeat(120 * 1024);
    const t = trimInput({
      file_path: '/w/big.ts',
      content: big,
      nested: { more: big },
      n: 3,
    });
    expect(t['file_path']).toBe('/w/big.ts');
    expect(t['n']).toBe(3);
    expect(
      typeof t['content'] === 'string' && t['content'].startsWith('xxxx'),
    ).toBe(true);
    expect(
      typeof t['content'] === 'string' && t['content'].length,
    ).toBeLessThan(2100);
    expect(String(t['content'])).toContain('more characters');
    expect(jsonBytes(t)).toBeLessThan(5000);
  });

  it('trims a 120 KB Write approval and tool item to fit a frame', () => {
    const big = 'y'.repeat(120 * 1024);
    const s = snap([
      {
        kind: 'tool',
        id: 't1',
        turn: 1,
        name: 'Write',
        input: { file_path: '/w/a.ts', content: big },
        status: 'running',
        paths: [],
      },
    ]);
    s.pending = [
      {
        id: 't1',
        toolName: 'Write',
        input: { file_path: '/w/a.ts', content: big },
        askedAt: 1,
        canAlwaysAllow: false,
      },
    ];
    const r = trimSnapshot(s);
    expect(r.trimmed).toBe(true);
    expect(jsonBytes(r.snap)).toBeLessThan(10_000);
    expect(r.snap.pending[0]?.input['file_path']).toBe('/w/a.ts');
    expect(r.snap.pending[0]?.id).toBe('t1');
  });

  it('a computer link connects only to production or a local dev server', () => {
    expect(relayOriginAllowed('https://code.ugly.bot')).toBe(true);
    expect(relayOriginAllowed('http://localhost:4321')).toBe(true);
    expect(relayOriginAllowed('http://127.0.0.1:4650')).toBe(true);
    expect(relayOriginAllowed('https://evil.example')).toBe(false);
    expect(relayOriginAllowed('http://code.ugly.bot')).toBe(false);
    expect(relayOriginAllowed('http://localhost.evil.example')).toBe(false);
    expect(relayOriginAllowed('not a url')).toBe(false);
  });
});
