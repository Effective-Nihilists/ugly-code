import { describe, expect, it } from 'vitest';
import {
  findWatchedSessions,
  otherWritersOf,
  parseLsofCwds,
  pidsWithoutSessionId,
} from '../../../client/harness/index/watchDetect';

const A = '0a1b2c3d-1111-2222-3333-444455556666';
const B = '9f8e7d6c-aaaa-bbbb-cccc-ddddeeeeffff';
const NOW = 10_000_000;
const none = new Map<string, number>();
const ids = (m: Map<string, string>) => [...m.keys()];

describe('findWatchedSessions', () => {
  it('classifies a terminal-run session as watch_only', () => {
    const ps = `  123 1 /Users/a/.local/bin/claude --resume ${A}\n  7 1 /bin/zsh -l`;
    const w = findWatchedSessions(ps, none, new Set(), NOW);
    expect(ids(w)).toEqual([A]);
    expect(w.get(A)).toBe('terminal');
  });
  it('accepts the other id forms', () => {
    const ps = [
      `1 1 claude --resume=${A}`,
      `2 1 /x/claude --session-id ${B}`,
      `3 1 claude -r ${'11111111-2222-3333-4444-555555555555'}`,
    ].join('\n');
    expect(findWatchedSessions(ps, none, new Set(), NOW).size).toBe(3);
  });
  it('ignores a process that is not claude', () => {
    const ps = `1 1 vim notes-claude.txt --resume ${A}\n2 1 /x/claude-helper --resume ${B}\n3 1 grep claude --resume ${A}x`;
    expect(findWatchedSessions(ps, none, new Set(), NOW).size).toBe(0);
  });
  it('recent write without a process is watch_only', () => {
    const recent = new Map([[A, NOW - 59_000], [B, NOW - 61_000]]);
    expect(ids(findWatchedSessions('', recent, new Set(), NOW))).toEqual([A]);
  });
  it('our own live proxy is never watch_only', () => {
    const ps = `1 1 /x/claude --resume ${A}`;
    const recent = new Map([[A, NOW - 1000]]);
    expect(findWatchedSessions(ps, recent, new Set([A]), NOW).size).toBe(0);
  });
  it('a claude with no session id in the same folder makes the folder\'s sessions maybe_terminal', () => {
    const cwds = new Map([[A, '/repo'], [B, '/other']]);
    const w = findWatchedSessions('', none, new Set(), NOW, new Set(['/repo']), cwds);
    expect([...w.entries()]).toEqual([[A, 'maybe_terminal']]);
  });
});

describe('process helpers', () => {
  it('pidsWithoutSessionId lists plain claude, -c and the picker, not id-bearing or grep', () => {
    const ps = [
      `10 1 claude`,
      `11 1 /usr/local/bin/claude -c`,
      `12 1 claude -r`,
      `13 1 claude --resume ${A}`,
      `14 1 grep claude`,
      `15 1 node /x/bin/claude`,
      `16 1 /ext/claude --output-format stream-json --input-format stream-json`,
      `17 1 /ext/claude --input-format stream-json --continue`,
    ].join('\n');
    expect(pidsWithoutSessionId(ps)).toEqual([10, 11, 12, 15, 17]);
  });
  it('parses lsof -Fn cwd output', () => {
    expect([...parseLsofCwds('p10\nfcwd\nn/repo\np11\nfcwd\nn/other dir\n')]).toEqual(['/repo', '/other dir']);
  });
  it('otherWritersOf ignores our own SDK child but sees a terminal on the same session', () => {
    const ours = `500 400 /x/claude --resume ${A}\n400 1 node task.js`;
    expect(otherWritersOf(ours, A, 400)).toBe(false);
    expect(otherWritersOf(`${ours}\n900 800 /x/claude --resume ${A}\n800 1 -zsh`, A, 400)).toBe(true);
    expect(otherWritersOf(`${ours}\n900 800 /x/claude --resume ${B}`, A, 400)).toBe(false);
  });
  it('an SDK-driven claude (stream-json input) is never taken for a terminal, even if not our child', () => {
    const sdkChild = `500 1 /x/claude --output-format stream-json --verbose --input-format stream-json --resume ${A}`;
    expect(otherWritersOf(sdkChild, A, 400)).toBe(false);
  });
});
