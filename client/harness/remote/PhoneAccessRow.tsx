// Desktop side of phone access: the On/Off switch (off until the user turns it
// on), this computer's name as phones see it, phones asking to connect (a
// needs-you card: Allow / Deny) and the allowed phones (Remove).
import React from 'react';
import { Button, Input, Modal } from 'ugly-app/client';
import { useRouter } from '../../router';
import {
  decidePhone,
  remoteLinkStatus,
  removePhone,
  renameThisComputer,
  restartIndexTask,
  setPhoneAccess,
  thisComputer,
  type ComputerInfo,
  type RemoteLinkStatus,
} from '../index/indexClient';
import { formatActive } from '../ui/homeModel';
import { SANS, themeVars, useHarnessMode, v } from '../ui/theme';

const POLL_MS = 5_000;

/** "just now", "5 min ago", "Yesterday". */
function ago(ts: number): string {
  const f = formatActive(ts);
  if (f === 'now') return 'just now';
  return /^\d/.test(f) ? `${f} ago` : f;
}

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
          // The task's token was rejected (expired): a fresh task gets the current one from Studio. Once.
          if (s.signedOut === true && !restarted.current) {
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

/** "Phone access: On/Off" (Home and the session menu). */
export function PhoneAccessSwitch({
  status,
  onChange,
  id = 'phone-access-toggle',
}: {
  status: RemoteLinkStatus | null;
  onChange: (s: RemoteLinkStatus) => void;
  id?: string;
}): React.ReactElement {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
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
        onClick={() => {
          setBusy(true);
          setError(null);
          setPhoneAccess(!on)
            .then(onChange)
            .catch((e: unknown) => {
              setError(errText(e));
            })
            .finally(() => {
              setBusy(false);
            });
        }}
      >
        {on ? 'Phone access: On' : 'Phone access: Off'}
      </Button>
      {error !== null && (
        <span style={{ color: v('del'), fontSize: 13 }}>{error}</span>
      )}
    </>
  );
}

/** For the session menu: loads its own state. */
export function PhoneAccessMenuItem(): React.ReactElement {
  const { status, setStatus } = usePhoneAccess();
  return (
    <PhoneAccessSwitch
      status={status}
      onChange={setStatus}
      id="menu-phone-access"
    />
  );
}

/** Phones asking to use this computer: needs-you cards, shown at the top of Home. */
export function PhoneRequests(): React.ReactElement | null {
  const { status, setStatus } = usePhoneAccess();
  const [error, setError] = React.useState<string | null>(null);
  const requests = status?.requests ?? [];
  if (requests.length === 0 && error === null) return null;
  const act = (p: Promise<RemoteLinkStatus>): void => {
    setError(null);
    p.then(setStatus).catch((e: unknown) => {
      setError(errText(e));
    });
  };
  return (
    <section
      aria-label="Phones asking to connect"
      data-id="phone-requests"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {requests.map((r) => (
        <div
          key={r.id}
          data-id={`phone-request-${r.id}`}
          role="group"
          aria-label={`Allow ${r.label} to use this computer?`}
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 12,
            padding: '14px 16px 14px 20px',
            borderRadius: 18,
            background: v('warnSoft'),
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 9,
              height: 9,
              borderRadius: 5,
              background: v('warn'),
            }}
          />
          <span
            style={{
              flex: '999 1 260px',
              minWidth: 0,
              fontSize: 14.5,
              lineHeight: 1.45,
            }}
          >
            <b style={{ fontWeight: 600 }}>Allow this phone?</b>{' '}
            <span style={{ color: v('muted') }}>
              {r.label} · asked {ago(r.at)}. It could read and answer your
              sessions here.
            </span>
          </span>
          <Button
            data-id="phone-request-allow"
            variant="primary"
            style={{ height: 36, borderRadius: 18 }}
            onClick={() => {
              act(decidePhone(r.id, true));
            }}
          >
            Allow
          </Button>
          <Button
            data-id="phone-request-deny"
            variant="ghost"
            style={{ height: 36 }}
            onClick={() => {
              act(decidePhone(r.id, false));
            }}
          >
            Deny
          </Button>
        </div>
      ))}
      {error !== null && (
        <div
          data-id="phone-request-error"
          style={{ color: v('del'), fontSize: 13.5 }}
        >
          {error}
        </div>
      )}
    </section>
  );
}

export function PhoneAccessRow(): React.ReactElement | null {
  const router = useRouter();
  const { status, computer, failed, setStatus, setComputer } = usePhoneAccess();
  const [error, setError] = React.useState<string | null>(null);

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

  const act = (p: Promise<RemoteLinkStatus>): void => {
    setError(null);
    p.then(setStatus).catch((e: unknown) => {
      setError(errText(e));
    });
  };

  const ok = status?.enabled === true && status.connected && status.registered;
  const phones = status?.phones ?? [];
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
        <PhoneAccessSwitch status={status} onChange={setStatus} />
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
      {phones.length > 0 && (
        <div
          data-id="phone-list"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            fontSize: 13.5,
            color: v('muted'),
          }}
        >
          <span>Phones</span>
          {phones.map((p) => (
            <div
              key={p.id}
              data-id={`phone-${p.id}`}
              style={{ display: 'flex', alignItems: 'center', gap: 10 }}
            >
              <span style={{ flex: 1, minWidth: 0, color: v('text') }}>
                {p.label}{' '}
                <span style={{ color: v('muted') }}>
                  · allowed {ago(p.addedAt)}
                </span>
              </span>
              <Button
                data-id="phone-remove"
                aria-label={`Remove ${p.label}`}
                variant="ghost"
                style={{ height: 30 }}
                onClick={() => {
                  act(removePhone(p.id));
                }}
              >
                Remove
              </Button>
            </div>
          ))}
        </div>
      )}
      {error !== null && (
        <div
          data-id="phone-access-error"
          style={{ color: v('del'), fontSize: 13.5 }}
        >
          {error}
        </div>
      )}
    </div>
  );
}
