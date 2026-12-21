// One pending tool approval: tool, what it touches (mono), Allow / Always allow / Deny.
import React from 'react';
import { Button, Input } from 'ugly-app/client';
import type {
  ApprovalDecision,
  HarnessKind,
  PendingApproval,
} from '../../../shared/harness/types';
import { MONO, v } from './theme';
import {
  AskInputSchema,
  PlanInputSchema,
  PlanCard,
  QuestionCard,
} from './QuestionCards';
import { BudgetCard } from './BudgetCard';
import { approvalTitle, toolTarget, waiting } from './toolText';

/** AskUserQuestion and ExitPlanMode get their own cards; any other tool the generic one. */
export function ApprovalCard({
  approval,
  onAnswer,
  onFork,
  harness = 'claude',
}: {
  approval: PendingApproval;
  /** The session's agent, named in the card copy; absent: Claude. */
  harness?: HarnessKind;
  onAnswer: (
    approvalId: string,
    d: ApprovalDecision,
  ) => Promise<{ ok: boolean }>;
  /** The plan card's Fork (from before the plan's turn). */
  onFork?: () => void;
}): React.ReactElement {
  if (approval.choice !== undefined)
    return (
      <BudgetCard
        approval={approval}
        choice={approval.choice}
        onAnswer={onAnswer}
      />
    );
  if (approval.toolName === 'AskUserQuestion') {
    const q = AskInputSchema.safeParse(approval.input);
    if (q.success)
      return (
        <QuestionCard
          approval={approval}
          input={q.data}
          onAnswer={onAnswer}
          harness={harness}
        />
      );
    console.error(
      'harness: AskUserQuestion input did not parse',
      q.error.message,
    );
  }
  if (approval.toolName === 'ExitPlanMode') {
    const p = PlanInputSchema.safeParse(approval.input);
    if (p.success)
      return (
        <PlanCard
          approval={approval}
          plan={p.data.plan}
          onAnswer={onAnswer}
          {...(onFork ? { onFork } : {})}
        />
      );
    console.error('harness: ExitPlanMode input has no plan', p.error.message);
  }
  return (
    <GenericApprovalCard
      approval={approval}
      onAnswer={onAnswer}
      harness={harness}
    />
  );
}

function GenericApprovalCard({
  approval,
  onAnswer,
  harness,
}: {
  approval: PendingApproval;
  harness: HarnessKind;
  onAnswer: (
    approvalId: string,
    d: ApprovalDecision,
  ) => Promise<{ ok: boolean }>;
}): React.ReactElement {
  const [denying, setDenying] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [note, setNote] = React.useState<string | null>(null);

  const answer = (d: ApprovalDecision): void => {
    setBusy(true);
    setNote(null);
    onAnswer(approval.id, d)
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

  const pill = { height: 42, borderRadius: 7, fontSize: 14 } as const;
  return (
    <div
      role="group"
      aria-label="Approval needed"
      data-id={`approval-card-${approval.id}`}
      style={{
        borderBlock: `1px solid ${v('warn')}`,
        padding: '16px 0',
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
        <span
          data-id="approval-title"
          style={{
            font: '500 22px var(--font-heading)',
            letterSpacing: '-.025em',
          }}
        >
          {approvalTitle(approval.toolName)}
        </span>
        <span style={{ flexGrow: 1 }} />
        <span style={{ fontSize: 12.5, color: v('muted'), fontWeight: 400 }}>
          {waiting(approval.askedAt, Date.now())}
        </span>
      </div>
      <div style={{ fontSize: 13, color: v('muted') }}>{approval.toolName}</div>
      <div
        data-id="approval-target"
        style={{
          fontFamily: MONO,
          fontSize: 13.5,
          background: v('raised'),
          borderRadius: 12,
          padding: '12px 14px',
          wordBreak: 'break-all',
          whiteSpace: 'pre-wrap',
        }}
      >
        {toolTarget(approval.input)}
      </div>
      {denying ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <Input
            data-id="approval-deny-reason"
            placeholder="Tell Claude why (optional)"
            value={reason}
            onChange={setReason}
          />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <Button
              data-id="approval-deny-confirm"
              variant="error"
              disabled={busy}
              style={pill}
              onClick={() => {
                answer({
                  behavior: 'deny',
                  message:
                    reason.trim() === ''
                      ? 'Denied by the user.'
                      : reason.trim(),
                });
              }}
            >
              Deny
            </Button>
            <Button
              data-id="approval-deny-cancel"
              variant="ghost"
              style={pill}
              onClick={() => {
                setDenying(false);
              }}
            >
              Back
            </Button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <Button
            data-id="approval-allow"
            variant="primary"
            disabled={busy}
            style={{
              ...pill,
              background: v('accent'),
              color: v('accentText'),
              fontWeight: 600,
              padding: '0 20px',
            }}
            onClick={() => {
              answer({ behavior: 'allow' });
            }}
          >
            Allow
          </Button>
          {approval.canAlwaysAllow && (
            <Button
              data-id="approval-always"
              variant="ghost"
              disabled={busy}
              style={{
                ...pill,
                border: `1px solid ${v('line')}`,
                background: v('surface'),
                color: v('text'),
                padding: '0 18px',
              }}
              onClick={() => {
                answer({ behavior: 'allow', always: true });
              }}
            >
              Always allow
            </Button>
          )}
          <Button
            data-id="approval-deny"
            variant="ghost"
            disabled={busy}
            style={{ ...pill, color: v('muted'), padding: '0 18px' }}
            onClick={() => {
              // Codex takes no reason with a decline (spec ruling 4), so none is asked.
              if (harness === 'codex')
                answer({ behavior: 'deny', message: 'Denied by the user.' });
              else setDenying(true);
            }}
          >
            {harness === 'codex' ? 'Deny' : 'Deny…'}
          </Button>
        </div>
      )}
      {note !== null && (
        <div data-id="approval-note" style={{ fontSize: 13, color: v('del') }}>
          {note}
        </div>
      )}
    </div>
  );
}
