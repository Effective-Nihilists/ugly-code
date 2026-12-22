import { it, expect } from 'vitest';
import { transcriptSearch } from '../../../client/harness/ui/transcriptSearch';
import type { ChatItem } from '../../../shared/harness/types';

const tool: ChatItem = {
  kind: 'tool',
  name: 'Read',
  id: 'a',
  turn: 1,
  status: 'done',
  paths: ['notes/search.md'],
  input: { command: 'read project', password: 'hidden123' },
  blocks: [
    { kind: 'resource', text: 'table', href: 'https://example.com/records' },
  ],
};
it('matches paths, structured tool output and sanitized input', () => {
  for (const q of ['notes', 'records', 'project']) {
    expect(transcriptSearch(q)([tool])[0].excerpt).toContain(q);
  }
  expect(transcriptSearch('hidden123')([tool])).toEqual([]);
});
it('updates live matches while adding older pages once per message, newest first', () => {
  const find = transcriptSearch('table');
  const user: ChatItem = {
    kind: 'user',
    id: 'b',
    turn: 2,
    text: 'TABLE table',
  };
  expect(find([user])).toHaveLength(1);
  expect(find([tool, user]).map((h) => h.item.id)).toEqual(['b', 'a']);
  expect(
    find([tool, { ...user, text: 'another query' }]).map((h) => h.item.id),
  ).toEqual(['a']);
});
