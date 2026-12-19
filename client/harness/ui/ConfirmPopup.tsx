// A small confirm dialog (discard edits, overwrite a file changed on disk), shared by
// the Code tab and the file popup.
import React from 'react';
import { Button, Modal } from 'ugly-app/client';
import { SANS, themeVars, useHarnessMode, v } from './theme';

export function ConfirmPopup({
  title,
  body,
  confirmLabel,
  onCancel,
  onConfirm,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  return (
    <Modal
      title={title}
      onClose={onCancel}
      width={420}
      data-id="code-confirm-modal"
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
        <div style={{ lineHeight: 1.45 }}>{body}</div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button
            data-id="code-confirm-cancel"
            variant="ghost"
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            data-id="code-confirm-yes"
            variant="error"
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
