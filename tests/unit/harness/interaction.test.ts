import { expect, it } from 'vitest';
import { PendingQueue } from '../../../client/harness/proxy/pendingQueue';
import { agentActivity } from '../../../client/harness/proxy/agentActivity';
import { agentSummary } from '../../../client/harness/ui/homeModel';
import { pageTransfer, readChunks } from '../../../shared/harness/historyPage';
import { safeAuthUrl, formContent } from '../../../shared/harness/elicitation';
import type { SubagentItem } from '../../../shared/harness/types';

it('keeps a long link intact across phone chunks and isolates readers', async () => {
  const send = pageTransfer();
  const text = '🪴'.repeat(25000) + ' https://example.com/end';
  const page = {
    items: [{ id: 'hello', turn: 4, kind: 'assistant' as const, text }],
    more: false,
  };
  const read = async () => page;
  const first = await send({ before: 'hello' }, 'one', read);
  expect(first.done).toBe(false);
  await expect(
    send({ token: first.token, offset: 1 }, 'two', read),
  ).rejects.toThrow('expired');
  expect(
    await readChunks((req) => send(req, 'one', read), 'hello', true),
  ).toEqual(page);
});
it('keeps queued messages in order and refuses stale edits', () => {
  const q = new PendingQueue();
  q.push('one');
  q.push('two');
  const expected = [...q.entries];
  q.edit({ expected, index: 1, change: { move: 'up' } });
  expect(q.entries).toEqual(['two', 'one']);
  expect(() =>
    q.edit({ expected, index: 0, change: { remove: true } }),
  ).toThrow('changed');
  q.edit({ expected: [...q.entries], index: 0, change: { text: 'edited' } });
  expect(q.prepare()).toBe('edited');
  expect(() =>
    q.edit({ expected: ['one'], index: 0, change: { remove: true } }),
  ).toThrow('changed');
});
it('lists nested agents once and counts only running agents', () => {
  const a: SubagentItem = {
    kind: 'subagent',
    id: 'a',
    status: 'running',
    prompt: 'private',
    description: 'Review',
    background: true,
    turn: 1,
    toolUses: 2,
  };
  const parent = new Map([['a', a]]);
  const nested = new Map<string, SubagentItem>([
    ['a', a],
    ['b', { ...a, id: 'b', description: 'Tests' }],
    ['c', { ...a, id: 'c', status: 'done' }],
  ]);
  const status = agentActivity(parent, [{ items: nested }]);
  expect(status.agentRows).toEqual([
    { id: 'a', description: 'Review', status: 'running' },
    { id: 'b', description: 'Tests', status: 'running' },
    { id: 'c', description: 'Review', status: 'done' },
  ]);
  expect(agentSummary(status)).toBe(' · 2 subagents · Review, Tests');
});
it('checks MCP forms and disallows executable URLs', () => {
  const schema = {
    properties: {
      project: { type: 'string', enum: ['App', 'Studio'] },
      send: { type: 'boolean' },
    },
    required: ['project'],
  };
  expect(formContent(schema, { project: 'Other' })).toBeNull();
  expect(formContent(schema, { project: 'App', send: 'false' })).toEqual({
    project: 'App',
    send: false,
  });
  expect(safeAuthUrl('javascript:alert(1)')).toBeUndefined();
  expect(safeAuthUrl('https://example.com/auth')).toBe(
    'https://example.com/auth',
  );
});
