// Approvals that are really questions for the user:
//  - AskUserQuestion: Claude's questions with their options (plus "Other" free text);
//    the answers go back in updatedInput.answers, keyed by question text, as the SDK expects.
//  - ExitPlanMode: the full plan (markdown, scrollable) with Approve or Send for revision.
import React from 'react';
import { Button, Input, Pressable, ScrollView } from 'ugly-app/client';
import { MdastViewer } from 'ugly-app/markdown/client';
import { z } from 'zod';
import type {
  ApprovalDecision,
  HarnessKind,
  PendingApproval,
} from '../../../shared/harness/types';
import { harnessLabel } from '../../../shared/harness/harnessRoute';
import {
  appendQuote,
  PLAN_DRAFT_KEY,
  planBlocks,
  revisionMessage,
  shouldToggleQuote,
} from './planBlocks';
import { useHarnessMode, v } from './theme';

const OptionSchema = z.object({
  label: z.string(),
  description: z.string().optional().catch(undefined),
});
const QuestionSchema = z.object({
  question: z.string(),
  header: z.string().optional().catch(undefined),
  options: z.array(OptionSchema),
  multiSelect: z.boolean().optional().catch(undefined),
  /** Codex: the answer is a secret (a password field; never shown back). */
  secret: z.boolean().optional().catch(undefined),
});
export const AskInputSchema = z.object({
  questions: z.array(QuestionSchema).min(1),
});
export const PlanInputSchema = z.object({ plan: z.string() });

export type AskInput = z.infer<typeof AskInputSchema>;

/** One question's state: chosen labels and the "Other" text (used when `other` is on). */
export interface QuestionState {
  picked: string[];
  other: boolean;
  otherText: string;
}

/** The answers map for updatedInput, or null while a question is unanswered. */
export function answersFor(
  input: AskInput,
  states: QuestionState[],
): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (let i = 0; i < input.questions.length; i++) {
    const q = input.questions[i];
    const s = states[i] ?? { picked: [], other: false, otherText: '' };
    const parts = [...s.picked];
    if (s.other && s.otherText.trim() !== '') parts.push(s.otherText.trim());
    if (parts.length === 0) return null;
    out[q.question] = parts.join(', ');
  }
  return out;
}

/** Toggle `label` in a question's state (single select replaces, multi select adds/removes). */
export function pick(
  s: QuestionState,
  label: string,
  multi: boolean,
): QuestionState {
  if (multi) {
    const has = s.picked.includes(label);
    return {
      ...s,
      picked: has ? s.picked.filter((l) => l !== label) : [...s.picked, label],
    };
  }
  return { ...s, picked: [label], other: false };
}

function Shell({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      role="group"
      aria-label={title}
      data-id={id}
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
        <span data-id="approval-title">{title}</span>
      </div>
      {children}
    </div>
  );
}

const pill = { height: 42, borderRadius: 21, fontSize: 14 } as const;

/** The typed answer fields (Other, and a Codex secret) look like the card's other fields. */
const ANSWER_CSS = `
.h-qanswer input{width:100%;height:42px;box-sizing:border-box;padding:0 14px;border-radius:12px;border:1px solid var(--h-line);background:var(--h-surface);color:var(--h-text);font:inherit;font-size:15px;outline:none;transition:border-color .15s,box-shadow .15s}
.h-qanswer input::placeholder{color:var(--h-muted)}
.h-qanswer input:focus{border-color:var(--h-accent);box-shadow:0 0 0 3px var(--h-accentSoft)}
`;

