import type { ProxyHandle } from '../proxy/proxyClient';
import { cleanInput } from '../../../shared/harness/richOutput';
import {
  fieldsFor,
  formContent,
  maskDetails,
  safeAuthUrl,
} from '../../../shared/harness/elicitation';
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
  reviewApproval,
  approval,
  onAnswer,
  onFork,
  harness = 'claude',
}: {
  approval: PendingApproval;
  reviewApproval?: ProxyHandle['reviewApproval'];
  /** The session's agent, named in the card copy; absent: Claude. */
  harness?: HarnessKind;
  onAnswer: (
    approvalId: string,
    d: ApprovalDecision,
  ) => Promise<{ ok: boolean }>;
  /** The plan card's Fork (from before the plan's turn). */
  onFork?: () => void;
}): React.ReactElement {
  if (approval.incomplete)
    return (
      <FullApproval
        preview={approval}
        harness={harness}
        load={reviewApproval}
        {...(onFork ? { onFork } : {})}
      />
    );
  if (approval.elicitation)
    return (
      <Elicitation key={approval.id} approval={approval} onAnswer={onAnswer} />
    );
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

// An incomplete preview never gets approval controls. Resolve it separately
// from chat updates and discard the result when the request goes away.
function FullApproval({
  preview,
  harness,
  load,
  onFork,
}: {
  preview: PendingApproval;
  harness: HarnessKind;
  load: ProxyHandle['reviewApproval'];
  onFork?: () => void;
}) {
  const [attempt, retry] = React.useReducer((n: number) => n + 1, 0);
  const [full, setFull] =
    React.useState<Awaited<ReturnType<NonNullable<typeof load>>>>();
  const [error, fail] = React.useState('');
  const { id, askedAt, toolName } = preview;
  React.useEffect(() => {
    if (!load) return;
    const abort = new AbortController();
    fail('');
    setFull(undefined);
    void load({ id, askedAt, toolName }, abort.signal)
      .then((result) => {
        if (!abort.signal.aborted) setFull(result);
      })
      .catch((e: unknown) => {
        if (!abort.signal.aborted)
          fail(e instanceof Error ? e.message : String(e));
      });
    return () => {
      abort.abort();
    };
  }, [load, id, askedAt, toolName, attempt]);
  if (full)
    return (
      <ApprovalCard
        approval={full.approval}
        harness={harness}
        {...(onFork ? { onFork } : {})}
        onAnswer={async (_, decision) => {
          try {
            return await full.answer(decision);
          } catch (e) {
            setFull(undefined);
            fail(e instanceof Error ? e.message : String(e));
            return { ok: false };
          }
        }}
      />
    );
  return (
    <div data-id="approval-incomplete" role="status">
      <strong>{approvalTitle(toolName)}</strong>
      {!load ? (
        <div>Open this request on your computer.</div>
      ) : error ? (
        <>
          <div>{error}</div>
          <Button variant="ghost" data-id="approval-retry" onClick={retry}>
            Reload full request
          </Button>
        </>
      ) : (
        <div>Loading the full request from your computer…</div>
      )}
    </div>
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

  const visible = cleanInput(approval.input);
  const target = toolTarget(visible);
  const decisionReason =
    harness === 'claude' && typeof visible.decisionReason === 'string'
      ? visible.decisionReason.trim()
      : '';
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
      {decisionReason && (
        <div
          data-id="approval-reason"
          style={{ fontSize: 14, lineHeight: 1.45, overflowWrap: 'anywhere' }}
        >
          <strong>Why Claude is asking</strong>
          <div>{decisionReason}</div>
        </div>
      )}
      <div style={{ fontSize: 13, color: v('muted') }}>{approval.toolName}</div>
      <div
        data-id="approval-target"
        style={{
          fontFamily: MONO,
          fontSize: 13.5,
          background: v('raised'),
          borderRadius: 12,
          padding: '12px 14px',
          maxHeight: '38dvh',
          overflow: 'auto',
          wordBreak: 'break-all',
          whiteSpace: 'pre-wrap',
        }}
      >
        {target}
      </div>
      <div
        data-id="approval-scope"
        style={{
          maxHeight: '38vh',
          overflow: 'auto',
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
          fontSize: 14,
        }}
      >
        {Object.entries(visible)
          .filter(
            ([key, value]) =>
              value != null &&
              !(key === 'decisionReason' && decisionReason) &&
              !(key === 'description' && value === approval.input.reason) &&
              !(typeof value === 'string' && value === target),
          )
          .map(([key, value]) => (
            <div key={key}>
              <b>{key} </b>
              {typeof value === 'string'
                ? value
                : JSON.stringify(value, null, 2)}
            </div>
          ))}
        {approval.canAlwaysAllow && approval.permissionUpdates && (
          <div>
            <b>Proposed permission changes</b>
            <div>
              {maskDetails(JSON.stringify(approval.permissionUpdates, null, 2))}
            </div>
          </div>
        )}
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
            {harness === 'codex' && approval.toolName === 'Permissions'
              ? 'Allow for turn'
              : 'Allow once'}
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
              {harness === 'codex'
                ? 'Allow for session'
                : 'Apply permission changes'}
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

function Elicitation({
  approval,
  onAnswer,
}: Pick<React.ComponentProps<typeof ApprovalCard>, 'approval' | 'onAnswer'>) {
  const fields = fieldsFor(approval.elicitation?.schema);
  const url = safeAuthUrl(approval.elicitation?.url);
  const [answers, setAnswers] = React.useState<Record<string, string>>(() =>
    Object.fromEntries(
      (fields ?? [])
        .filter((f) => f.default !== undefined && !f.secret)
        .map((f) => [f.name, String(f.default)]),
    ),
  );
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  function answer(decision: ApprovalDecision) {
    setBusy(true);
    onAnswer(approval.id, decision)
      .then((r) => {
        setFailed(!r.ok);
      })
      .catch(() => {
        setFailed(true);
      })
      .finally(() => {
        setBusy(false);
      });
  }
  return (
    <div
      data-id="mcp-elicitation"
      style={{
        display: 'grid',
        gap: 12,
        background: v('raised'),
        padding: 16,
        borderRadius: 12,
        overflowWrap: 'anywhere',
      }}
    >
      <b>{approval.toolName.slice(5)}</b>
      <small>This request expires after 10 minutes.</small>
      <div>
        {typeof approval.input.description === 'string'
          ? approval.input.description
          : ''}
      </div>
      {url && (
        <a
          data-id="mcp-auth"
          href={url}
          target="_blank"
          rel="noopener noreferrer"
        >
          Continue at {new URL(url).host}
        </a>
      )}
      {!fields && <span>This server requested an unsupported form.</span>}
      {fields?.map((f, j) => (
        <div key={f.name}>
          <div>
            {f.title ?? f.name}
            {f.required ? ' *' : ''}
          </div>
          {f.description && <div>{f.description}</div>}
          {f.options && (
            <div>
              {f.type === 'array' ? 'Separate selections with commas. ' : ''}
              {f.options.join(', ')}
            </div>
          )}
          <Input
            data-id={'mcp-field-' + String(j)}
            aria-label={f.title ?? f.name}
            type={f.secret ? 'password' : 'text'}
            value={
              Object.hasOwn(answers, f.name) ? (answers[f.name] ?? '') : ''
            }
            onChange={(x) => {
              setAnswers((a) => ({ ...a, [f.name]: x }));
            }}
          />
        </div>
      ))}
      <div style={{ display: 'flex', gap: 10 }}>
        <Button
          data-id="mcp-submit"
          disabled={busy || !formContent(approval.elicitation?.schema, answers)}
          onClick={() => {
            answer({ behavior: 'allow', answers });
          }}
        >
          {url ? 'I finished signing in' : 'Submit'}
        </Button>
        <Button
          data-id="mcp-decline"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            answer({ behavior: 'deny', message: 'Declined' });
          }}
        >
          Decline
        </Button>
      </div>
      {failed && (
        <span>
          Could not send the response. Check the fields and try again.
        </span>
      )}
    </div>
  );
}
