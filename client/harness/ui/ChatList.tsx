// The conversation: user bubbles, assistant markdown, compact tool rows, turn-end rows,
// streaming text and any pending approvals pinned at the bottom.
import React from 'react';
import { FlatList, Pressable, type FlatListHandle } from 'ugly-app/client';
import type {
  ApprovalDecision,
  ChatItem,
  ProxySnapshot,
} from '../../../shared/harness/types';
import {
  aiRounds,
  outcomeSummary,
  stripReplyBlock,
  type AiRound,
} from '../../../shared/harness/aiComments';
import type { AiScan } from '../../../shared/harness/aiCommentSchemas';
import { ApprovalCard } from './ApprovalCard';
import { OutcomeList, SentCommentsCard } from './AiOutcomeCards';
import { FileLink } from './FileLink';
import { expireMissing } from '../native/fileExists';
import { Markdown } from './Markdown';
import { SubagentCard } from './SubagentCard';
import { shownSubagent } from './subagentModel';
import { MONO, v } from './theme';
import { toolTarget, toolVerb } from './toolText';
import { TurnEndRow } from './TurnEndRow';
import { useStickToBottom } from './useStickToBottom';

/** Outcome cards for @ai comments. Absent (or without scan) the chat renders as before. */
export interface ChatAi {
  scan: AiScan | null;
  onOpenFile?: (absPath: string, line: number) => void;
  onOpenTurn?: (turn: number) => void;
}

interface RoundPlan {
  byUser: Map<string, AiRound>;
  byReply: Map<string, AiRound>;
  /** Fallback lists drawn right before a turn row. */
  before: Map<string, AiRound[]>;
  /** Fallback lists drawn after the last item of a turn that has no turn row. */
  after: Map<string, AiRound[]>;
  /** Summary text per turn row id. */
  summary: Map<string, string>;
}

function push(m: Map<string, AiRound[]>, k: string, r: AiRound): void {
  m.set(k, [...(m.get(k) ?? []), r]);
}

/** `settled`: the session is idle with nothing queued, so the last turn can gain no more text
 *  (a reopened session has no turn row to say so). */
function planRounds(items: ChatItem[], settled: boolean): RoundPlan {
  const lastTurn = items.reduce((n, i) => Math.max(n, i.turn), 0);
  const plan: RoundPlan = {
    byUser: new Map(),
    byReply: new Map(),
    before: new Map(),
    after: new Map(),
    summary: new Map(),
  };
  for (const r of aiRounds(items)) {
    plan.byUser.set(r.userItemId, r);
    if (r.result === 'parsed' && r.replyItemId !== null)
      plan.byReply.set(r.replyItemId, r);
    const end = items.find((i) => i.kind === 'turnEnd' && i.turn === r.turn);
    if (end) {
      const text = outcomeSummary(r);
      if (text !== '')
        plan.summary.set(
          end.id,
          [plan.summary.get(end.id), text].filter(Boolean).join(', '),
        );
    }
    const done =
      r.ended || (settled && r.result === 'waiting' && r.turn === lastTurn);
    if (
      (r.result === 'no-block' ||
        r.result === 'bad-json' ||
        r.result === 'waiting') &&
      done
    ) {
      if (end) push(plan.before, end.id, r);
      else {
        const last = [...items].reverse().find((i) => i.turn === r.turn);
        if (last) push(plan.after, last.id, r);
      }
    }
  }
  return plan;
}

type Tool = Extract<ChatItem, { kind: 'tool' }>;

function ToolRow({
  item,
  cwd,
}: {
  item: Tool;
  cwd: string;
}): React.ReactElement {
  const target = toolTarget(item.input);
  const linked = item.paths.length > 0 ? item.paths[0] : null;
  const color = item.status === 'error' ? v('del') : v('muted');
  return (
    <div
      data-id={`tool-${item.id}`}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '6px 0',
        fontSize: 13.5,
        color,
        minWidth: 0,
      }}
    >
      <span style={{ flexShrink: 0 }}>{toolVerb(item.name)}</span>
      <span
        style={{
          fontFamily: MONO,
          fontSize: 12.5,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          minWidth: 0,
        }}
      >
        {linked !== null ? (
          <FileLink path={linked} cwd={cwd} label={target} />
        ) : (
          target
        )}
      </span>
      <span style={{ flexGrow: 1 }} />
      {item.status === 'running' && (
        <span style={{ flexShrink: 0 }}>running</span>
      )}
      {item.status === 'error' && <span style={{ flexShrink: 0 }}>failed</span>}
    </div>
  );
}

function FallbackList({
  round,
  ai,
  cwd,
}: {
  round: AiRound;
  ai: ChatAi;
  cwd: string;
}): React.ReactElement {
  return (
    <OutcomeList
      round={round}
      cwd={cwd}
      scan={ai.scan}
      fallback
      {...(ai.onOpenFile ? { onOpenFile: ai.onOpenFile } : {})}
      {...(ai.onOpenTurn ? { onOpenTurn: ai.onOpenTurn } : {})}
    />
  );
}

