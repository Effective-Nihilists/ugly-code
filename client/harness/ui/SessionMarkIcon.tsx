// The one status mark a session row carries: amber dot (Needs you), a small
// spinner (Working), an accent dot (New: finished since you last looked).
import React from 'react';
import type { RowMark } from './sessionMarks';
import { v } from './theme';

export const MARK_LABEL: Record<Exclude<RowMark, null>, string> = {
  needs_you: 'Needs you',
  working: 'Working',
  new: 'New',
};

const SPIN_CSS = '@keyframes h-mark-spin{to{transform:rotate(360deg)}}';

const dot = (color: string): React.CSSProperties => ({
  display: 'inline-block',
  width: 8,
  height: 8,
  borderRadius: 4,
  background: color,
  flexShrink: 0,
});

export function NewDot({
  sessionId,
  style,
}: {
  sessionId: string;
  style?: React.CSSProperties;
}): React.ReactElement {
  return (
    <span
      role="img"
      aria-label="New"
      title="New: finished since you last looked"
      data-id={`new-${sessionId}`}
      style={{ ...dot(v('accent')), ...style }}
    />
  );
}

export function SessionMarkIcon({
  mark,
  sessionId,
}: {
  mark: RowMark;
  sessionId: string;
}): React.ReactElement | null {
  if (mark === null) return null;
  if (mark === 'new') return <NewDot sessionId={sessionId} />;
  const common = {
    'role': 'img',
    'aria-label': MARK_LABEL[mark],
    'title': MARK_LABEL[mark],
    'data-id': `mark-${mark}-${sessionId}`,
  } as const;
  if (mark === 'needs_you') return <span {...common} style={dot(v('warn'))} />;
  return (
    <span
      {...common}
      style={{ display: 'inline-block', width: 10, height: 10, flexShrink: 0 }}
    >
      <style>{SPIN_CSS}</style>
      <span
        aria-hidden="true"
        style={{
          display: 'block',
          width: 10,
          height: 10,
          boxSizing: 'border-box',
          borderRadius: 5,
          border: `1.5px solid ${v('line')}`,
          borderTopColor: v('ok'),
          animation: 'h-mark-spin .9s linear infinite',
        }}
      />
    </span>
  );
}
