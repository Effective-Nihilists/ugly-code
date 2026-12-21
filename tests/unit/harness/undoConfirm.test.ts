import { describe, expect, it } from 'vitest';
import { skipLine, undoLine } from '../../../client/harness/ui/UndoConfirm';

describe('undo confirm lines', () => {
  it('says Claude created a file only when the turn is known to have', () => {
    expect(
      undoLine(
        { path: 'a', action: 'delete', changedLater: false, byTurn: true },
        3,
      ),
    ).toBe('removed (Claude created it in this turn)');
    expect(
      undoLine(
        { path: 'a', action: 'delete', changedLater: false, byTurn: true },
        3,
        'codex',
      ),
    ).toBe('removed (Codex created it in this turn)');
    expect(
      undoLine(
        { path: 'a', action: 'delete', changedLater: false, byTurn: false },
        3,
      ),
    ).toBe('removed (added since turn 3)');
    expect(
      undoLine(
        { path: 'a', action: 'restore', changedLater: true, byTurn: true },
        3,
      ),
    ).toBe(
      'put back to before this turn; it changed again after the turn, and that change is replaced too',
    );
  });

  it('gives a reason for every path left alone, with no em dashes', () => {
    for (const reason of [
      'nested-repo',
      'directory-in-the-way',
      'file-in-the-way',
      'symlink-in-path',
    ] as const) {
      const line = skipLine({ path: 'foo', reason });
      expect(line.startsWith('foo: ')).toBe(true);
      expect(line).not.toContain('\u2014');
    }
  });
});
