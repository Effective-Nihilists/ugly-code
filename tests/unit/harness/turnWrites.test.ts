import { describe, expect, it } from 'vitest';
import {
  sessionWrittenPaths,
  turnWritePaths,
} from '../../../shared/harness/turnWrites';
import type { ChatItem } from '../../../shared/harness/types';
import { AiScanRequestSchema } from '../../../shared/harness/aiCommentSchemas';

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

  it('stays inside the scan request caps (5000 turns, 5000 paths a turn), newest kept', () => {
    const items: ChatItem[] = Array.from({ length: 5002 }, (_, i) => ({
      kind: 'tool' as const,
      id: `t${i}`,
      turn: i + 1,
      name: 'Write',
      input: {},
      status: 'done' as const,
      paths: [`/w/f${i}.ts`],
    }));
    items.push({
      kind: 'tool',
      id: 'many',
      turn: 5002,
      name: 'Write',
      input: {},
      status: 'done',
      paths: Array.from({ length: 6000 }, (_, i) => `/w/m${i}.ts`),
    });
    const out = turnWritePaths(items, '/w');
    expect(out).toHaveLength(5000);
    expect(out[0]?.turn).toBe(3);
    expect(out.at(-1)?.paths).toHaveLength(5000);
    expect(
      AiScanRequestSchema.safeParse({
        cwd: '/w',
        sessionId: 's',
        agentPaths: [],
        turnPaths: out,
      }).success,
    ).toBe(true);
  });
});

describe('sessionWrittenPaths', () => {
  it("is the session's own writes: tool paths only, failed writes and turn rows left out", () => {
    const items: ChatItem[] = [
      {
        kind: 'tool',
        id: 't1',
        turn: 1,
        name: 'Write',
        input: {},
        status: 'done',
        paths: ['app/a.ts'],
      },
      {
        kind: 'tool',
        id: 't2',
        turn: 1,
        name: 'Edit',
        input: {},
        status: 'error',
        paths: ['/w/app/failed.ts'],
      },
      {
        kind: 'tool',
        id: 't3',
        turn: 2,
        name: 'Edit',
        input: {},
        status: 'running',
        paths: ['/w/app/a.ts', '/w/lib/b.ts'],
      },
      {
        kind: 'turnEnd',
        id: 'turnEnd-1',
        turn: 1,
        paths: ['/w/keys/someone-else.txt'],
      },
    ];
    expect(sessionWrittenPaths(items, '/w')).toEqual([
      '/w/app/a.ts',
      '/w/lib/b.ts',
    ]);
  });
});
