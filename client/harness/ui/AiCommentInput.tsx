// The small inline input the Code view shows at a line to add an @ai comment.
// Enter submits a one-line text, Cmd/Ctrl-Enter a multi-line one, Escape cancels.
// It sits inside the code view (absolute at the anchor); it is not a popup.
import React from 'react';
import { Button, SelectView } from 'ugly-app/client';
import { AI_OPENERS, type AiOpener } from '../../../shared/harness/aiComments';
import { SANS, MONO, v } from './theme';

const LINE_PX = 20;
const MAX_ROWS = 4;

export function AiCommentInput(p: {
  anchorTop: number;
  anchorLeft: number;
  askOpener: boolean;
  /** Text to start with (editing an existing comment). */
  initial?: string;
  onSubmit(text: string, opener?: AiOpener): void;
  onCancel(): void;
  busy?: boolean;
  error?: string | null;
  /** Shown under the error (an "Ask in chat" action). */
  extra?: React.ReactNode;
}): React.ReactElement {
  const [text, setText] = React.useState(p.initial ?? '');
  const [opener, setOpener] = React.useState<AiOpener | undefined>(undefined);
  const ref = React.useRef<HTMLTextAreaElement>(null);
  React.useEffect(() => {
    ref.current?.focus();
  }, []);
  const addLabel = p.initial === undefined ? 'Add' : 'Save';

  const rows = Math.min(MAX_ROWS, Math.max(1, text.split('\n').length));
  const ready =
    text.trim() !== '' && (!p.askOpener || opener !== undefined) && !p.busy;
  const submit = (): void => {
    if (ready) p.onSubmit(text.trim(), opener);
  };

  return (
    <div
      data-id="ai-input-box"
      style={{
        position: 'absolute',
        top: p.anchorTop,
        left: p.anchorLeft,
        width: 380,
        maxWidth: 'calc(100% - 16px)',
        boxSizing: 'border-box',
        padding: 8,
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        background: v('surface'),
        border: `1px solid ${v('line')}`,
        borderRadius: 12,
        boxShadow: 'var(--h-shadow)',
        zIndex: 6,
        fontFamily: SANS,
      }}
    >
      {p.askOpener && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ fontSize: 12.5, color: v('muted') }}>
            How do comments start in this file?
          </div>
          <div data-id="ai-input-opener">
            <SelectView<AiOpener>
              items={AI_OPENERS.map((o) => ({ value: o, text: o }))}
              value={opener}
              onChange={setOpener}
            />
          </div>
        </div>
      )}
      <textarea
        ref={ref}
        data-id="ai-input"
        aria-label="@ai comment"
        rows={rows}
        value={text}
        placeholder="What should Claude do here?"
        onChange={(e) => {
          setText(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            p.onCancel();
            return;
          }
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing)
            return;
          // One line: Enter submits. Several lines (Shift-Enter adds one): Cmd/Ctrl-Enter.
          if (!text.includes('\n') || e.metaKey || e.ctrlKey) {
            e.preventDefault();
            submit();
          }
        }}
        style={{
          width: '100%',
          boxSizing: 'border-box',
          resize: 'none',
          lineHeight: `${LINE_PX}px`,
          maxHeight: LINE_PX * MAX_ROWS + 12,
          padding: '6px 8px',
          border: `1px solid ${v('line')}`,
          borderRadius: 8,
          background: v('bg'),
          color: v('text'),
          fontFamily: MONO,
          fontSize: 13,
          outline: 'none',
        }}
      />
      {p.error !== undefined && p.error !== null && (
        <div
          data-id="ai-input-error"
          style={{ fontSize: 12.5, color: v('muted') }}
        >
          {p.error}
        </div>
      )}
      {p.extra}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
        <Button
          data-id="ai-input-cancel"
          aria-label="Cancel"
          variant="ghost"
          onClick={() => {
            p.onCancel();
          }}
        >
          Cancel
        </Button>
        <Button
          data-id="ai-input-submit"
          aria-label={`${addLabel} @ai comment`}
          disabled={!ready}
          onClick={submit}
        >
          {addLabel}
        </Button>
      </div>
    </div>
  );
}