function useAnswer(
  approvalId: string,
  onAnswer: (
    approvalId: string,
    d: ApprovalDecision,
  ) => Promise<{ ok: boolean }>,
  onOk?: () => void,
): {
  busy: boolean;
  note: string | null;
  answer: (d: ApprovalDecision) => void;
} {
  const [busy, setBusy] = React.useState(false);
  const [note, setNote] = React.useState<string | null>(null);
  const answer = (d: ApprovalDecision): void => {
    setBusy(true);
    setNote(null);
    onAnswer(approvalId, d)
      .then((r) => {
        if (!r.ok) setNote('This request was already answered.');
        onOk?.();
      })
      .catch((e: unknown) => {
        setNote(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        setBusy(false);
      });
  };
  return { busy, note, answer };
}

function Note({ note }: { note: string | null }): React.ReactElement | null {
  if (note === null) return null;
  return (
    <div data-id="approval-note" style={{ fontSize: 13, color: v('del') }}>
      {note}
    </div>
  );
}

/** A question card's title, naming the session's agent. */
export function questionTitle(count: number, harness: HarnessKind): string {
  const who = harnessLabel(harness);
  return count === 1 ? `${who} has a question` : `${who} has some questions`;
}

export function QuestionCard({
  approval,
  input,
  onAnswer,
  harness = 'claude',
}: {
  approval: PendingApproval;
  input: AskInput;
  /** Absent: Claude. */
  harness?: HarnessKind;
  onAnswer: (
    approvalId: string,
    d: ApprovalDecision,
  ) => Promise<{ ok: boolean }>;
}): React.ReactElement {
  const [states, setStates] = React.useState<QuestionState[]>(() =>
    input.questions.map(() => ({ picked: [], other: false, otherText: '' })),
  );
  const { busy, note, answer } = useAnswer(approval.id, onAnswer);
  const answers = answersFor(input, states);
  const set = (i: number, s: QuestionState): void => {
    setStates((all) => all.map((x, j) => (j === i ? s : x)));
  };
  const optStyle = (on: boolean): React.CSSProperties => ({
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    textAlign: 'left',
    padding: '10px 14px',
    borderRadius: 14,
    border: `1.5px solid ${on ? v('accent') : v('line')}`,
    background: on ? v('accentSoft') : v('surface'),
    color: v('text'),
  });
  return (
    <Shell
      id={`question-card-${approval.id}`}
      title={questionTitle(input.questions.length, harness)}
    >
      <style>{ANSWER_CSS}</style>
      {input.questions.map((q, i) => {
        const s = states[i];
        const multi = q.multiSelect === true;
        return (
          <div
            key={i}
            data-id={`question-${i}`}
            style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
          >
            {q.header !== undefined && q.header !== '' && (
              <span style={{ fontSize: 12, color: v('muted') }}>
                {q.header}
              </span>
            )}
            <div style={{ fontSize: 15, lineHeight: 1.45 }}>{q.question}</div>
            {multi && (
              <span style={{ fontSize: 12.5, color: v('muted') }}>
                Pick any that apply.
              </span>
            )}
            {q.options.map((o) => {
              const on = s.picked.includes(o.label);
              return (
                <Pressable
                  key={o.label}
                  data-id={`question-${i}-option-${o.label}`}
                  aria-label={o.label}
                  aria-pressed={on}
                  onPress={() => {
                    set(i, pick(s, o.label, multi));
                  }}
                  style={optStyle(on)}
                >
                  <span style={{ fontWeight: 500, fontSize: 14 }}>
                    {o.label}
                  </span>
                  {o.description !== undefined && o.description !== '' && (
                    <span style={{ fontSize: 13, color: v('muted') }}>
                      {o.description}
                    </span>
                  )}
                </Pressable>
              );
            })}
            {q.secret === true && (
              <Input
                className="h-qanswer"
                data-id={`question-${i}-secret`}
                type="password"
                placeholder="Your answer"
                value={s.otherText}
                onChange={(t) => {
                  set(i, { ...s, other: true, otherText: t });
                }}
              />
            )}
            {q.secret !== true && (
              <Pressable
                data-id={`question-${i}-other`}
                aria-label="Other, type your own answer"
                aria-pressed={s.other}
                onPress={() => {
                  set(i, {
                    ...s,
                    other: !s.other,
                    picked: multi || s.other ? s.picked : [],
                  });
                }}
                style={optStyle(s.other)}
              >
                <span style={{ fontWeight: 500, fontSize: 14 }}>Other</span>
              </Pressable>
            )}
            {q.secret !== true && s.other && (
              <Input
                className="h-qanswer"
                data-id={`question-${i}-other-text`}
                placeholder="Your answer"
                value={s.otherText}
                onChange={(t) => {
                  set(i, { ...s, otherText: t });
                }}
              />
            )}
          </div>
        );
      })}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <Button
          data-id="question-submit"
          variant="primary"
          disabled={busy || answers === null}
          style={{
            ...pill,
            background: v('text'),
            color: v('bg'),
            fontWeight: 600,
            padding: '0 20px',
          }}
          onClick={() => {
            if (answers !== null) answer({ behavior: 'allow', answers });
          }}
        >
          Send answers
        </Button>
        <Button
          data-id="question-skip"
          variant="ghost"
          disabled={busy}
          style={{ ...pill, color: v('muted'), padding: '0 18px' }}
          onClick={() => {
            answer({
              behavior: 'deny',
              message:
                'The user chose not to answer. Continue without these answers or ask in chat.',
            });
          }}
        >
          Skip
        </Button>
      </div>
      <Note note={note} />
    </Shell>
  );
}

/** Markdown at the container's width (MdastViewer needs a pixel width). */
function PlanMarkdown({
  text,
  dataId = 'plan-text',
}: {
  text: string;
  dataId?: string;
}): React.ReactElement {
  const ref = React.useRef<HTMLDivElement>(null);
  const [width, setWidth] = React.useState(0);
  const mode = useHarnessMode();
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) setWidth(Math.max(200, e.contentRect.width));
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);
  return (
    <div
      ref={ref}
      data-id={dataId}
      style={{ width: '100%', minWidth: 0, fontSize: 14.5, lineHeight: 1.55 }}
    >
      {width > 0 && (
        <MdastViewer
          width={width}
          markdown={text}
          isDark={mode === 'dark'}
          streaming={false}
        />
      )}
    </div>
  );
}

