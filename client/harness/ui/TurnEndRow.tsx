// End-of-turn row with Review (to the Changes view for that turn), Undo and Fork.
// The file count is the turn's own diff (turn-n to turn-n-end) once the proxy has it,
// so files made by Bash count too.
import React from 'react';
import { Button } from 'ugly-app/client';
import type { ChatItem } from '../../../shared/harness/types';
import { v } from './theme';

type TurnEnd = Extract<ChatItem, { kind: 'turnEnd' }>;

export function TurnEndRow({
  item,
  canUndo,
  onReview,
  onUndo,
  onFork,
  aiSummary,
}: {
  item: TurnEnd;
  /** "2 done, 1 needs you" for the @ai comments sent in this turn. */
  aiSummary?: string;
  canUndo: boolean;
  /** Absent on the phone: no Review or Undo there. */
  onReview?: (turn: number) => void;
  onUndo?: (turn: number) => void;
  /** Absent when this harness cannot fork or the turn is still running. */
  onFork?: (turn: number) => void;
}): React.ReactElement {
  const n = item.paths.length;
  const undoable = item.undoable !== false;
  return (
    <div
      data-id={`turn-end-${item.turn}`}
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: '10px 14px',
        padding: '14px 18px',
        borderRadius: 16,
        background: v('raised'),
        fontSize: 14,
        lineHeight: 1.5,
      }}
    >
      {aiSummary !== undefined && aiSummary !== '' && (
        <span
          data-id={`turn-ai-summary-${item.turn}`}
          style={{ flex: '999 1 240px', minWidth: 0 }}
        >
          {aiSummary}
        </span>
      )}
      {n > 0 && onReview && (
        <Button
          data-id={`review-turn-${item.turn}`}
          variant="ghost"
          onClick={() => {
            onReview(item.turn);
          }}
          style={{ fontWeight: 500, color: v('accent'), padding: 0 }}
        >
          Review {n} {n === 1 ? 'file' : 'files'}
        </Button>
      )}
      {onUndo && (
        <Button
          data-id={`undo-turn-${item.turn}`}
          variant="ghost"
          disabled={!canUndo || !undoable}
          aria-label={
            undoable
              ? 'Undo this turn'
              : 'This turn has no snapshot, so it cannot be undone'
          }
          style={{
            height: 34,
            padding: '0 14px',
            borderRadius: 17,
            border: `1px solid ${v('line')}`,
            background: v('surface'),
            color: v('text'),
            fontSize: 13,
          }}
          onClick={() => {
            onUndo(item.turn);
          }}
        >
          Undo this turn
        </Button>
      )}
      {onFork && (
        <Button
          data-id={`fork-turn-${item.turn}`}
          variant="ghost"
          aria-label={`Fork from turn ${item.turn}`}
          style={{ fontWeight: 500, color: v('accent'), padding: 0 }}
          onClick={() => {
            onFork(item.turn);
          }}
        >
          Fork
        </Button>
      )}
      {onUndo && !undoable && (
        <span
          data-id={`turn-no-snapshot-${item.turn}`}
          style={{ fontSize: 12.5, color: v('muted') }}
        >
          No snapshot for this turn
        </span>
      )}
    </div>
  );
}
