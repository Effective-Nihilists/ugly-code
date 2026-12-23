// The header's "..." menu (an anchored menu, see AnchoredMenu): interrupt, open in terminal, stop the session, fork from the last turn, and
// "Restore what Undo replaced" (each undo saves the files it replaced first;
// the list is shared with the phone, in undoFlow).
import React from 'react';
import { Button } from 'ugly-app/client';
import { harnessLabel } from '../../../shared/harness/harnessRoute';
import type { HarnessKind } from '../../../shared/harness/types';
import { useRouter } from '../../router';
import type { ProxyHandle } from '../proxy/proxyClient';
import { PhoneAccessMenuItem } from '../remote/PhoneAccessRow';
import type { TerminalResult } from './openInTerminal';
import { RecoveryList, type Restored } from './undoFlow';
import { WhatWeAddPopup } from './WhatWeAddPopup';
import { MenuDivider, MenuItem } from './AnchoredMenu';
import { MONO, v } from './theme';

export function SessionMenu({
  handle,
  harness = 'claude',
  running,
  onClose,
  onOpenTerminal,
  onStopped,
  onRestored,
  onRename,
  onDelete,
  turnActions,
}: {
  handle: ProxyHandle;
  /** The session's agent; absent: Claude. */
  harness?: HarnessKind;
  running: boolean;
  onClose: () => void;
  onOpenTerminal: () => Promise<TerminalResult>;
  /** The proxy task was stopped from this menu. */
  onStopped: () => void;
  /** Files were put back from a recovery point. */
  onRestored: (r: Restored) => void;
  /** Open the rename popup. */
  onRename: () => void;
  onDelete: () => Promise<void>;
  turnActions: React.ReactNode;
}): React.ReactElement {
  const router = useRouter();
  const agent = harnessLabel(harness);
  const [note, setNote] = React.useState<string | null>(null);
  const [fallback, setFallback] = React.useState<string | null>(null);
  const [confirming, setConfirming] = React.useState(false);
  const [confirmStop, setConfirmStop] = React.useState(false);

  const [deleting, setDeleting] = React.useState<'confirm' | 'busy'>();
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
    <div
      data-id="session-menu-body"
      style={{ display: 'flex', flexDirection: 'column' }}
    >
      <MenuItem
        data-id="menu-rename"
        label="Rename session"
        onPress={() => {
          onClose();
          onRename();
        }}
      />
      {/* Model, effort and ultracode live on the composer's model chip. */}
      <MenuItem
        data-id="menu-interrupt"
        label="Interrupt"
        disabled={!running}
        onPress={() => {
          run(handle.interrupt());
        }}
      />
      {confirming ? (
        <InlineConfirm
          id="terminal-confirm"
          text={`${agent} is still working. Stop this turn and continue in a terminal?`}
          yesId="terminal-confirm-yes"
          yesLabel="Stop and open"
          noId="terminal-confirm-cancel"
          onYes={() => {
            void openTerminal();
          }}
          onNo={() => {
            setConfirming(false);
          }}
        />
      ) : (
        <MenuItem
          data-id="menu-open-terminal"
          label="Open in terminal"
          onPress={() => {
            if (running) setConfirming(true);
            else void openTerminal();
          }}
        />
      )}
      {confirmStop ? (
        <InlineConfirm
          id="stop-confirm"
          text={`${agent} is still working. Stop this turn and end the session here?`}
          yesId="stop-confirm-yes"
          yesLabel="Stop session"
          yesVariant="error"
          noId="stop-confirm-cancel"
          onYes={stop}
          onNo={() => {
            setConfirmStop(false);
          }}
        />
      ) : (
        <MenuItem
          data-id="menu-stop-session"
          label="Stop session"
          tone="danger"
          onPress={() => {
            if (running) setConfirmStop(true);
            else stop();
          }}
        />
      )}
      {deleting === 'confirm' ? (
        <InlineConfirm
          id="delete-confirm"
          text="Stop this session and permanently delete its history from this computer? This cannot be undone."
          yesId="delete-confirm-yes"
          yesLabel="Delete session"
          yesVariant="error"
          noId="delete-confirm-cancel"
          onNo={() => {
            setDeleting(undefined);
          }}
          onYes={() => {
            setDeleting('busy');
            setNote(null);
            void onDelete()
              .then(onClose)
              .catch((e: unknown) => {
                setDeleting(undefined);
                setNote(e instanceof Error ? e.message : String(e));
              });
          }}
        />
      ) : (
        <MenuItem
          data-id="menu-delete-session"
          label={deleting ? 'Deleting…' : 'Delete session'}
          disabled={!!deleting}
          tone="danger"
          onPress={() => {
            setConfirmStop(false);
            setConfirming(false);
            setDeleting('confirm');
          }}
        />
      )}
      {turnActions}
      <MenuDivider />
      <PhoneAccessMenuItem />
      {/* The added prompt and asset tools are Claude-only (spec ruling 10). */}
      {harness === 'claude' && (
        <MenuItem
          data-id="menu-what-we-add"
          label="What ugly-code adds to Claude"
          onPress={() => {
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
        />
      )}
      <RecoveryList
        handle={handle}
        running={running}
        onRestored={(r) => {
          onClose();
          onRestored(r);
        }}
        onError={setNote}
        compact
      />
      {note !== null && (
        <div
          data-id="menu-note"
          style={{
            fontSize: 12.5,
            color: v('muted'),
            lineHeight: 1.4,
            padding: '6px 10px',
          }}
        >
          {note}
        </div>
      )}
      {fallback !== null && (
        <div
          data-id="menu-command"
          style={{
            fontFamily: MONO,
            fontSize: 12,
            background: v('raised'),
            borderRadius: 9,
            padding: '8px 10px',
            margin: '4px 4px 2px',
            userSelect: 'all',
            wordBreak: 'break-all',
          }}
        >
          {fallback}
        </div>
      )}
    </div>
  );
}

/** A question in place of a row, with two small buttons. */
function InlineConfirm({
  id,
  text,
  yesId,
  yesLabel,
  yesVariant = 'primary',
  noId,
  onYes,
  onNo,
}: {
  id: string;
  text: string;
  yesId: string;
  yesLabel: string;
  yesVariant?: 'primary' | 'error';
  noId: string;
  onYes: () => void;
  onNo: () => void;
}): React.ReactElement {
  return (
    <div
      data-id={id}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '8px 10px',
        margin: '2px 0',
        borderRadius: 9,
        background: v('raised'),
      }}
    >
      <div style={{ fontSize: 13, lineHeight: 1.45 }}>{text}</div>
      <div style={{ display: 'flex', gap: 6 }}>
        <Button
          data-id={yesId}
          variant={yesVariant}
          style={{ height: 30, fontSize: 13 }}
          onClick={onYes}
        >
          {yesLabel}
        </Button>
        <Button
          data-id={noId}
          variant="ghost"
          style={{ height: 30, fontSize: 13 }}
          onClick={onNo}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
