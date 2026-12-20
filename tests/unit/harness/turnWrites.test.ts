import { describe, expect, it } from 'vitest';
import { turnWritePaths } from '../../../shared/harness/turnWrites';
import type { ChatItem } from '../../../shared/harness/types';

describe('turnWritePaths', () => {
  it("groups each turn's written files by turn, resolved against cwd", () => {
    const items: ChatItem[] = [
      { kind: 'user', id: 'u1', turn: 1, text: 'q' },
      {
        kind: 'tool',
        id: 't1',
        turn: 1,
        name: 'Write',
        input: {},
        status: 'done',
        paths: ['src/a.ts'],
      },
      {
        kind: 'tool',
        id: 't2',
        turn: 1,
        name: 'Edit',
        input: {},
        status: 'done',
        paths: ['/w/src/a.ts', '/w/b.ts'],
      },
      {
        kind: 'tool',
        id: 't3',
        turn: 2,
        name: 'Read',
        input: {},
        status: 'done',
        paths: [],
      },
      {
        kind: 'turnEnd',
        id: 'turnEnd-1',
        turn: 1,
        summary: '',
        paths: ['/w/zzz.ts'],
      },
    ];
    expect(turnWritePaths(items, '/w')).toEqual([
      { turn: 1, paths: ['/w/src/a.ts', '/w/b.ts'] },
    ]);
  });
});
