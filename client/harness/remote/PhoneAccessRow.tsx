// Desktop Home: this computer's name (as the phone shows it) and whether the
// phone link is up. Rename opens a small popup.
import React from 'react';
import { Button, Input, Modal } from 'ugly-app/client';
import { useRouter } from '../../router';
import { remoteLinkStatus, renameThisComputer, thisComputer, type ComputerInfo, type RemoteLinkStatus } from '../index/indexClient';
import { SANS, themeVars, useHarnessMode, v } from '../ui/theme';

const POLL_MS = 10_000;

function RenamePopup({ name, onCancel, onSave }: { name: string; onCancel: () => void; onSave: (name: string) => Promise<string | null> }): React.ReactElement {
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
    <Modal title="Name this computer" onClose={onCancel} width={420} data-id="rename-computer-modal">
      <div style={{ ...themeVars(mode), fontFamily: SANS, color: v('text'), display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ lineHeight: 1.45, color: v('muted') }}>Your phone lists your sessions under this name.</div>
        <Input data-id="rename-computer-input" aria-label="Computer name" value={text} onChange={setText} />
        {error !== null && <div style={{ color: v('del'), fontSize: 13.5 }}>{error}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button data-id="rename-computer-cancel" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button data-id="rename-computer-save" variant="primary" disabled={busy} onClick={save}>
            Save
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function statusText(s: RemoteLinkStatus | null): string {
  if (s === null) return 'Checking phone access...';
  if (!s.enabled) return `Phone access is off${s.reason !== undefined ? `: ${s.reason}` : '.'}`;
  if (s.connected && s.registered) return 'Phone access: connected. Open code.ugly.bot on your phone, signed in, to answer and chat.';
  return `Phone access: connecting${s.error !== undefined ? ` (${s.error})` : '...'}`;
}

export function PhoneAccessRow(): React.ReactElement | null {
  const router = useRouter();
  const [computer, setComputer] = React.useState<ComputerInfo | null>(null);
  const [status, setStatus] = React.useState<RemoteLinkStatus | null>(null);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    let alive = true;
    const poll = (): void => {
      Promise.all([thisComputer(), remoteLinkStatus()])
        .then(([c, s]) => {
          if (!alive) return;
          setComputer(c);
          setStatus(s);
          setFailed(false);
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
            return e instanceof Error ? e.message : String(e);
          }
        }}
      />,
      { mode: 'transient' },
    );
  };

  const ok = status?.enabled === true && status.connected && status.registered;
  return (
    <div data-id="phone-access" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, fontSize: 13.5, color: v('muted') }}>
      <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 4, background: ok ? v('ok') : v('line') }} />
      <span data-id="phone-access-status" style={{ flex: '1 1 260px', minWidth: 0 }}>
        {computer !== null && (
          <>
            <b style={{ color: v('text'), fontWeight: 600 }}>{computer.name}</b>
            {' · '}
          </>
        )}
        {statusText(status)}
      </span>
      {computer !== null && (
        <Button data-id="rename-computer" variant="ghost" onClick={rename} style={{ height: 32 }}>
          Rename
        </Button>
      )}
    </div>
  );
}
