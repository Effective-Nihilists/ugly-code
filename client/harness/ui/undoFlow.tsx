// Undo and recovery, shared by the desktop session page and the phone: the Undo
// confirm, the list of recovery points ("Restore what Undo replaced"), and the
// composer text each leaves behind. Both pages pass their own ProxyHandle (the
// phone's goes over the relay), so the behaviour is the same on both.
import React from 'react';
import { Button } from 'ugly-app/client';
import type { RecoveryPoint } from '../../../shared/harness/types';
import type { ProxyHandle } from '../proxy/proxyClient';
import type { useRouter } from '../../router';
import { prefillComposer } from './sessionController';
import { UndoConfirm } from './UndoConfirm';
import { v } from './theme';

type Router = ReturnType<typeof useRouter>;

/** Ask before undoing `turn`; on success, tell Claude in the composer which files went back. */
export function openUndoConfirm(
  router: Router,
  handle: ProxyHandle,
  sessionId: string,
  turn: number,
): void {
  const popup = router.openPopup(
    <UndoConfirm
      turn={turn}
      loadPreview={() => handle.undoPreview(turn)}
      onCancel={() => {
        popup.hide();
      }}
      onConfirm={async () => {
        try {
          const r = await handle.undoTurn(turn);
          popup.hide();
          const files = [...r.restored, ...r.deleted];
          prefillComposer(
            sessionId,
            `I reverted turn ${turn}. These files are back to how they were before it: ${files.join(', ')}.`,
          );
          return null;
        } catch (e) {
          return e instanceof Error ? e.message : String(e);
        }
      }}
    />,
    { mode: 'transient' },
  );
}

/** After a restore: tell Claude in the composer which files came back. */
export function prefillRestored(sessionId: string, paths: string[]): void {
  prefillComposer(
    sessionId,
    `I restored files an undo had replaced: ${paths.join(', ')}.`,
  );
}

/**
 * "Restore what Undo replaced": the newest recovery points, each restored after a
 * confirm. Renders nothing until loaded; `empty` is shown when there are none.
 */
export function RecoveryList({
  handle,
  running,
  onRestored,
  onError,
  empty = null,
  buttonHeight,
}: {
  handle: ProxyHandle;
  running: boolean;
  /** Files were put back from this recovery point. */
  onRestored: (paths: string[]) => void;
  onError: (message: string) => void;
  empty?: React.ReactNode;
  /** Touch targets on the phone. */
  buttonHeight?: number;
}): React.ReactElement | null {
  const [recoveries, setRecoveries] = React.useState<RecoveryPoint[] | null>(
    null,
  );
  const [confirmRestore, setConfirmRestore] = React.useState<string | null>(
    null,
  );
  const btn =
    buttonHeight !== undefined ? { minHeight: buttonHeight } : undefined;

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

  const restore = (r: RecoveryPoint): void => {
    setConfirmRestore(null);
    handle
      .restoreRecovery(r.ref)
      .then(() => {
        onRestored(r.paths);
      })
      .catch((e: unknown) => {
        onError(e instanceof Error ? e.message : String(e));
      });
  };

  if (recoveries === null) return null;
  if (recoveries.length === 0) return <>{empty}</>;
  return (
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
              style={btn}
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
                  style={btn}
                  onClick={() => {
                    restore(r);
                  }}
                >
                  Restore files
                </Button>
                <Button
                  data-id="restore-confirm-cancel"
                  variant="ghost"
                  style={btn}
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
  );
}
