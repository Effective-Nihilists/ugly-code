// Confirm before reverting a turn's files (opened with useRouter().openPopup).
import React from 'react';
import { Button, Modal } from 'ugly-app/client';
import { SANS, themeVars, useHarnessMode, v } from './theme';

export function UndoConfirm({
  turn,
  onCancel,
  onConfirm,
}: {
  turn: number;
  onCancel: () => void;
  onConfirm: () => Promise<string | null>;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  return (
    <Modal title="Undo this turn?" onClose={onCancel} width={420} data-id="undo-turn-modal">
      <div style={{ ...themeVars(mode), fontFamily: SANS, color: v('text'), display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ lineHeight: 1.45 }}>
          Files go back to how they were before turn {turn}. The conversation stays, and Claude is told about the revert.
        </div>
        {error !== null && (
          <div data-id="undo-turn-error" style={{ color: v('del') }}>
            {error}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button data-id="undo-turn-cancel" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            data-id="undo-turn-confirm"
            variant="error"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onConfirm().then((err) => {
                setBusy(false);
                setError(err);
              });
            }}
          >
            Undo
          </Button>
        </div>
      </div>
    </Modal>
  );
}
