import { afterEach, describe, expect, it, vi } from 'vitest';
import { forkableHarness } from '../../../client/harness/forks/forkers';
import {
  CODEX_FORK_NEEDS_A_TURN,
  FORK_TURNS_UNKNOWN,
  forkBlockedReason,
} from '../../../shared/harness/forks';
import {
  forkMark,
  forksLabel,
  pillLabel,
} from '../../../client/harness/ui/ForksPill';
import { forkHeading } from '../../../client/harness/ui/ForkPopup';
import {
  stashSend,
  takeSend,
} from '../../../client/harness/ui/sessionController';
import {
  familyOf,
  memberCwd,
  sourceSide,
  unseenDoneForks,
} from '../../../client/harness/ui/useForks';
import type { ForkRecord } from '../../../shared/harness/forks';
import { parseUrl } from 'ugly-app/shared';
import { pages } from '../../../shared/pages';

function rec(over: Partial<ForkRecord>): ForkRecord {
  return {
    forkId: 'f1',
    harness: 'claude',
    sourceSessionId: 'root',
    rootSessionId: 'root',
    sourceTurn: 1,
    repoRoot: '/r',
    sourceCwd: '/r',
    cwd: '/w/f1',
    worktree: '/w/f1',
    baseCommit: 'c',
    baseIsTurnEnd: true,
    title: 't',
    createdAt: 1,
    status: 'active',
    ...over,
  };
}

