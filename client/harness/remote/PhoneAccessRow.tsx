// Desktop side of phone access: the On/Off switch (on unless the user turned it
// off), this computer's name as phones see it, and a plain note of who can use it.
// There is no per-phone pairing: the ugly.bot sign-in plus this switch is the gate.
import React from 'react';
import { Button, Input, Modal } from 'ugly-app/client';
import { useRouter } from '../../router';
import {
  remoteLinkStatus,
  renameThisComputer,
  restartIndexTask,
  setPhoneAccess,
  thisComputer,
  type ComputerInfo,
  type RemoteLinkStatus,
} from '../index/indexClient';
import { ConfirmPopup } from '../ui/ConfirmPopup';
import { MenuItem, MenuSwitch } from '../ui/AnchoredMenu';
import { SANS, themeVars, useHarnessMode, v } from '../ui/theme';
import { AlwaysAvailablePopup } from './AlwaysAvailablePopup';
import { ASK_ALWAYS_ON } from './alwaysAvailableModel';

const POLL_MS = 5_000;

/** Who can use this computer while phone access is on. Said plainly, next to the switch. */
export const PHONE_ACCESS_NOTE =
  "Anyone signed in to your ugly.bot account can use this computer's sessions from a browser while this is on.";

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Phone access state of this computer, polled while mounted. */
export function usePhoneAccess(): {
  status: RemoteLinkStatus | null;
  computer: ComputerInfo | null;
  failed: boolean;
  setStatus: (s: RemoteLinkStatus) => void;
  setComputer: (c: ComputerInfo) => void;
} {
  const [computer, setComputer] = React.useState<ComputerInfo | null>(null);
  const [status, setStatus] = React.useState<RemoteLinkStatus | null>(null);
  const [failed, setFailed] = React.useState(false);
  const restarted = React.useRef(false);

  React.useEffect(() => {
    let alive = true;
    const poll = (): void => {
      Promise.all([thisComputer(), remoteLinkStatus()])
        .then(async ([c, s]) => {
          if (!alive) return;
          setComputer(c);
          setStatus(s);
          setFailed(false);
          // Only the index owns the desktop link. Refresh an expired token
          // or an obsolete listener without stopping any coding sessions.
          const legacy = s.enabled && s.origin && !s.direct;
          if ((s.signedOut === true || legacy) && !restarted.current) {
            restarted.current = true;
            await restartIndexTask();
          }
        })
        .catch((e: unknown) => {
          console.warn('harness: phone access status failed', e);
          if (alive) setFailed(true);
        });
    };
    poll();
    const t = setInterval(poll, POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  return { status, computer, failed, setStatus, setComputer };
}

function RenamePopup({
  name,
  onCancel,
  onSave,
}: {
  name: string;
  onCancel: () => void;
  onSave: (name: string) => Promise<string | null>;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [text, setText] = React.useState(name);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const save = (): void => {
    const t = text.trim();
    if (t === '' || t.length > 60) {
      setError('Use 1 to 60 characters.');
      return;
    }
    setBusy(true);
    void onSave(t).then((err) => {
      setBusy(false);
      setError(err);
    });
  };
  return (
    <Modal
      title="Name this computer"
      onClose={onCancel}
      width={420}
      data-id="rename-computer-modal"
    >
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div style={{ lineHeight: 1.45, color: v('muted') }}>
          Your phone lists your sessions under this name.
        </div>
        <Input
          data-id="rename-computer-input"
          aria-label="Computer name"
          value={text}
          onChange={setText}
        />
        {error !== null && (
          <div style={{ color: v('del'), fontSize: 13.5 }}>{error}</div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button
            data-id="rename-computer-cancel"
            variant="ghost"
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            data-id="rename-computer-save"
            variant="primary"
            disabled={busy}
            onClick={save}
          >
            Save
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function statusText(s: RemoteLinkStatus | null): string {
  if (s === null) return 'Checking phone access...';
  if (!s.enabled) {
    if (s.reason === undefined || s.reason === 'Phone access is off.')
      return 'Phone access is off. Turn it on to answer and chat from your phone.';
    return `Phone access is off: ${s.reason}`;
  }
  if (s.connected && s.registered)
    return 'Phone access is on. Open code.ugly.bot on your phone, signed in, to answer and chat.';
  return `Phone access: connecting${s.error !== undefined ? ` (${s.error})` : '...'}`;
}

/**
 * The switch's flow. Turning on asks once (`askedAlwaysOn`) whether Studio may
 * open at login and keep running without a window; "Turn on" and "Not now" both
 * turn Phone access on, only "Turn on" with `alwaysOn: true`. The checklist opens
 * right after, and after turning off while Studio was set to stay on.
 */
export function usePhoneAccessFlow(
  status: RemoteLinkStatus | null,
  onChange: (s: RemoteLinkStatus) => void,
): {
  toggle: () => void;
  openChecklist: (s: RemoteLinkStatus) => void;
  busy: boolean;
  error: string | null;
} {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const openChecklist = (s: RemoteLinkStatus): void => {
    const popup = router.openPopup(
      <AlwaysAvailablePopup
        status={s}
        onStatus={onChange}
        onClose={() => {
          popup.hide();
        }}
      />,
      { mode: 'transient' },
    );
  };

  const apply = (
    enabled: boolean,
    alwaysOn: boolean | undefined,
    thenOpen: boolean,
  ): void => {
    setBusy(true);
    setError(null);
    setPhoneAccess(enabled, alwaysOn)
      .then((s) => {
        onChange(s);
        if (thenOpen) openChecklist(s);
      })
      .catch((e: unknown) => {
        setError(errText(e));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const toggle = (): void => {
    if (status === null) return;
    if (status.enabled) {
      // Studio keeps its login item and tray after this: the checklist says so.
      apply(false, undefined, status.alwaysOn);
      return;
    }
    if (status.askedAlwaysOn) {
      apply(true, undefined, true);
      return;
    }
    const popup = router.openPopup(
      <ConfirmPopup
        title="Keep phone access available"
        body={ASK_ALWAYS_ON}
        confirmLabel="Turn on"
        cancelLabel="Not now"
        confirmVariant="primary"
        idPrefix="always-ask"
        onCancel={() => {
          popup.hide();
          apply(true, false, true);
        }}
        onConfirm={() => {
          popup.hide();
          apply(true, true, true);
        }}
      />,
      { mode: 'transient' },
    );
  };

  return { toggle, openChecklist, busy, error };
}

/** "Phone access: On/Off" (Home and the session menu). */
export function PhoneAccessSwitch({
  status,
  onChange,
  id = 'phone-access-toggle',
  showChecklist = false,
}: {
  status: RemoteLinkStatus | null;
  onChange: (s: RemoteLinkStatus) => void;
  id?: string;
  /** Home: an "Always available" button that opens the checklist. */
  showChecklist?: boolean;
}): React.ReactElement {
  const { toggle, openChecklist, busy, error } = usePhoneAccessFlow(
    status,
    onChange,
  );
  const on = status?.enabled === true;
  return (
    <>
      <Button
        data-id={id}
        aria-label={
          on
            ? 'Phone access is on. Turn it off'
            : 'Phone access is off. Turn it on'
        }
        variant="ghost"
        disabled={busy || status === null}
        style={{ height: 32 }}
        onClick={toggle}
      >
        {on ? 'Phone access: On' : 'Phone access: Off'}
      </Button>
      {showChecklist && status !== null && (
        <Button
          data-id="always-available"
          variant="ghost"
          style={{ height: 32 }}
          onClick={() => {
            openChecklist(status);
          }}
        >
          Always available
        </Button>
      )}
      {error !== null && (
        <span style={{ color: v('del'), fontSize: 13 }}>{error}</span>
      )}
    </>
  );
}

/** For the session menu: a row with a switch; loads its own state. */
export function PhoneAccessMenuItem(): React.ReactElement {
  const { status, setStatus } = usePhoneAccess();
  const { toggle, busy, error } = usePhoneAccessFlow(status, setStatus);
  const on = status?.enabled === true;
  return (
    <>
      <MenuItem
        data-id="menu-phone-access"
        label="Phone access"
        hint={error ?? PHONE_ACCESS_NOTE}
        aria-label={
          on
            ? 'Phone access is on. Turn it off'
            : 'Phone access is off. Turn it on'
        }
        aria-pressed={on}
        disabled={busy || status === null}
        trailing={<MenuSwitch on={on} />}
        onPress={toggle}
      />
    </>
  );
}

export function PhoneAccessRow(): React.ReactElement | null {
  const router = useRouter();
  const { status, computer, failed, setStatus, setComputer } = usePhoneAccess();

  if (failed && computer === null) return null;

  const rename = (): void => {
    if (computer === null) return;
    const popup = router.openPopup(
      <RenamePopup
        name={computer.name}
        onCancel={() => {
          popup.hide();
        }}
        onSave={async (name) => {
          try {
            setComputer(await renameThisComputer(name));
            popup.hide();
            return null;
          } catch (e) {
            return errText(e);
          }
        }}
      />,
      { mode: 'transient' },
    );
  };

  const ok = status?.enabled === true && status.connected && status.registered;
  return (
    <div
      data-id="phone-access"
      style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 10,
          fontSize: 13.5,
          color: v('muted'),
        }}
      >
        <span
          aria-hidden="true"
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            background: ok ? v('ok') : v('line'),
          }}
        />
        <span
          data-id="phone-access-status"
          style={{ flex: '1 1 260px', minWidth: 0 }}
        >
          {computer !== null && (
            <>
              <b style={{ color: v('text'), fontWeight: 600 }}>
                {computer.name}
              </b>
              {' · '}
            </>
          )}
          {statusText(status)}
        </span>
        <PhoneAccessSwitch status={status} onChange={setStatus} showChecklist />
        {computer !== null && (
          <Button
            data-id="rename-computer"
            variant="ghost"
            onClick={rename}
            style={{ height: 32 }}
          >
            Rename
          </Button>
        )}
      </div>
      <div
        data-id="phone-access-note"
        style={{ fontSize: 13, lineHeight: 1.45, color: v('muted') }}
      >
        {PHONE_ACCESS_NOTE}
      </div>
    </div>
  );
}
