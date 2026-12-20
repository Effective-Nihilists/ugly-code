// "N @ai" next to a file in the Code view's lists: how many open comments it holds.
import React from 'react';
import { MONO, v } from './theme';

export function AiCountChip({
  path,
  n,
}: {
  /** The file's path relative to the session folder (used in the data-id). */
  path: string;
  n: number;
}): React.ReactElement {
  return (
    <span
      data-id={`code-ai-count-${path}`}
      aria-label={`${n} @ai comment${n === 1 ? '' : 's'}`}
      style={{
        marginLeft: 'auto',
        flexShrink: 0,
        padding: '1px 7px',
        borderRadius: 9,
        background: v('raised'),
        color: v('muted'),
        fontFamily: MONO,
        fontSize: 11,
      }}
    >
      {n} @ai
    </span>
  );
}
