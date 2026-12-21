// "Fork from turn N": what the fork should try (sent as its first message, ruling 8)
// and its name. A failure (no git repo, ...) shows inline and keeps the popup open.
import React from 'react';
import { Button, Input, Modal } from 'ugly-app/client';
import { SANS, themeVars, useHarnessMode, v } from './theme';

export const FIELD_CSS = `
.fork-field input {
  width: 100%; box-sizing: border-box; height: 38px; padding: 0 12px;
  border-radius: 10px; border: 1px solid var(--h-line); background: var(--h-surface);
  color: var(--h-text); font: inherit; font-size: 14px; outline: none;
}
@media (hover: none) { .fork-field input { font-size: 16px; } }
.fork-field input::placeholder { color: var(--h-muted); }
.fork-field input:focus { border-color: var(--h-accent); box-shadow: 0 0 0 3px var(--h-accentSoft); }
`;

export function forkHeading(turn: number): string {
  return turn === 0 ? 'Fork from the start' : `Fork from turn ${turn}`;
}

export function ForkPopup({
  turn,
  defaultText = '',
  defaultTitle,
  onFork,
  onClose,
}: {
  turn: number;
  defaultText?: string;
  /** `<source title> (fork)`. */
  defaultTitle: string;
  /** Rejects with the reason to show (for example "Forks need a git repo"). */
  onFork: (text: string, title: string) => Promise<void>;
  onClose: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [text, setText] = React.useState(defaultText);
  const [title, setTitle] = React.useState(defaultTitle);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const go = (): void => {
    if (busy) return;
    setBusy(true);
    setError(null);
    onFork(text.trim(), title.trim() === '' ? defaultTitle : title.trim())
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <Modal
      title={forkHeading(turn)}
      onClose={onClose}
      width={440}
      data-id="fork-popup"
    >
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <textarea
          data-id="fork-text"
          aria-label="What should the fork try?"
          rows={4}
          value={text}
          placeholder="What should the fork try? (optional)"
          onChange={(e) => {
            setText(e.target.value);
          }}
          style={{
            width: '100%',
            boxSizing: 'border-box',
            background: v('surface'),
            border: `1px solid ${v('line')}`,
            borderRadius: 12,
            padding: '10px 12px',
            color: v('text'),
            fontSize: 15,
            fontFamily: 'inherit',
            resize: 'vertical',
            outline: 'none',
          }}
        />
        <style>{FIELD_CSS}</style>
        <div
          className="fork-field"
          style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
        >
          <span style={{ fontSize: 12.5, color: v('muted') }}>Name</span>
          <Input
            data-id="fork-title"
            placeholder="Fork name"
            value={title}
            onChange={setTitle}
          />
        </div>
        {error !== null && (
          <div
            data-id="fork-error"
            role="alert"
            style={{ fontSize: 13.5, color: v('del'), lineHeight: 1.4 }}
          >
            {error}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button data-id="fork-cancel" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            data-id="fork-go"
            variant="primary"
            disabled={busy}
            onClick={go}
          >
            {busy ? 'Forking...' : 'Fork'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
