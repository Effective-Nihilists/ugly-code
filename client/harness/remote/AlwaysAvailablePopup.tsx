// The desktop "Always available" popup: one row per machine check with its live
// state, a link to the System Settings pane that changes it, and "Turn on" for
// Studio's own two settings. Opened right after Phone access turns on, and from
// Home. It only links to settings; it never changes them itself.
import React from 'react';
import { Button, Modal } from 'ugly-app/client';
import { native } from 'ugly-app/native';
import type { MachineChecks } from '../../../shared/harness/remote';
import {
  machineChecks,
  setPhoneAccess,
  type RemoteLinkStatus,
} from '../index/indexClient';
import { SANS, themeVars, useHarnessMode, v } from '../ui/theme';
import {
  LEFT_ON_NOTE,
  checklistRows,
  studioLeftOn,
  type ChecklistRow,
} from './alwaysAvailableModel';

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

const DOT: Record<ChecklistRow['tone'], Parameters<typeof v>[0]> = {
  ok: 'ok',
  needs: 'warn',
  info: 'muted',
};

function Row({
  row,
  busy,
  onTurnOn,
}: {
  row: ChecklistRow;
  busy: boolean;
  onTurnOn: () => void;
}): React.ReactElement {
  const url = row.settingsUrl;
  return (
    <div
      data-id={`always-row-${row.id}`}
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 10,
        padding: '10px 0',
        borderTop: `1px solid ${v('line')}`,
      }}
    >
      <span
        aria-hidden="true"
        style={{
          flex: '0 0 auto',
          width: 8,
          height: 8,
          marginTop: 6,
          borderRadius: 4,
          background: v(DOT[row.tone]),
        }}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 600 }}>{row.label}</div>
        <div
          style={{
            fontSize: 13,
            lineHeight: 1.45,
            color: row.tone === 'needs' ? v('warn') : v('muted'),
          }}
        >
          {row.state}
        </div>
        {row.why !== '' && (
          <div style={{ fontSize: 12.5, lineHeight: 1.45, color: v('muted') }}>
            {row.why}
          </div>
        )}
      </div>
      {row.action === 'turn-on' && (
        <Button
          data-id={`always-turn-on-${row.id}`}
          aria-label={`Turn on: ${row.label}`}
          variant="primary"
          disabled={busy}
          style={{ height: 32 }}
          onClick={onTurnOn}
        >
          Turn on
        </Button>
      )}
      {row.action === undefined && url !== undefined && (
        <Button
          data-id={`always-open-${row.id}`}
          aria-label={`Open System Settings for: ${row.label}`}
          variant="ghost"
          style={{ height: 32 }}
          onClick={() => {
            void native.system.openExternal({ url });
          }}
        >
          Open Settings
        </Button>
      )}
    </div>
  );
}

export function AlwaysAvailablePopup({
  status: initial,
  onStatus,
  onClose,
}: {
  status: RemoteLinkStatus;
  onStatus: (s: RemoteLinkStatus) => void;
  onClose: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [status, setStatus] = React.useState(initial);
  const [checks, setChecks] = React.useState<MachineChecks | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const refresh = React.useCallback((): void => {
    setBusy(true);
    setError(null);
    machineChecks()
      .then((h) => {
        setChecks(h.checks);
      })
      .catch((e: unknown) => {
        setError(errText(e));
      })
      .finally(() => {
        setBusy(false);
      });
  }, []);
  React.useEffect(refresh, [refresh]);

  const turnOn = (): void => {
    setBusy(true);
    setError(null);
    setPhoneAccess(true, true)
      .then((s) => {
        setStatus(s);
        onStatus(s);
        refresh();
      })
      .catch((e: unknown) => {
        setError(errText(e));
        setBusy(false);
      });
  };

  const rows =
    checks === null || !status.enabled
      ? []
      : checklistRows(checks, {
          alwaysOn: status.alwaysOn,
          ...(status.alwaysOnError !== undefined
            ? { alwaysOnError: status.alwaysOnError }
            : {}),
        });

  return (
    <Modal
      title="Always available"
      onClose={onClose}
      width={520}
      data-id="always-available-modal"
    >
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          fontSize: 14,
        }}
      >
        {status.enabled ? (
          <div style={{ lineHeight: 1.45, color: v('muted') }}>
            What keeps this computer reachable from your phone.
          </div>
        ) : (
          <div
            data-id="always-off"
            style={{ lineHeight: 1.45, color: v('muted') }}
          >
            Phone access is off.
            {checks !== null && studioLeftOn(checks) ? ` ${LEFT_ON_NOTE}` : ''}
          </div>
        )}
        {status.enabled && checks === null && error === null && (
          <div style={{ color: v('muted') }}>Checking...</div>
        )}
        <div data-id="always-rows">
          {rows.map((r) => (
            <Row key={r.id} row={r} busy={busy} onTurnOn={turnOn} />
          ))}
        </div>
        {error !== null && (
          <div
            data-id="always-error"
            style={{ color: v('del'), fontSize: 13.5 }}
          >
            {error}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button
            data-id="always-refresh"
            variant="ghost"
            disabled={busy}
            onClick={refresh}
          >
            Refresh
          </Button>
          <Button data-id="always-done" variant="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Modal>
  );
}
