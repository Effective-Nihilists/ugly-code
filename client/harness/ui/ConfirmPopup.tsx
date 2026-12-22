// A small confirm dialog (discard edits, overwrite a file changed on disk), shared by
// the Code tab and the file popup.
import React from 'react';
import { Button, Modal } from 'ugly-app/client';
import { SANS, themeVars, useHarnessMode, v } from './theme';

export function ConfirmPopup({
  title,
  body,
  confirmLabel,
  cancelLabel = 'Cancel',
  confirmVariant = 'error',
  idPrefix = 'code-confirm',
  onCancel,
  onConfirm,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel?: string;
  confirmVariant?: 'error' | 'primary';
  /** data-id prefix: `<prefix>-modal`, `<prefix>-cancel`, `<prefix>-yes`. */
  idPrefix?: string;
  onCancel: () => void;
  onConfirm: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  return (
    <Modal
      title={title}
      onClose={onCancel}
      width={420}
      data-id={`${idPrefix}-modal`}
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
        <div
          style={{
            lineHeight: 1.45,
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            maxHeight: '55vh',
            overflowY: 'auto',
          }}
        >
          {body}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button
            data-id={`${idPrefix}-cancel`}
            variant="ghost"
            onClick={onCancel}
          >
            {cancelLabel}
          </Button>
          <Button
            data-id={`${idPrefix}-yes`}
            variant={confirmVariant}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
