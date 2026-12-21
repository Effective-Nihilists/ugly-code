// The spending-limit card: same frame as the approval card, one button per option.
import React from 'react';
import { Button } from 'ugly-app/client';
import type {
  ApprovalDecision,
  PendingApproval,
  PendingChoice,
} from '../../../shared/harness/types';
import { v } from './theme';
import { waiting } from './toolText';

export function BudgetCard({
  approval,
  choice,
  onAnswer,
}: {
  approval: PendingApproval;
  choice: PendingChoice;
  onAnswer: (
    approvalId: string,
    d: ApprovalDecision,
  ) => Promise<{ ok: boolean }>;
}): React.ReactElement {
  const [busy, setBusy] = React.useState(false);
  const [note, setNote] = React.useState<string | null>(null);

  const answer = (optionId: string): void => {
    setBusy(true);
    setNote(null);
    onAnswer(approval.id, { behavior: 'allow', answers: { choice: optionId } })
      .then((r) => {
        if (!r.ok) setNote('This request was already answered.');
      })
      .catch((e: unknown) => {
        setNote(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const pill = { height: 42, borderRadius: 21, fontSize: 14 } as const;
  return (
    <div
      role="group"
      aria-label={choice.title}
      data-id={`approval-card-${approval.id}`}
      style={{
        borderRadius: 20,
        background: v('surface'),
        border: `2px solid ${v('warn')}`,
        boxShadow: 'var(--h-shadow)',
        padding: 20,
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          fontSize: 14.5,
          fontWeight: 600,
        }}
      >
        <span
          aria-hidden="true"
          style={{
            width: 8,
            height: 8,
            borderRadius: 4,
            background: v('warn'),
          }}
        />
        <span data-id="budget-title">{choice.title}</span>
        <span style={{ flexGrow: 1 }} />
        <span style={{ fontSize: 12.5, color: v('muted'), fontWeight: 400 }}>
          {waiting(approval.askedAt, Date.now())}
        </span>
      </div>
      <div
        data-id="budget-body"
        style={{ fontSize: 14, whiteSpace: 'pre-line', lineHeight: 1.45 }}
      >
        {choice.body}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {choice.options.map((o, i) => (
          <Button
            key={o.id}
            data-id={`budget-${o.id}`}
            aria-label={o.label}
            variant={i === 0 ? 'primary' : 'ghost'}
            disabled={busy}
            style={
              i === 0
                ? {
                    ...pill,
                    background: v('text'),
                    color: v('bg'),
                    fontWeight: 600,
                    padding: '0 20px',
                  }
                : {
                    ...pill,
                    border: `1px solid ${v('line')}`,
                    background: v('surface'),
                    color: o.id === 'off' ? v('muted') : v('text'),
                    padding: '0 18px',
                  }
            }
            onClick={() => {
              answer(o.id);
            }}
          >
            {o.label}
          </Button>
        ))}
      </div>
      {note !== null && (
        <div data-id="budget-note" style={{ fontSize: 13, color: v('del') }}>
          {note}
        </div>
      )}
    </div>
  );
}
