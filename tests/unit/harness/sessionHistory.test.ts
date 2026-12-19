import { describe, expect, it, vi } from 'vitest';
import { readHistory } from '../../../client/harness/index/sessionHistory';

describe('readHistory', () => {
  it('returns an error result for a bad payload instead of throwing', async () => {
    const get = vi.fn();
    const r = await readHistory(get, { sessionId: '' });
    expect('error' in r).toBe(true);
    expect(get).not.toHaveBeenCalled();
  });
  it('rebuilds items from the transcript', async () => {
    const get = vi.fn(async () => [
      { type: 'user', uuid: 'u1', session_id: 's', parent_tool_use_id: null, message: { role: 'user', content: 'hello' } },
    ]);
    const r = await readHistory(get as never, { sessionId: 's', cwd: '/r' });
    expect(get).toHaveBeenCalledWith('s', '/r');
    expect('items' in r && r.items[0]).toMatchObject({ kind: 'user', text: 'hello' });
  });
  it('turns a read failure into an error result', async () => {
    const r = await readHistory(async () => { throw new Error('boom'); }, { sessionId: 's', cwd: '/r' });
    expect(r).toEqual({ error: 'boom' });
  });
});

describe('readHistory stamps', () => {
  const msgs = async () => [
    { type: 'user', uuid: 'u1', session_id: 's', parent_tool_use_id: null, message: { role: 'user', content: 'hello' } },
  ];
  it('skips the parse when size and mtime are unchanged', async () => {
    const get = vi.fn(msgs);
    const stamp = async () => ({ size: 10, mtimeMs: 5 });
    const first = await readHistory(get as never, { sessionId: 's', cwd: '/r' }, stamp);
    expect('stamp' in first && first.stamp).toEqual({ size: 10, mtimeMs: 5 });
    const again = await readHistory(get as never, { sessionId: 's', cwd: '/r', since: { size: 10, mtimeMs: 5 } }, stamp);
    expect(again).toEqual({ unchanged: true });
    expect(get).toHaveBeenCalledTimes(1);
    const grown = await readHistory(get as never, { sessionId: 's', cwd: '/r', since: { size: 9, mtimeMs: 5 } }, stamp);
    expect('items' in grown).toBe(true);
    expect(get).toHaveBeenCalledTimes(2);
  });
});
