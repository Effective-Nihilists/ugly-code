import { describe, expect, it } from 'vitest';
import {
  groupToolRuns,
  toolGroupSummary,
} from '../../../client/harness/ui/toolText';
import type { ChatItem } from '../../../shared/harness/types';

type Tool = Extract<ChatItem, { kind: 'tool' }>;
const tool = (
  id: string,
  name: string,
  status: Tool['status'] = 'done',
  turn = 1,
): Tool => ({
  kind: 'tool',
  id,
  turn,
  name,
  input: { command: 'ls' },
  status,
  paths: [],
});
const text = (id: string, turn = 1): ChatItem => ({
  kind: 'assistant',
  id,
  turn,
  text: id,
});

describe('toolGroupSummary', () => {
  it('counts by kind in the order they first ran', () => {
    expect(
      toolGroupSummary([
        tool('1', 'Bash'),
        tool('2', 'Read'),
        tool('3', 'Bash'),
        tool('4', 'Edit'),
        tool('5', 'Read'),
        tool('6', 'Bash'),
      ]),
    ).toBe('Ran 3 commands, read 2 files, edited 1 file');
  });

  it('one of a kind is singular; searches and other tools read plainly', () => {
    expect(toolGroupSummary([tool('1', 'Bash')])).toBe('Ran 1 command');
    expect(
      toolGroupSummary([
        tool('1', 'Grep'),
        tool('2', 'Glob'),
        tool('3', 'WebFetch'),
        tool('4', 'WebFetch'),
        tool('5', 'Write'),
      ]),
    ).toBe('Searched 2 times, used WebFetch 2 times, edited 1 file');
    expect(toolGroupSummary([tool('1', 'TodoWrite')])).toBe('Used TodoWrite');
  });
});

describe('groupToolRuns', () => {
  it('folds runs of tools into one group, keeping other items in place', () => {
    const rows = groupToolRuns([
      text('a'),
      tool('t1', 'Bash'),
      tool('t2', 'Read'),
      text('b'),
      tool('t3', 'Bash'),
    ]);
    expect(
      rows.map((r) =>
        r.kind === 'tools'
          ? `tools:${r.tools.map((t) => t.id).join('+')}`
          : r.item.id,
      ),
    ).toEqual(['a', 'tools:t1+t2', 'b', 'tools:t3']);
  });

  it('a group is keyed by its first tool, so it keeps its place as it grows', () => {
    const one = groupToolRuns([tool('t1', 'Bash')]);
    const two = groupToolRuns([tool('t1', 'Bash'), tool('t2', 'Bash')]);
    expect(one[0]?.id).toBe(two[0]?.id);
  });

  it('a new turn starts a new group', () => {
    const rows = groupToolRuns([
      tool('t1', 'Bash', 'done', 1),
      tool('t2', 'Bash', 'done', 2),
    ]);
    expect(rows).toHaveLength(2);
  });
});
