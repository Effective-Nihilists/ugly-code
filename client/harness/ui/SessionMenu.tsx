// The "..." menu: interrupt, open in terminal, stop the session, fork from the last turn, and
// "Restore what Undo replaced" (each undo saves the files it replaced first;
// the list is shared with the phone, in undoFlow).
import React from 'react';
import { Button, Modal } from 'ugly-app/client';
import { useRouter } from '../../router';
import type { ProxyHandle } from '../proxy/proxyClient';
import { PhoneAccessMenuItem } from '../remote/PhoneAccessRow';
import type { TerminalResult } from './openInTerminal';
import { RecoveryList } from './undoFlow';
import { WhatWeAddPopup } from './WhatWeAddPopup';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

export function SessionMenu({
  handle,
  running,
  onClose,
  onOpenTerminal,
  onStopped,
  onRestored,
  fork,
}: {
  handle: ProxyHandle;
  running: boolean;
  onClose: () => void;
  onOpenTerminal: () => Promise<TerminalResult>;
  /** The proxy task was stopped from this menu. */
  onStopped: () => void;
  /** Files were put back from a recovery point. */
  onRestored: (paths: string[]) => void;
  /** "Fork from the last turn"; absent when this harness cannot fork. */
  fork?: { disabled: boolean; onFork: () => void };
}): React.ReactElement {
  const mode = useHarnessMode();
  const router = useRouter();
  const [note, setNote] = React.useState<string | null>(null);
  const [fallback, setFallback] = React.useState<string | null>(null);
  const [confirming, setConfirming] = React.useState(false);
  const [confirmStop, setConfirmStop] = React.useState(false);

  const stop = (): void => {
    handle
      .stop()
      .then(() => {
        onClose();
        onStopped();
      })
      .catch((e: unknown) => {
        setNote(e instanceof Error ? e.message : String(e));
      });
  };

  const run = (p: Promise<unknown>): void => {
    p.then(onClose).catch((e: unknown) => {
      setNote(e instanceof Error ? e.message : String(e));
    });
  };
  // A failure after our proxy was stopped is handed to the page (onOpenTerminal
  // switches it to the hand-off view with the copyable command), so the menu closes.
  const openTerminal = async (): Promise<void> => {
    setConfirming(false);
    const r = await onOpenTerminal();
    if (r.ok || r.stopped) onClose();
    else {
      setNote(r.reason);
      setFallback(r.command);
    }
  };
  return (
    <Modal title="Session" onClose={onClose} width={340} data-id="session-menu">
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        {/* Model, effort and ultracode live on the composer's model chip. */}
        <Button
          data-id="menu-interrupt"
          variant="ghost"
          disabled={!running}
          onClick={() => {
            run(handle.interrupt());
          }}
        >
          Interrupt
        </Button>
        {confirming ? (
          <div
            data-id="terminal-confirm"
            style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
          >
            <div style={{ fontSize: 13.5, lineHeight: 1.45 }}>
              Claude is still working. Stop this turn and continue in a
              terminal?
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Button
                data-id="terminal-confirm-yes"
                variant="primary"
                onClick={() => {
                  void openTerminal();
                }}
              >
                Stop and open
              </Button>
              <Button
                data-id="terminal-confirm-cancel"
                variant="ghost"
                onClick={() => {
                  setConfirming(false);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button
            data-id="menu-open-terminal"
            variant="ghost"
            onClick={() => {
              if (running) setConfirming(true);
              else void openTerminal();
            }}
          >
            Open in terminal
          </Button>
        )}
        {confirmStop ? (
          <div
            data-id="stop-confirm"
            style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
          >
            <div style={{ fontSize: 13.5, lineHeight: 1.45 }}>
              Claude is still working. Stop this turn and end the session here?
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Button data-id="stop-confirm-yes" variant="error" onClick={stop}>
                Stop session
              </Button>
              <Button
                data-id="stop-confirm-cancel"
                variant="ghost"
                onClick={() => {
                  setConfirmStop(false);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button
            data-id="menu-stop-session"
            variant="ghost"
            onClick={() => {
              if (running) setConfirmStop(true);
              else stop();
            }}
          >
            Stop session
          </Button>
        )}
        {fork !== undefined && (
          <Button
            data-id="menu-fork"
            variant="ghost"
            disabled={fork.disabled}
            aria-label={
              fork.disabled
                ? 'Fork from the last turn (wait for the turn to finish)'
                : 'Fork from the last turn'
            }
            onClick={() => {
              onClose();
              fork.onFork();
            }}
          >
            Fork from the last turn
          </Button>
        )}
        <Button
          data-id="menu-what-we-add"
          variant="ghost"
          onClick={() => {
            onClose();
            const pop = router.openPopup(
              <WhatWeAddPopup
                onClose={() => {
                  pop.hide();
                }}
              />,
              { mode: 'transient' },
            );
          }}
        >
          What ugly-code adds to Claude
        </Button>
        <PhoneAccessMenuItem />
        <RecoveryList
          handle={handle}
          running={running}
          onRestored={(paths) => {
            onClose();
            onRestored(paths);
          }}
          onError={setNote}
        />
        {note !== null && (
          <div
            data-id="menu-note"
            style={{ fontSize: 13, color: v('muted'), lineHeight: 1.4 }}
          >
            {note}
          </div>
        )}
        {fallback !== null && (
          <div
            data-id="menu-command"
            style={{
              fontFamily: MONO,
              fontSize: 12.5,
              background: v('raised'),
              borderRadius: 10,
              padding: '10px 12px',
              userSelect: 'all',
              wordBreak: 'break-all',
            }}
          >
            {fallback}
          </div>
        )}
      </div>
    </Modal>
  );
}
