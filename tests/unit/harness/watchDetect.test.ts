import { describe, expect, it } from 'vitest';
import { findWatchedSessions } from '../../../client/harness/index/watchDetect';

const A = '0a1b2c3d-1111-2222-3333-444455556666';
const B = '9f8e7d6c-aaaa-bbbb-cccc-ddddeeeeffff';
const NOW = 10_000_000;
const none = new Map<string, number>();

describe('findWatchedSessions', () => {
  it('classifies a terminal-run session as watch_only', () => {
    const ps = `  123 /Users/a/.local/bin/claude --resume ${A}\n  7 /bin/zsh -l`;
    expect([...findWatchedSessions(ps, none, new Set(), NOW)]).toEqual([A]);
  });
  it('accepts the other id forms', () => {
    const ps = [
      `1 claude --resume=${A}`,
      `2 /x/claude --session-id ${B}`,
      `3 claude -r ${'11111111-2222-3333-4444-555555555555'}`,
    ].join('\n');
    expect(findWatchedSessions(ps, none, new Set(), NOW).size).toBe(3);
  });
  it('ignores a process that is not claude', () => {
    const ps = `1 vim notes-claude.txt --resume ${A}\n2 /x/claude-helper --resume ${B}\n3 grep claude --resume ${A}x`;
    expect(findWatchedSessions(ps, none, new Set(), NOW).size).toBe(0);
  });
  it('recent write without a process is watch_only', () => {
    const recent = new Map([[A, NOW - 59_000], [B, NOW - 61_000]]);
    expect([...findWatchedSessions('', recent, new Set(), NOW)]).toEqual([A]);
  });
  it('our own live proxy is never watch_only', () => {
    const ps = `1 /x/claude --resume ${A}`;
    const recent = new Map([[A, NOW - 1000]]);
    expect(findWatchedSessions(ps, recent, new Set([A]), NOW).size).toBe(0);
  });
});
