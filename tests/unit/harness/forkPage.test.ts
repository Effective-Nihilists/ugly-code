import { afterEach, describe, expect, it, vi } from 'vitest';
import { forkableHarness } from '../../../client/harness/forks/forkers';
import { forkMark, forksLabel } from '../../../client/harness/ui/ForksPill';
import { forkHeading } from '../../../client/harness/ui/ForkPopup';
import {
  stashSend,
  takeSend,
} from '../../../client/harness/ui/sessionController';
import {
  familyForks,
  unseenDoneForks,
} from '../../../client/harness/ui/useForks';
import type { ForkRecord } from '../../../shared/harness/forks';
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

  it('only Claude forks from the page until Codex registers a forker', () => {
    expect(forkableHarness('claude')).toBe(true);
    expect(forkableHarness('codex')).toBe(false);
  });

  it('the family is found through the open session’s own record', () => {
    const all = [
      rec({ forkId: 'f2', createdAt: 2 }),
      rec({ forkId: 'f1', createdAt: 1 }),
      rec({ forkId: 'f3', sourceSessionId: 'f1', createdAt: 3 }),
      rec({ forkId: 'x', rootSessionId: 'other' }),
    ];
    expect(familyForks(all, 'root').map((f) => f.forkId)).toEqual([
      'f1',
      'f2',
      'f3',
    ]);
    // From a fork: the rest of its family, not itself.
    expect(familyForks(all, 'f3').map((f) => f.forkId)).toEqual(['f1', 'f2']);
    expect(familyForks(all, 'lonely')).toEqual([]);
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
});
