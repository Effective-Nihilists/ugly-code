// Rename a session (the header menu, a Home row, the phone): one field and Save.
import React from 'react';
import { Button, Input, Modal } from 'ugly-app/client';
import type { useRouter } from '../../router';
import { FIELD_CSS } from './ForkPopup';
import { SANS, themeVars, useHarnessMode, v } from './theme';

export function RenamePopup({
  title: current,
  onSave,
  onClose,
}: {
  title: string;
  onSave: (title: string) => Promise<unknown>;
  onClose: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [title, setTitle] = React.useState(current);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const boxRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const input = boxRef.current?.querySelector('input');
    input?.focus();
    input?.select();
  }, []);
  const same = title.trim() === '' || title.trim() === current.trim();
  const save = (): void => {
    if (busy || same) return;
    setBusy(true);
    setError(null);
    onSave(title.trim()).then(onClose, (e: unknown) => {
      setBusy(false);
      setError(e instanceof Error ? e.message : String(e));
    });
  };
  return (
    <Modal
      title="Rename session"
      onClose={onClose}
      width={420}
      data-id="rename-popup"
    >
      <div
        ref={boxRef}
        className="fork-field"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) save();
        }}
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <style>{FIELD_CSS}</style>
        <Input
          data-id="rename-title"
          placeholder="Session name"
          value={title}
          onChange={setTitle}
        />
        {error !== null && (
          <div
            data-id="rename-error"
            role="alert"
            style={{ fontSize: 13.5, color: v('del'), lineHeight: 1.4 }}
          >
            {error}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button data-id="rename-cancel" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            data-id="rename-save"
            variant="primary"
            disabled={busy || same}
            onClick={save}
          >
            {busy ? 'Saving...' : 'Save'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export function openRename(
  router: ReturnType<typeof useRouter>,
  title: string,
  onSave: (title: string) => Promise<unknown>,
): void {
  const pop = router.openPopup(
    <RenamePopup
      title={title}
      onSave={onSave}
      onClose={() => {
        pop.hide();
      }}
    />,
    { mode: 'transient' },
  );
}
