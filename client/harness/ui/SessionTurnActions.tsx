import React from 'react';
import { Button, Modal, ScrollView } from 'ugly-app/client';
import type { ProxySnapshot } from '../../../shared/harness/types';
import { forkBlockedReason } from '../../../shared/harness/forks';
import { useRouter } from '../../router';
import { MenuItem } from './AnchoredMenu';
import { SANS, themeVars, useHarnessMode, v } from './theme';

/** Session menu actions shared by desktop and phone. Keep the latest fork one
 * tap away and let the user identify earlier turns by their original prompt. */
export function SessionTurnActions({
  snap,
  onClose,
  onFork,
  onUndo,
  phone = false,
}: {
  snap: ProxySnapshot;
  onClose: () => void;
  onFork?: (turn: number) => void;
  onUndo: (turn: number) => void;
  phone?: boolean;
}): React.ReactElement {
  const router = useRouter();
  const mode = useHarnessMode();
  const turns = snap.items
    .filter((i) => i.kind === 'turnEnd')
    .sort((a, b) => b.turn - a.turn);
  const last = turns[0]?.turn ?? 0;
  const busy = snap.state !== 'idle' || snap.queued.length > 0;
  const blocked = forkBlockedReason(snap.harness, last, snap.noFork);
  const openHistory = (): void => {
    onClose();
    const prompts = new Map<number, string>();
    for (const item of snap.items)
      if (item.kind === 'user' && !prompts.has(item.turn))
        prompts.set(item.turn, item.text);
    const popup = router.openPopup(
      <Modal
        data-id="session-turns"
        title="Choose a turn"
        width={460}
        onClose={() => {
          popup.hide();
        }}
      >
        <div
          style={{
            ...themeVars(mode),
            fontFamily: SANS,
            color: v('text'),
            display: 'flex',
            flexDirection: 'column',
            maxHeight: '60vh',
          }}
        >
          {busy && (
            <div style={{ color: v('muted'), paddingBottom: 8 }}>
              Wait until the running turn ends to undo changes.
            </div>
          )}
          <ScrollView data-id="session-turn-list">
            {turns.map((t) => (
              <div
                key={t.id}
                style={{
                  padding: '12px 0',
                  borderBottom: `1px solid ${v('line')}`,
                }}
              >
                <div style={{ fontSize: 13, color: v('muted') }}>
                  Turn {t.turn}
                  {t.undoable === false ? ' · No undo snapshot' : ''}
                </div>
                <div
                  style={{
                    margin: '5px 0',
                    overflowWrap: 'anywhere',
                    display: '-webkit-box',
                    WebkitLineClamp: 3,
                    WebkitBoxOrient: 'vertical',
                    overflow: 'hidden',
                  }}
                >
                  {prompts.get(t.turn) ?? t.paths[0]}
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  {onFork &&
                    !forkBlockedReason(snap.harness, t.turn, snap.noFork) && (
                      <Button
                        data-id={`fork-turn-${t.turn}`}
                        variant="secondary"
                        onClick={() => {
                          popup.hide();
                          onFork(t.turn);
                        }}
                      >
                        Fork from this turn
                      </Button>
                    )}
                  <Button
                    data-id={`undo-turn-${t.turn}`}
                    variant="ghost"
                    disabled={busy || t.undoable === false}
                    onClick={() => {
                      popup.hide();
                      onUndo(t.turn);
                    }}
                  >
                    Undo
                  </Button>
                </div>
              </div>
            ))}
          </ScrollView>
        </div>
      </Modal>,
      { mode: 'transient' },
    );
  };
  const action = (
    id: string,
    label: string,
    disabled: boolean,
    onPress: () => void,
    hint?: string,
  ) =>
    phone ? (
      <Button
        data-id={id}
        variant="secondary"
        style={{ minHeight: 44, borderRadius: 22 }}
        disabled={disabled}
        onClick={onPress}
      >
        {label}
      </Button>
    ) : (
      <MenuItem
        data-id={id}
        label={label}
        disabled={disabled}
        onPress={onPress}
        {...(hint ? { hint } : {})}
      />
    );
  return (
    <>
      {onFork &&
        action(
          'menu-fork',
          'Fork from the last turn',
          busy || !last || !!blocked,
          () => {
            onClose();
            onFork(last);
          },
          blocked ??
            (busy || !last ? 'Wait for the turn to finish' : undefined),
        )}
      {last > 0 &&
        action(
          'menu-turns',
          onFork && !blocked ? 'Fork or undo a turn…' : 'Undo a turn…',
          false,
          openHistory,
        )}
    </>
  );
}