function ItemRow({
  item,
  cwd,
  inFlight,
  epoch,
  canUndo,
  onReview,
  onUndo,
  onFork,
  onOpenSubagent,
  ai,
  plan,
}: {
  item: ChatItem;
  cwd: string;
  ai?: ChatAi;
  plan?: RoundPlan;
  /** The turn is still running: do not linkify its text yet. */
  inFlight: boolean;
  epoch: number;
  canUndo: boolean;
  onReview?: (turn: number) => void;
  onUndo?: (turn: number) => void;
  onFork?: (turn: number) => void;
  onOpenSubagent?: (toolUseId: string) => void;
}): React.ReactElement {
  switch (item.kind) {
    case 'user': {
      const round = ai ? plan?.byUser.get(item.id) : undefined;
      if (round)
        return (
          <SentCommentsCard id={item.id} refs={round.refs} text={item.text} />
        );
      return (
        <div
          data-id={`user-${item.id}`}
          style={{ display: 'flex', justifyContent: 'flex-end' }}
        >
          <div
            data-id="user-bubble"
            style={{
              maxWidth: '78%',
              padding: '10px 16px',
              borderRadius: '20px 20px 6px 20px',
              background: v('accentSoft'),
              color: v('text'),
              fontSize: 15,
              lineHeight: 1.55,
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
            }}
          >
            {item.text}
          </div>
        </div>
      );
    }
    case 'assistant': {
      const round = ai ? plan?.byReply.get(item.id) : undefined;
      const text = round ? stripReplyBlock(item.text) : item.text;
      return (
        <>
          {text !== '' && (
            <Markdown
              data-id={`assistant-${item.id}`}
              text={text}
              cwd={cwd}
              epoch={epoch}
              linkify={!inFlight}
            />
          )}
          {round && ai && (
            <div style={{ marginTop: text !== '' ? 14 : 0 }}>
              <OutcomeList
                round={round}
                cwd={cwd}
                scan={ai.scan}
                fallback={false}
                {...(ai.onOpenFile ? { onOpenFile: ai.onOpenFile } : {})}
                {...(ai.onOpenTurn ? { onOpenTurn: ai.onOpenTurn } : {})}
              />
            </div>
          )}
        </>
      );
    }
    case 'tool':
      return <ToolRow item={item} cwd={cwd} />;
    case 'turnEnd':
      return (
        <TurnEndRow
          item={item}
          canUndo={canUndo}
          {...(ai && plan?.summary.get(item.id)
            ? { aiSummary: plan.summary.get(item.id) }
            : {})}
          {...(onReview ? { onReview } : {})}
          {...(onUndo ? { onUndo } : {})}
          {...(onFork ? { onFork } : {})}
        />
      );
    case 'subagent':
      return onOpenSubagent ? (
        <SubagentCard item={item} onOpen={onOpenSubagent} />
      ) : (
        <div aria-disabled="true" style={{ pointerEvents: 'none' }}>
          <SubagentCard item={item} onOpen={() => undefined} />
        </div>
      );
  }
}

