// Placeholder for 'compare/:a/:b' until the compare view (forks Task 5) replaces it.
import React from 'react';

export default function ComparePage(
  props: Record<string, unknown>,
): React.ReactElement {
  const a = typeof props.a === 'string' ? props.a : '';
  const b = typeof props.b === 'string' ? props.b : '';
  return (
    <div
      data-id="compare-page"
      style={{
        boxSizing: 'border-box',
        padding:
          'calc(24px + var(--safe-area-inset-top)) calc(24px + var(--safe-area-inset-right)) calc(24px + var(--safe-area-inset-bottom)) calc(24px + var(--safe-area-inset-left))',
      }}
    >
      <h1 style={{ fontSize: 18 }}>Compare</h1>
      <div data-id="compare-a">{a}</div>
      <div data-id="compare-b">{b}</div>
    </div>
  );
}
