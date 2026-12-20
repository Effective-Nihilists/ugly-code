// The "..." menu: model, interrupt, open in terminal, stop the session, and
// "Restore what Undo replaced" (each undo saves the files it replaced first).
import React from 'react';
import { Button, Modal } from 'ugly-app/client';
import { useRouter } from '../../router';
import type { RecoveryPoint } from '../../../shared/harness/types';
import type { ProxyHandle } from '../proxy/proxyClient';
import { PhoneAccessMenuItem } from '../remote/PhoneAccessRow';
import type { TerminalResult } from './openInTerminal';
import { WhatWeAddPopup } from './WhatWeAddPopup';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

export const MODELS: { id: string; label: string }[] = [
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' },
];

export function SessionMenu({
  handle,
  model,
  running,
  onClose,
  onOpenTerminal,
  onStopped,
  onRestored,
}: {
  handle: ProxyHandle;
  model: string;
  running: boolean;
  onClose: () => void;
  onOpenTerminal: () => Promise<TerminalResult>;
  /** The proxy task was stopped from this menu. */
  onStopped: () => void;
  /** Files were put back from a recovery point. */
  onRestored: (paths: string[]) => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const router = useRouter();
  const [note, setNote] = React.useState<string | null>(null);
  const [fallback, setFallback] = React.useState<string | null>(null);
  const [confirming, setConfirming] = React.useState(false);
  const [confirmStop, setConfirmStop] = React.useState(false);
  const [recoveries, setRecoveries] = React.useState<RecoveryPoint[] | null>(
    null,
  );
  const [confirmRestore, setConfirmRestore] = React.useState<string | null>(
    null,
  );

  React.useEffect(() => {
    let alive = true;
    handle
      .recoveries()
      .then((r) => {
        if (alive) setRecoveries(r);
      })
      .catch((e: unknown) => {
        console.warn('harness: listing recovery points failed', e);
        if (alive) setRecoveries([]);
      });
    return () => {
      alive = false;
    };
  }, [handle]);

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

  const restore = (r: RecoveryPoint): void => {
    setConfirmRestore(null);
    handle
      .restoreRecovery(r.ref)
      .then(() => {
        onClose();
        onRestored(r.paths);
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
        <span style={{ fontSize: 12.5, color: v('muted') }}>Model</span>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {MODELS.map((m) => (
            <Button
              key={m.id}
              data-id={`model-${m.id}`}
              variant={model.toLowerCase().includes(m.id) ? 'primary' : 'ghost'}
              onClick={() => {
                run(handle.setModel(m.id));
              }}
            >
              {m.label}
            </Button>
          ))}
        </div>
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
        {recoveries !== null && recoveries.length > 0 && (
          <div
            data-id="menu-recoveries"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
              paddingTop: 6,
            }}
          >
            <span style={{ fontSize: 12.5, color: v('muted') }}>
              Restore what Undo replaced
            </span>
            {recoveries.slice(0, 5).map((r) => (
              <div
                key={r.ref}
                style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 13 }}>
                    {`${r.kind === 'undo' ? `Before undo of turn ${r.turn ?? '?'}` : 'Before a restore'}, ${new Date(r.at).toLocaleTimeString()}, ${r.paths.length} ${r.paths.length === 1 ? 'file' : 'files'}`}
                  </span>
                  <Button
                    data-id={`menu-restore-${r.at}`}
                    variant="ghost"
                    disabled={running}
                    onClick={() => {
                      setConfirmRestore(r.ref);
                    }}
                  >
                    Restore
                  </Button>
                </div>
                {confirmRestore === r.ref && (
                  <div
                    data-id="restore-confirm"
                    style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                  >
                    <div style={{ fontSize: 13, lineHeight: 1.45 }}>
                      {`Put these files back as they were then? Their current version is saved first. ${r.paths.join(', ')}`}
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <Button
                        data-id="restore-confirm-yes"
                        variant="primary"
                        onClick={() => {
                          restore(r);
                        }}
                      >
                        Restore files
                      </Button>
                      <Button
                        data-id="restore-confirm-cancel"
                        variant="ghost"
                        onClick={() => {
                          setConfirmRestore(null);
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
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
