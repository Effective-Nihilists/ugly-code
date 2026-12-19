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
