// Placeholder for the Code and Changes views; Tasks 10 and 11 replace it and read
// the requested scope (a turn number) from `scopeTurn`.
import React from 'react';
import { v } from './theme';

export function ComingNext({ view, scopeTurn }: { view: 'code' | 'changes'; scopeTurn?: number }): React.ReactElement {
  return (
    <div
      data-id={`coming-next-${view}`}
      data-scope-turn={scopeTurn === undefined ? '' : String(scopeTurn)}
      style={{ padding: 32, color: v('muted'), fontSize: 15 }}
    >
      Coming next
      {scopeTurn !== undefined && ` (turn ${scopeTurn})`}
    </div>
  );
}
