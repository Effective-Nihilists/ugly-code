import React from 'react';
import { Button, Modal, ValidatedTextInput } from 'ugly-app/client';
import { SANS, themeVars, useHarnessMode, v } from './theme';

export function GoalEditor({
  objective,
  codex,
  queued,
  save,
  close,
}: {
  objective: string;
  codex: boolean;
  queued: boolean;
  save: (text: string) => Promise<unknown>;
  close: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [text, setText] = React.useState(objective);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const next = text.trim();
  const reserved =
    next === 'clear' || (codex && ['pause', 'resume'].includes(next));
  const disabled = busy || !next || next === objective.trim() || reserved;
  const submit = () => {
    if (disabled) return;
    setBusy(true);
    setError('');
    save('/goal ' + next).then(close, (e: unknown) => {
      setBusy(false);
      setError(e instanceof Error ? e.message : String(e));
    });
  };
  return (
    <Modal title="Edit goal" width={540} data-id="goal-editor" onClose={close}>
      <div
        style={{
          ...themeVars(mode),
          display: 'grid',
          gap: 12,
          fontFamily: SANS,
          color: v('text'),
          fontSize: 14,
        }}
      >
        <ValidatedTextInput<string>
          data-id="goal-objective"
          aria-label="Goal objective"
          multiline
          autoFocus
          value={text}
          valueToText={(s) => s}
          textToValue={(s) => s}
          onChangeText={setText}
          disabled={busy}
          textStyle={{ minHeight: 120, maxHeight: '40vh', fontSize: 16 }}
        />
        {queued && (
          <div>
            Claude will receive this change after the current turn and any
            queued messages.
          </div>
        )}
        {(reserved || error) && (
          <div role="alert" style={{ color: v('del') }}>
            {reserved
              ? 'That word is a goal command. Enter a full objective.'
              : error}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button data-id="goal-cancel" variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            data-id="goal-save"
            variant="primary"
            disabled={disabled}
            onClick={submit}
          >
            {busy ? 'Saving…' : queued ? 'Queue change' : 'Save goal'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
