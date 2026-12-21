// End-of-turn row with Review (to the Changes view for that turn) and a small
// "..." menu holding the rare actions: Undo and Fork.
// The file count is the turn's own diff (turn-n to turn-n-end) once the proxy has it,
// so files made by Bash count too.
import React from 'react';
import { Button, Pressable } from 'ugly-app/client';
import { useRouter } from '../../router';
import type { ChatItem } from '../../../shared/harness/types';
import { MenuItem, openAnchoredMenu } from './AnchoredMenu';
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
  const hasSummary = aiSummary !== undefined && aiSummary !== '';
  const hasReview = n > 0 && onReview !== undefined;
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
        ...(hasSummary || hasReview
          ? {
              padding: '10px 10px 10px 18px',
              borderRadius: 16,
              background: v('raised'),
            }
          : {}),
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
      {(onUndo !== undefined || onFork !== undefined) && (
        <TurnMenu
          item={item}
          canUndo={canUndo}
          undoable={undoable}
          {...(onUndo !== undefined ? { onUndo } : {})}
          {...(onFork !== undefined ? { onFork } : {})}
        />
      )}
    </div>
  );
}

/** The row's "...": Undo and Fork are rare, so they live here; Undo shows why it cannot run. */
function TurnMenu({
  item,
  canUndo,
  undoable,
  onUndo,
  onFork,
}: {
  item: TurnEnd;
  canUndo: boolean;
  undoable: boolean;
  onUndo?: (turn: number) => void;
  onFork?: (turn: number) => void;
}): React.ReactElement {
  const router = useRouter();
  const anchor = React.useRef<HTMLSpanElement>(null);
  const hint = !undoable
    ? 'No snapshot for this turn'
    : !canUndo
      ? 'Wait until the running turn ends'
      : undefined;
  const open = (): void => {
    openAnchoredMenu(
      router,
      anchor.current,
      (close) => (
        <>
          {onUndo && (
            <MenuItem
              data-id={`undo-turn-${item.turn}`}
              label="Undo this turn"
              {...(hint !== undefined ? { hint } : {})}
              disabled={hint !== undefined}
              onPress={() => {
                close();
                onUndo(item.turn);
              }}
            />
          )}
          {onFork && (
            <MenuItem
              data-id={`fork-turn-${item.turn}`}
              label="Fork from this turn"
              onPress={() => {
                close();
                onFork(item.turn);
              }}
            />
          )}
        </>
      ),
      { 'data-id': `turn-menu-${item.turn}`, 'width': 240 },
    );
  };
  return (
    <span
      ref={anchor}
      style={{ marginLeft: 'auto', display: 'flex', flexShrink: 0 }}
    >
      <Pressable
        data-id={`turn-menu-open-${item.turn}`}
        aria-label={`More for turn ${item.turn}`}
        onPress={open}
        style={{
          width: 30,
          height: 30,
          borderRadius: 15,
          color: v('muted'),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <circle cx="5" cy="12" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="19" cy="12" r="1.8" />
        </svg>
      </Pressable>
    </span>
  );
}