describe('forks on the session page', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('both harnesses fork from the page', () => {
    expect(forkableHarness('claude')).toBe(true);
    expect(forkableHarness('codex')).toBe(true);
  });

  it('a Codex fork is never offered from turn 0, nor from a session with uncounted turns', () => {
    expect(forkBlockedReason('codex', 0)).toBe(CODEX_FORK_NEEDS_A_TURN);
    expect(forkBlockedReason('codex', 1)).toBeUndefined();
    expect(forkBlockedReason('claude', 0)).toBeUndefined();
    expect(forkBlockedReason('codex', 3, 'turns unknown')).toBe(
      FORK_TURNS_UNKNOWN,
    );
    expect(forkBlockedReason('claude', 3, 'turns unknown')).toBe(
      FORK_TURNS_UNKNOWN,
    );
  });

  it('the family is found through the open session’s own record', () => {
    const all = [
      rec({ forkId: 'f2', createdAt: 2 }),
      rec({ forkId: 'f1', createdAt: 1 }),
      rec({
        forkId: 'f3',
        sourceSessionId: 'f1',
        sourceCwd: '/w/f1',
        createdAt: 3,
      }),
      rec({ forkId: 'x', rootSessionId: 'other' }),
    ];
    const ids = (fs: ForkRecord[]): string[] => fs.map((f) => f.forkId);
    // On the root: every fork, no root row.
    const fromRoot = familyOf(all, 'root');
    expect(ids(fromRoot.forks)).toEqual(['f1', 'f2', 'f3']);
    expect(fromRoot.root).toBeNull();
    // On a fork of a fork: the rest of the family, and the root in its own folder.
    const fromF3 = familyOf(all, 'f3');
    expect(ids(fromF3.forks)).toEqual(['f1', 'f2']);
    expect(fromF3.root).toEqual({ sessionId: 'root', cwd: '/r' });
    expect(familyOf(all, 'lonely')).toEqual({ forks: [], root: null });
  });

  it('a fork without a direct sibling still finds the root through the repo', () => {
    const all = [
      rec({
        forkId: 'g',
        sourceSessionId: 'gone',
        sourceCwd: '/w/gone',
        repoRoot: '/repo',
      }),
    ];
    expect(familyOf(all, 'g').root).toEqual({
      sessionId: 'root',
      cwd: '/repo',
    });
  });

  it('members are located in their worktree while active, the main folder after Keep', () => {
    const f1 = rec({ forkId: 'f1', cwd: '/w/f1', sourceCwd: '/r' });
    const kept = rec({
      forkId: 'f1',
      status: 'kept',
      worktree: '/w/f1',
      cwd: '/w/f1/pkg',
      repoRoot: '/r',
      // Forked from another fork: never that one's worktree.
      sourceCwd: '/w/f0/pkg',
    });
    expect(memberCwd(f1)).toBe('/w/f1');
    expect(memberCwd(kept)).toBe('/r/pkg');
    const f3 = rec({ forkId: 'f3', sourceSessionId: 'f1', sourceCwd: '/w/f1' });
    const here = { sessionId: 'f3', cwd: '/w/f3' };
    expect(sourceSide(f3, [f1, f3], here)).toEqual({
      sessionId: 'f1',
      cwd: '/w/f1',
    });
    expect(sourceSide(f3, [kept, f3], here)).toEqual({
      sessionId: 'f1',
      cwd: '/r/pkg',
    });
    // From the source's own page: its own folder.
    expect(sourceSide(f3, [f1, f3], { sessionId: 'f1', cwd: '/x' })).toEqual({
      sessionId: 'f1',
      cwd: '/x',
    });
    // A source with no record is the root: the fork's sourceCwd.
    expect(sourceSide(f1, [f1], here)).toEqual({
      sessionId: 'root',
      cwd: '/r',
    });
  });

  it('a fork is unseen when its last turn ended after you looked, and it is not busy', () => {
    const forks = [
      rec({ forkId: 'a' }),
      rec({ forkId: 'b' }),
      rec({ forkId: 'c' }),
    ];
    const live = [
      {
        sessionId: 'a',
        state: 'idle' as const,
        pending: 0,
        lastTurnEndedAt: 100,
      },
      {
        sessionId: 'b',
        state: 'idle' as const,
        pending: 0,
        lastTurnEndedAt: 50,
      },
      {
        sessionId: 'c',
        state: 'running' as const,
        pending: 0,
        lastTurnEndedAt: 100,
      },
    ];
    expect([
      ...unseenDoneForks(forks, live, { since: 0, seen: { b: 60 } }),
    ]).toEqual(['a']);
    expect(unseenDoneForks(forks, live, null).size).toBe(0);
    expect(unseenDoneForks(forks, live, { since: 200, seen: {} }).size).toBe(0);
  });

  it('labels, marks and headings', () => {
    expect(forksLabel(1)).toBe('1 fork');
    expect(forksLabel(3)).toBe('3 forks');
    expect(pillLabel(0, false)).toBeNull();
    expect(pillLabel(0, true)).toBe('Original');
    expect(pillLabel(2, true)).toBe('2 forks');
    expect(forkHeading(0)).toBe('Fork from the start');
    expect(forkHeading(4)).toBe('Fork from turn 4');
    const f = rec({});
    expect(
      forkMark(f, { sessionId: 'f1', state: 'idle', pending: 1 }, false),
    ).toBe('needs_you');
    expect(
      forkMark(f, { sessionId: 'f1', state: 'running', pending: 0 }, false),
    ).toBe('working');
    expect(forkMark(f, undefined, true)).toBe('new');
    expect(forkMark(rec({ status: 'kept' }), undefined, true)).toBe('kept');
  });

  it('the fork prompt is parked for the fork and taken once', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    stashSend('f9', 'try OAuth');
    expect(takeSend('other')).toBeNull();
    expect(takeSend('f9')).toBe('try OAuth');
    expect(takeSend('f9')).toBeNull();
  });

  it('the compare route is public and matched before the phone route', () => {
    const keys = Object.keys(pages);
    expect(pages['compare/:a/:b'].auth).toBe(false);
    expect(keys.indexOf('compare/:a/:b')).toBeLessThan(
      keys.indexOf(':computerId/:sessionId'),
    );
  });

  it('the phone compare route needs sign-in, sits before the session route, and neither takes the other’s paths', () => {
    const keys = Object.keys(pages);
    expect(pages[':computerId/compare/:a/:b'].auth).not.toBe(false);
    expect(keys.indexOf(':computerId/compare/:a/:b')).toBeLessThan(
      keys.indexOf(':computerId/:sessionId'),
    );
    expect(keys.at(-1)).toBe(':computerId/:sessionId');
    const at = (path: string): unknown => parseUrl(pages, path, '');
    expect(at('/mbp-abcd1234/compare/s1/f1')).toEqual({
      routeName: ':computerId/compare/:a/:b',
      params: { computerId: 'mbp-abcd1234', a: 's1', b: 'f1' },
    });
    expect(at('/compare/s1/f1')).toMatchObject({ routeName: 'compare/:a/:b' });
    expect(at('/mbp-abcd1234/s1')).toMatchObject({
      routeName: ':computerId/:sessionId',
    });
    expect(at('/s/s1')).toMatchObject({ routeName: 's/:sessionId' });
  });
});