function readDraft(key: string): string {
  try {
    return window.sessionStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function writeDraft(key: string, text: string): void {
  try {
    if (text === '') window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, text);
  } catch {
    // storage unavailable (private mode): the draft just is not kept across reloads
  }
}

/** Plans longer than this many lines scroll inside the card. */
const PLAN_SCROLL_LINES = 24;

export function PlanCard({
  approval,
  plan,
  onAnswer,
  onFork,
}: {
  approval: PendingApproval;
  plan: string;
  onAnswer: (
    approvalId: string,
    d: ApprovalDecision,
  ) => Promise<{ ok: boolean }>;
  /** Fork from before this plan's turn, the plan's prompt in the popup. Absent: no Fork. */
  onFork?: () => void;
}): React.ReactElement {
  const key = PLAN_DRAFT_KEY(approval.id);
  const [text, setText] = React.useState(() => readDraft(key));
  // A stored draft means the user was mid-revision before a reload: reopen straight there.
  const [revising, setRevising] = React.useState(() => readDraft(key) !== '');
  const [open, setOpen] = React.useState<number | null>(null);
  const { busy, note, answer } = useAnswer(approval.id, onAnswer, () => {
    writeDraft(key, '');
  });
  const long = plan.split('\n').length > PLAN_SCROLL_LINES;
  const blocks = React.useMemo(() => planBlocks(plan), [plan]);
  const edit = (next: string): void => {
    setText(next);
    writeDraft(key, next);
  };
  const box = {
    background: v('raised'),
    borderRadius: 12,
    padding: '4px 14px',
    ...(long
      ? {
          height: 'min(55vh, 520px)',
          display: 'flex',
          flexDirection: 'column' as const,
        }
      : {}),
  };
  return (
    <Shell id={`plan-card-${approval.id}`} title="Review Claude's plan">
      <div style={box}>
        {revising ? (
          <ScrollView data-id="plan-scroll">
            {blocks.map((b, i) => (
              <div key={i} style={{ position: 'relative' }}>
                <Pressable
                  data-id={`plan-block-${i}`}
                  aria-label={`Plan part ${String(i + 1)}`}
                  aria-pressed={open === i}
                  activeOpacity={1}
                  onPress={(e?: React.MouseEvent) => {
                    const t = e?.target;
                    const sel = window.getSelection()?.toString() ?? '';
                    if (
                      !shouldToggleQuote(t instanceof Element ? t : null, sel)
                    )
                      return;
                    setOpen(open === i ? null : i);
                  }}
                  style={{
                    userSelect: 'text',
                    WebkitUserSelect: 'text',
                    display: 'block',
                    width: '100%',
                    borderRadius: 8,
                    background: open === i ? v('accentSoft') : 'transparent',
                  }}
                >
                  <PlanMarkdown text={b} dataId={`plan-block-text-${i}`} />
                </Pressable>
                {open === i && (
                  <Button
                    data-id={`plan-quote-${i}`}
                    aria-label={`Quote plan part ${String(i + 1)}`}
                    variant="ghost"
                    style={{
                      height: 28,
                      borderRadius: 14,
                      fontSize: 12.5,
                      padding: '0 12px',
                      color: v('accent'),
                      background: v('accentSoft'),
                    }}
                    onClick={() => {
                      edit(appendQuote(text, b));
                      setOpen(null);
                    }}
                  >
                    Quote
                  </Button>
                )}
              </div>
            ))}
          </ScrollView>
        ) : long ? (
          <ScrollView data-id="plan-scroll">
            <PlanMarkdown text={plan} />
          </ScrollView>
        ) : (
          <PlanMarkdown text={plan} />
        )}
      </div>
      {revising ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <textarea
            data-id="plan-revise-text"
            aria-label="What should change?"
            rows={4}
            value={text}
            placeholder="What should change? Tap a part of the plan to quote it. (optional)"
            onChange={(e) => {
              edit(e.target.value);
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
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <Button
              data-id="plan-revise-send"
              variant="primary"
              disabled={busy}
              style={{
                ...pill,
                background: v('text'),
                color: v('bg'),
                fontWeight: 600,
                padding: '0 20px',
              }}
              onClick={() => {
                answer({ behavior: 'deny', message: revisionMessage(text) });
              }}
            >
              Send for revision
            </Button>
            <Button
              data-id="plan-revise-back"
              variant="ghost"
              style={{ ...pill, color: v('muted'), padding: '0 18px' }}
              onClick={() => {
                setRevising(false);
                setOpen(null);
              }}
            >
              Back
            </Button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <Button
            data-id="plan-approve"
            variant="primary"
            disabled={busy}
            style={{
              ...pill,
              background: v('text'),
              color: v('bg'),
              fontWeight: 600,
              padding: '0 20px',
            }}
            onClick={() => {
              answer({ behavior: 'allow' });
            }}
          >
            Approve plan
          </Button>
          <Button
            data-id="plan-revise"
            variant="ghost"
            disabled={busy}
            style={{ ...pill, color: v('muted'), padding: '0 18px' }}
            onClick={() => {
              setRevising(true);
            }}
          >
            Send for revision
          </Button>
          {onFork && (
            <Button
              data-id="plan-fork"
              aria-label="Fork from before this plan"
              variant="ghost"
              style={{ ...pill, color: v('accent'), padding: '0 18px' }}
              onClick={onFork}
            >
              Fork
            </Button>
          )}
        </div>
      )}
      <Note note={note} />
    </Shell>
  );
}