export function ChatList({
  snap,
  onAnswer,
  onReview,
  onUndo,
  onFork,
  onOpenSubagent,
  ai,
}: {
  snap: ProxySnapshot;
  /** Outcome cards for sent @ai messages. Absent: those messages render as plain chat. */
  ai?: ChatAi;
  onAnswer: (
    approvalId: string,
    d: ApprovalDecision,
  ) => Promise<{ ok: boolean }>;
  /** Without these (the phone), turn rows show only their summary. */
  onReview?: (turn: number) => void;
  onUndo?: (turn: number) => void;
  /** Fork from a finished turn; with `defaultText` (the plan card) the popup starts with it.
   *  Absent: no Fork buttons (the harness cannot fork, or the phone). */
  onFork?: (turn: number, defaultText?: string) => void;
  /** Open a sub-agent card's read-only history. Without it (the phone) cards are not tappable. */
  onOpenSubagent?: (toolUseId: string) => void;
}): React.ReactElement {
  const boxRef = React.useRef<HTMLDivElement>(null);
  const listRef = React.useRef<FlatListHandle>(null);
  const { away, pin } = useStickToBottom(boxRef);
  const epoch = snap.items.reduce(
    (n, i) => (i.kind === 'turnEnd' ? n + 1 : n),
    0,
  );
  const hasAi = ai !== undefined;
  const settled =
    (snap.state === 'idle' || snap.state === 'error') &&
    snap.queued.length === 0;
  const plan = React.useMemo(
    () => (hasAi ? planRounds(snap.items, settled) : undefined),
    [hasAi, snap.items, settled],
  );
  const lastTurn = snap.items.reduce((n, i) => Math.max(n, i.turn), 0);
  const lastTurnEnded = snap.items.some(
    (i) => i.kind === 'turnEnd' && i.turn === lastTurn,
  );
  const runningTurn =
    snap.state === 'running' && !lastTurnEnded ? lastTurn : -1;
  // The plan card forks from before the plan's turn, with that turn's prompt (ruling 5).
  const planFork = React.useMemo(() => {
    if (onFork === undefined) return undefined;
    const first = snap.items.find(
      (i) => i.kind === 'user' && i.turn === lastTurn,
    );
    const prompt = first?.kind === 'user' ? first.text : '';
    return (): void => {
      onFork(Math.max(0, lastTurn - 1), prompt);
    };
  }, [onFork, snap.items, lastTurn]);
  // Negative stat results expire when a turn ends (Claude may have created the file).
  React.useMemo(() => {
    expireMissing();
  }, [epoch]);
  const canUndo =
    snap.state !== 'running' &&
    snap.state !== 'needs_you' &&
    snap.state !== 'error' &&
    snap.queued.length === 0;

  // Sending a message always jumps to the bottom.
  const lastUserId = [...snap.items]
    .reverse()
    .find((i) => i.kind === 'user')?.id;
  const seenUser = React.useRef(lastUserId);
  React.useEffect(() => {
    if (lastUserId === seenUser.current) return;
    seenUser.current = lastUserId;
    pin();
  }, [lastUserId, pin]);

  const bottom = (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 22,
        paddingTop: 22,
      }}
    >
      {snap.streamingText !== '' && (
        <Markdown
          data-id="streaming-text"
          text={snap.streamingText}
          cwd={snap.cwd}
          linkify={false}
          streaming
        />
      )}
      {snap.state === 'running' &&
        snap.streamingText === '' &&
        snap.pending.length === 0 && (
          <div
            data-id="working-indicator"
            style={{ fontSize: 13.5, color: v('muted') }}
          >
            Working...
          </div>
        )}
      {snap.pending.map((p) => (
        <ApprovalCard
          key={p.id}
          approval={p}
          onAnswer={onAnswer}
          {...(planFork ? { onFork: planFork } : {})}
          harness={snap.harness}
        />
      ))}
      {snap.warning !== undefined && (
        <div
          data-id="session-warning"
          style={{ fontSize: 13.5, color: v('muted') }}
        >
          {snap.warning}
        </div>
      )}
      {snap.error !== undefined && (
        <div
          data-id="session-error"
          style={{ fontSize: 13.5, color: v('del') }}
        >
          {snap.error}
        </div>
      )}
    </div>
  );

  return (
    <div
      ref={boxRef}
      style={{ position: 'relative', height: '100%', width: '100%' }}
    >
      <FlatList
        data-id="chat-list"
        listRef={listRef}
        data={snap.items}
        keyExtractor={(it) => it.id}
        bottom={bottom}
        renderItem={({ item }) => (
          <div style={{ paddingTop: 22 }}>
            {ai &&
              (plan?.before.get(item.id) ?? []).map((r) => (
                <div key={r.userItemId} style={{ marginBottom: 22 }}>
                  <FallbackList round={r} ai={ai} cwd={snap.cwd} />
                </div>
              ))}
            <ItemRow
              ai={ai}
              plan={plan}
              item={
                item.kind === 'subagent'
                  ? shownSubagent(item, snap.state)
                  : item
              }
              cwd={snap.cwd}
              inFlight={item.turn === runningTurn}
              epoch={epoch}
              canUndo={canUndo}
              {...(onReview ? { onReview } : {})}
              {...(onUndo ? { onUndo } : {})}
              {...(onFork && item.turn !== runningTurn ? { onFork } : {})}
              {...(onOpenSubagent ? { onOpenSubagent } : {})}
            />
            {ai &&
              (plan?.after.get(item.id) ?? []).map((r) => (
                <div key={r.userItemId} style={{ marginTop: 22 }}>
                  <FallbackList round={r} ai={ai} cwd={snap.cwd} />
                </div>
              ))}
          </div>
        )}
      />
      {away && (
        <Pressable
          data-id="chat-jump-latest"
          aria-label="Jump to latest message"
          onPress={pin}
          style={{
            position: 'absolute',
            left: '50%',
            bottom: 12,
            transform: 'translateX(-50%)',
            height: 32,
            padding: '0 14px',
            borderRadius: 16,
            background: v('surface'),
            color: v('text'),
            boxShadow: 'var(--h-shadow)',
            border: `1px solid ${v('line')}`,
            fontSize: 13,
            fontWeight: 500,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <span aria-hidden="true">↓</span> Jump to latest
        </Pressable>
      )}
    </div>
  );
}
