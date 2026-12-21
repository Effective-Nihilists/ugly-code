// The file count is the turn's own diff (turn-n to turn-n-end) once the proxy has it,
// so files made by Bash count too.
import React from 'react';
import { Button } from 'ugly-app/client';
import type { ChatItem } from '../../../shared/harness/types';
import { v } from './theme';

type TurnEnd = Extract<ChatItem, { kind: 'turnEnd' }>;

export function TurnEndRow({
  item,
  onReview,
  aiSummary,
}: {
  item: TurnEnd;
  /** "2 done, 1 needs you" for the @ai comments sent in this turn. */
  aiSummary?: string;
  onReview?: (turn: number) => void;
}): React.ReactElement | null {
  const n = item.paths.length;
  const hasSummary = aiSummary !== undefined && aiSummary !== '';
  const hasReview = n > 0 && onReview !== undefined;
  if (!hasSummary && !hasReview) return null;
  return (
    <div
      data-id={`turn-end-${item.turn}`}
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: '10px 14px',
        fontSize: 14,
        lineHeight: 1.5,

        padding: '10px 10px 10px 18px',
        borderRadius: 16,
        background: v('raised'),
      }}
    >
      {hasSummary && (
        <span
          data-id={`turn-ai-summary-${item.turn}`}
          style={{ flex: '999 1 240px', minWidth: 0 }}
        >
          {aiSummary}
        </span>
      )}
      {hasReview && (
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
    </div>
  );
}
