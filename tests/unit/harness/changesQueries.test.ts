import { describe, expect, it } from 'vitest';
import {
  parseCommitLog,
  COMMIT_LOG_FORMAT,
} from '../../../client/harness/git/commitLog';
import {
  handleCommits,
  handleDiff,
  handleTurns,
  capDiff,
} from '../../../client/harness/git/changesQueries';

describe('parseCommitLog', () => {
  it('parses records split by unit and record separators', () => {
    const out =
      'abc1234\x1fFix: a | b\x1fAda\x1f2026-12-01T10:00:00+00:00\x1e\nfff0001\x1fSecond\nline?\x1fBo\x1f2026-12-02T10:00:00+00:00\x1e\n';
    expect(parseCommitLog(out)).toEqual([
      {
        sha: 'abc1234',
        subject: 'Fix: a | b',
        author: 'Ada',
        date: '2026-12-01T10:00:00+00:00',
      },
      {
        sha: 'fff0001',
        subject: 'Second\nline?',
        author: 'Bo',
        date: '2026-12-02T10:00:00+00:00',
      },
    ]);
  });
  it('skips malformed records and empty output', () => {
    expect(parseCommitLog('')).toEqual([]);
    expect(parseCommitLog('fatal: not a git repository\x1e')).toEqual([]);
  });
  it('uses an unambiguous format', () => {
    expect(COMMIT_LOG_FORMAT).toContain('%x1f');
    expect(COMMIT_LOG_FORMAT).toContain('%x1e');
  });
});

describe('payload validation returns an error result and never throws', () => {
  it('turns', async () => {
    expect(await handleTurns(null)).toHaveProperty('error');
    expect(await handleTurns({ cwd: '/x' })).toHaveProperty('error');
  });
  it('diff', async () => {
    expect(
      await handleDiff({ cwd: '/x', sessionId: 's', scope: { kind: 'nope' } }),
    ).toHaveProperty('error');
    expect(
      await handleDiff({ cwd: '/x', sessionId: 's', scope: { kind: 'turn' } }),
    ).toHaveProperty('error');
    expect(await handleDiff('x')).toHaveProperty('error');
  });
  it('commits', async () => {
    expect(await handleCommits({})).toHaveProperty('error');
  });
});

describe('capDiff', () => {
  it('passes small diffs through', () => {
    expect(capDiff('a\nb\n', 100)).toEqual({ diff: 'a\nb\n' });
  });
  it('truncates at a line boundary and marks truncated', () => {
    expect(capDiff('aaaa\nbbbb\ncccc\n', 11)).toEqual({
      diff: 'aaaa\nbbbb\n',
      truncated: true,
    });
  });
});

import {
  defaultPill,
  missingTurn,
  pillsFor,
  scopeOf,
  shownRepos,
} from '../../../client/harness/ui/ChangesView';
describe('pillsFor', () => {
  it('labels a missing scope turn as Last turn', () => {
    expect(pillsFor([1, 2], 7)[0].label).toBe('Turn 7');
    expect(pillsFor([1, 2], 1)[0].label).toBe('Turn 1');
    expect(pillsFor([1, 2], 2)[0].label).toBe('Last turn');
  });
});

describe('a turn without a snapshot', () => {
  it('is reported, never swapped for the last turn', () => {
    expect(missingTurn([1, 2], 7)).toBe(7);
    expect(missingTurn([1, 2], 1)).toBeNull();
    expect(scopeOf('turn', [1, 2], 7, null)).toBeNull();
    expect(scopeOf('turn', [1, 2], 1, null)).toEqual({ kind: 'turn', turn: 1 });
    expect(scopeOf('turn', [1, 2], undefined, null)).toEqual({
      kind: 'lastTurn',
    });
  });
});

describe("a session's own changes come first", () => {
  it('without turn refs: This session, then the whole repo, then a commit', () => {
    expect(pillsFor([], undefined).map((p) => [p.id, p.label])).toEqual([
      ['written', 'This session'],
      ['uncommitted', 'All uncommitted'],
      ['commit', 'Pick a commit'],
    ]);
    expect(defaultPill([])).toBe('written');
    expect(defaultPill([1])).toBe('turn');
    expect(scopeOf('written', [], undefined, null, ['/w/a/x.ts'])).toEqual({
      kind: 'written',
      paths: ['/w/a/x.ts'],
    });
  });
  it('a repo the session never wrote to starts on the whole repo', () => {
    expect(defaultPill([], false)).toBe('uncommitted');
  });
  it('lists only repos the session wrote to unless all are asked for', () => {
    const repos = [
      { root: '/w/studio', touched: 2, dirty: 8 },
      { root: '/w/keys', touched: 0, dirty: 4 },
    ];
    expect(shownRepos(repos, false).map((r) => r.root)).toEqual(['/w/studio']);
    expect(shownRepos(repos, true).map((r) => r.root)).toEqual([
      '/w/studio',
      '/w/keys',
    ]);
  });
});
