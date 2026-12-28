import { CliRequestCard } from './CliRequestCard';
import { cliRequestOf } from '../../../shared/harness/cliRequest';
import { goalUsage } from './goalStatus';
import type { ProxyHandle } from '../proxy/proxyClient';
import { presentationOf } from '../../../shared/harness/presentation';
import { PresentationCard } from './presentationContext';
import { SessionLoading } from './SessionLoading';
import { CODEX_RETRY_PREFIX } from '../../../shared/harness/codexRetry';
import { WorkingIndicator } from './ChatDock';
import { UserMessage } from './ChatFiles';
// The conversation: user bubbles, assistant markdown, compact tool rows, turn-end rows,
// streaming text and any pending approvals pinned at the bottom.
import { usePreference } from './preferences';
import { GeneratedImage } from './GeneratedImage';
import React from 'react';
import { ChatWindow, MESSAGE_INSET } from './ChatWindow';
import { Pressable } from 'ugly-app/client';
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
import {
  ToolDetails,
  ToolSummaryExtras,
  OutputHost,
  RichOutput,
} from './ToolDetails';
import { cleanInput } from '../../../shared/harness/richOutput';
import { FullMessage } from './fullMessage';
import { ApprovalCard } from './ApprovalCard';
import { OutcomeList, SentCommentsCard } from './AiOutcomeCards';
import { FileLink } from './FileLink';
import { expireMissing } from '../native/fileExists';
import { Markdown } from './Markdown';
import { SubagentCard } from './SubagentCard';
import { messagedCards, shownSubagent } from './subagentModel';
import { MONO, v } from './theme';
import {
  groupToolRuns,
  oneLineTarget,
  shownTool,
  toolGroupSummary,
  toolStateLabel,
  toolTarget,
  toolVerb,
  type ToolItem,
} from './toolText';
import { TurnEndRow } from './TurnEndRow';
import { forkBlockedReason } from '../../../shared/harness/forks';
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

/** One finished step, in full: the command or path wraps instead of being cut off. */
function ToolRow({
  item,
  cwd,
}: {
  item: ToolItem;
  cwd: string;
}): React.ReactElement {
  const target = toolTarget(cleanInput(item.input));
  const [open, toggle] = React.useState(false);
  const linked = item.paths.length > 0 ? item.paths[0] : null;
  return (
    <div data-id={`tool-${item.id}`}>
      <div
        style={{
          display: 'flex',
          alignItems: 'baseline',
          gap: 8,
          padding: '3px 0',
          fontSize: 12.5,
          lineHeight: 1.45,
          color: v('muted'),
          minWidth: 0,
        }}
      >
        <Pressable
          data-id={`tool-${item.id}-toggle`}
          aria-expanded={open}
          aria-label={`Details for ${item.name}`}
          onPress={() => {
            toggle(!open);
          }}
          style={{
            display: 'flex',
            alignItems: 'center',
            flexShrink: 0,
            gap: 6,
            color: 'inherit',
          }}
        >
          <Chevron open={open} />
          <span style={{ userSelect: 'text', WebkitUserSelect: 'text' }}>
            {toolVerb(item.name)}
          </span>
        </Pressable>
        <span
          style={{
            fontFamily: MONO,
            fontSize: 12,
            minWidth: 0,
            flex: 1,
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
          }}
        >
          {linked !== null ? (
            <FileLink path={linked} cwd={cwd} label={target} />
          ) : (
            target
          )}
        </span>
      </div>
      {open && <ToolDetails item={item} cwd={cwd} />}
    </div>
  );
}

/** The triangle of a row that opens. */
function Chevron({ open }: { open: boolean }): React.ReactElement {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      aria-hidden="true"
      style={{
        flexShrink: 0,
        transform: open ? 'rotate(90deg)' : 'none',
        transition: 'transform .15s',
      }}
    >
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

/** A step that is running, failed or stopped: one line that opens to the whole command. */
function OpenStepRow({
  item,
  cwd,
  open,
  onToggle,
}: {
  item: ToolItem;
  cwd: string;
  open: boolean;
  onToggle: (id: string) => void;
}): React.ReactElement {
  const target = toolTarget(cleanInput(item.input));
  const label = toolStateLabel(item);
  const failed = item.status === 'error' && item.stopped !== true;
  return (
    <div data-id={`tool-${item.id}`} style={{ minWidth: 0 }}>
      <Pressable
        data-id={`tool-${item.id}-toggle`}
        aria-expanded={open}
        aria-label={`${toolVerb(item.name)} ${oneLineTarget(target).slice(0, 80)}, ${label ?? 'done'}. ${open ? 'Hide' : 'Show'} all of it`}
        onPress={() => {
          onToggle(item.id);
        }}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          width: '100%',
          minWidth: 0,
          padding: '2px 0',
          fontSize: 12.5,
          textAlign: 'left',
          color: failed ? v('del') : v('muted'),
        }}
      >
        <Chevron open={open} />
        <span style={{ flexShrink: 0 }}>{toolVerb(item.name)}</span>
        <span
          data-id={`tool-${item.id}-line`}
          style={{
            fontFamily: MONO,
            fontSize: 12,
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {oneLineTarget(target)}
        </span>
        <span data-id={`tool-${item.id}-state`} style={{ flexShrink: 0 }}>
          {label}
        </span>
      </Pressable>
      {open && <ToolDetails item={item} cwd={cwd} />}
      {!open && item.resultText && (
        <div
          style={{ fontSize: 12, color: v('muted'), overflowWrap: 'anywhere' }}
        >
          {item.resultText.slice(-160)}
        </div>
      )}
    </div>
  );
}

/**
 * A run of tool calls: finished ones fold into one small line ("Ran 3 commands,
 * read 2 files") that opens to every step in full; running and stopped ones
 * stay in view below it, one line each.
 */
function ToolGroupRow({
  id,
  tools,
  cwd,
  openIds,
  onToggle,
}: {
  id: string;
  tools: ToolItem[];
  cwd: string;
  /** Opened groups and steps, by id. */
  openIds: ReadonlySet<string>;
  onToggle: (id: string) => void;
}): React.ReactElement {
  const open = openIds.has(id);
  const failed = tools.filter((t) => t.status === 'error' && !t.stopped);
  const done = tools.filter((t) => t.status === 'done');
  const live = tools.filter(
    (t) => t.status !== 'done' && (t.status !== 'error' || t.stopped),
  );
  const failedId = id + '-failed';
  const failuresOpen = openIds.has(failedId);
  return (
    <div data-id={id} style={{ display: 'flex', flexDirection: 'column' }}>
      {done.length > 0 && (
        <Pressable
          data-id={`${id}-toggle`}
          aria-expanded={open}
          aria-label={`${toolGroupSummary(done)}. ${open ? 'Hide' : 'Show'} the steps`}
          onPress={() => {
            onToggle(id);
          }}
          style={{
            alignSelf: 'flex-start',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '2px 0',
            fontSize: 12.5,
            color: v('muted'),
            textAlign: 'left',
          }}
        >
          <Chevron open={open} />
          <span data-id={`${id}-summary`}>{toolGroupSummary(done)}</span>
        </Pressable>
      )}
      <ToolSummaryExtras tools={tools} />
      {open && done.length > 0 && (
        <div
          data-id={`${id}-steps`}
          style={{
            marginTop: 4,
            marginLeft: 4,
            paddingLeft: 12,
            borderLeft: `2px solid ${v('line')}`,
          }}
        >
          {done.map((t) => (
            <ToolRow key={t.id} item={t} cwd={cwd} />
          ))}
        </div>
      )}
      {failed.length > 0 && (
        <>
          <Pressable
            data-id={failedId}
            aria-expanded={failuresOpen}
            aria-label={`${failuresOpen ? 'Hide' : 'Show'} ${failed.length} failed steps`}
            onPress={() => {
              onToggle(failedId);
            }}
            style={{
              alignSelf: 'flex-start',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '2px 0',
              fontSize: 12.5,
              color: v('del'),
            }}
          >
            <Chevron open={failuresOpen} />
            {failed.length} failed {failed.length === 1 ? 'step' : 'steps'}
          </Pressable>
          {failuresOpen && (
            <div
              style={{ paddingLeft: 12, borderLeft: `2px solid ${v('del')}` }}
            >
              {failed.map((t) => (
                <ToolRow key={t.id} item={t} cwd={cwd} />
              ))}
            </div>
          )}
        </>
      )}
      {live.map((t) => (
        <OpenStepRow
          key={t.id}
          item={t}
          cwd={cwd}
          open={openIds.has(t.id)}
          onToggle={onToggle}
        />
      ))}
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
  onReview,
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
  onReview?: (turn: number) => void;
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
              borderRadius: '14px 14px 4px 14px',
              background: v('raised'),
              color: v('text'),
              fontSize: 'var(--chat-size,15px)',
              lineHeight: 1.55,
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
            }}
          >
            <UserMessage text={item.text} />
            <FullMessage item={item} />
          </div>
        </div>
      );
    }
    case 'assistant': {
      if (item.generatedImage)
        return <GeneratedImage path={item.generatedImage} />;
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
          {item.blocks && <RichOutput blocks={item.blocks} cwd={cwd} />}
          <FullMessage item={item} />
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
    case 'tool': {
      const request = cliRequestOf(item);
      if (request)
        return <CliRequestCard key={item.id} id={item.id} request={request} />;
      const data = presentationOf(item);
      const fallback = <ToolRow item={item} cwd={cwd} />;
      return data ? (
        <PresentationCard id={item.id} data={data} fallback={fallback} />
      ) : (
        fallback
      );
    }
    case 'turnEnd':
      return (
        <TurnEndRow
          item={item}
          {...(ai && plan?.summary.get(item.id)
            ? { aiSummary: plan.summary.get(item.id) }
            : {})}
          {...(onReview ? { onReview } : {})}
        />
      );
    case 'subagent':
      return onOpenSubagent ? (
        <SubagentCard cwd={cwd} item={item} onOpen={onOpenSubagent} />
      ) : (
        <div aria-disabled="true" style={{ pointerEvents: 'none' }}>
          <SubagentCard cwd={cwd} item={item} onOpen={() => undefined} />
        </div>
      );
  }
}

export function ChatList({
  hasComposer = false,
  earlier,
  onEarlier,
  visibleItems,
  outgoing,
  snap,
  reviewApproval,
  onAnswer,
  onReview,
  onFork,
  onOpenSubagent,
  ai,
}: {
  hasComposer?: boolean;
  earlier?: React.ReactNode;
  onEarlier?: (() => void) | undefined;
  visibleItems?: ChatItem[] | undefined;
  snap: ProxySnapshot;
  reviewApproval?: ProxyHandle['reviewApproval'];
  outgoing?: readonly { id: string; text: string; accepted: boolean }[];
  /** Outcome cards for sent @ai messages. Absent: those messages render as plain chat. */
  ai?: ChatAi;
  onAnswer: (
    approvalId: string,
    d: ApprovalDecision,
  ) => Promise<{ ok: boolean }>;
  /** Offer review on turns that changed files. */
  onReview?: (turn: number) => void;
  /** Fork from a finished turn; with `defaultText` (the plan card) the popup starts with it.
   *  Absent: no Fork buttons (the harness, or the phone's computer, cannot fork). */
  onFork?: (turn: number, defaultText?: string) => void;
  /** Open a sub-agent card's read-only history. Without it (the phone) cards are not tappable. */
  onOpenSubagent?: (toolUseId: string) => void;
}): React.ReactElement {
  const outputHost = React.useMemo(
    () => ({ sessionId: snap.sessionId, harness: snap.harness }),
    [snap.sessionId, snap.harness],
  );
  const boxRef = React.useRef<HTMLDivElement>(null);
  const messageSize = usePreference('text');
  const codeSize = usePreference('code');

  const previousMessage = React.useRef<() => void>(null);
  const { away, pin, measuring } = useStickToBottom(
    boxRef,
    snap.items.length > 0 || !!snap.streamingText,
  );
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
  // Fork is offered only where this harness can fork that turn (a Codex fork needs a
  // finished turn) and the session knows its turn numbers.
  const forkFrom = React.useCallback(
    (turn: number): boolean =>
      onFork !== undefined &&
      forkBlockedReason(snap.harness, turn, snap.noFork) === undefined,
    [onFork, snap.harness, snap.noFork],
  );
  // The plan card forks from before the plan's turn, with that turn's prompt (ruling 5).
  const planFork = React.useMemo(() => {
    if (onFork === undefined || !forkFrom(Math.max(0, lastTurn - 1)))
      return undefined;
    const first = snap.items.find(
      (i) => i.kind === 'user' && i.turn === lastTurn,
    );
    const prompt = first?.kind === 'user' ? first.text : '';
    return (): void => {
      onFork(Math.max(0, lastTurn - 1), prompt);
    };
  }, [onFork, forkFrom, snap.items, lastTurn]);
  // Negative stat results expire when a turn ends (Claude may have created the file).
  React.useMemo(() => {
    expireMissing();
  }, [epoch]);
  // Sending a message always jumps to the bottom.
  const lastUserId =
    outgoing?.at(-1)?.id ??
    [...snap.items].reverse().find((i) => i.kind === 'user')?.id;
  const seenUser = React.useRef(lastUserId);
  React.useEffect(() => {
    if (lastUserId === seenUser.current) return;
    seenUser.current = lastUserId;
    pin();
  }, [lastUserId, pin]);

  const bottom = (
    <div
      className="chat-tail"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 22,
        paddingBottom: 'calc(var(--chat-overlap, 0px) + 8px)',
      }}
    >
      {outgoing?.map((m) => (
        <div
          key={m.id}
          data-id="outgoing-message"
          data-message-key={'outgoing:' + m.id}
        >
          <ItemRow
            item={{ kind: 'user', id: m.id, text: m.text, turn: snap.turn + 1 }}
            cwd={snap.cwd}
            epoch={epoch}
            inFlight
          />
          <div
            style={{
              textAlign: 'right',
              fontSize: 12,
              color: v('muted'),
              marginTop: 4,
            }}
          >
            {m.accepted ? 'Sent' : 'Sending…'}
          </div>
        </div>
      ))}
      {snap.streamingText !== '' && (
        <Markdown
          data-id="streaming-text"
          text={snap.streamingText}
          cwd={snap.cwd}
          linkify={false}
          streaming
        />
      )}
      {!hasComposer && <WorkingIndicator snap={snap} />}
      {snap.pending.map((p) => (
        <ApprovalCard
          key={p.id + ':' + String(p.askedAt)}
          reviewApproval={reviewApproval}
          approval={p}
          onAnswer={onAnswer}
          {...(planFork ? { onFork: planFork } : {})}
          harness={snap.harness}
        />
      ))}
      {snap.warning &&
        goalUsage(snap) === undefined &&
        (snap.state === 'running' ||
          !snap.warning.startsWith(CODEX_RETRY_PREFIX)) && (
          <div
            data-id="session-warning"
            style={{ fontSize: 13.5, color: v('muted') }}
          >
            {snap.harness === 'codex' &&
            snap.warning.startsWith("Codex couldn't save diagnostic logs") ? (
              <details>
                <summary style={{ cursor: 'pointer' }}>
                  Codex couldn’t save diagnostic logs. Show troubleshooting
                  steps
                </summary>
                {snap.warning}
              </details>
            ) : (
              snap.warning
            )}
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

  // A SendMessage to a sub-agent shows that agent's card: a resumed one runs again there.
  const canReview = onReview !== undefined;
  const rows = React.useMemo(
    () =>
      groupToolRuns(
        visibleItems ?? snap.items,
        messagedCards(snap.items, snap.nestedAgents),
      ).filter(
        (row) =>
          row.kind !== 'item' ||
          row.item.kind !== 'turnEnd' ||
          (canReview && row.item.paths.length > 0) ||
          plan?.summary.has(row.item.id) === true ||
          plan?.before.has(row.item.id) === true ||
          plan?.after.has(row.item.id),
      ),
    [snap.items, snap.nestedAgents, canReview, plan, visibleItems],
  );
  // Opened step groups, kept here so a row scrolled out and back stays open.
  const [openGroups, setOpenGroups] = React.useState<ReadonlySet<string>>(
    new Set(),
  );
  const toggleGroup = React.useCallback((id: string) => {
    setOpenGroups((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  // A plain function, not a component: a component made here would remount every render.
  const itemBlock = (item: ChatItem): React.ReactElement => (
    <div style={{ paddingTop: MESSAGE_INSET }}>
      {ai &&
        (plan?.before.get(item.id) ?? []).map((r) => (
          <div key={r.userItemId} style={{ marginBottom: 22 }}>
            <FallbackList round={r} ai={ai} cwd={snap.cwd} />
          </div>
        ))}
      <ItemRow
        ai={ai}
        plan={plan}
        item={item.kind === 'subagent' ? shownSubagent(item, snap.state) : item}
        cwd={snap.cwd}
        inFlight={item.turn === runningTurn}
        epoch={epoch}
        {...(onReview ? { onReview } : {})}
        {...(onOpenSubagent ? { onOpenSubagent } : {})}
      />
      {ai &&
        (plan?.after.get(item.id) ?? []).map((r) => (
          <div key={r.userItemId} style={{ marginTop: 22 }}>
            <FallbackList round={r} ai={ai} cwd={snap.cwd} />
          </div>
        ))}
    </div>
  );

  return (
    <OutputHost.Provider value={outputHost}>
      <div
        ref={boxRef}
        style={
          {
            'position': 'relative',
            'height': '100%',
            'width': '100%',
            '--chat-size': messageSize + 'px',
            '--chat-code-size': codeSize + 'px',
          } as React.CSSProperties
        }
      >
        {measuring && <SessionLoading overlay />}
        <ChatWindow
          measuring={measuring}
          previousMessage={previousMessage}
          isMessage={(row) =>
            row.kind === 'item' &&
            (row.item.kind === 'assistant' || row.item.kind === 'user')
          }
          away={away}
          data={rows}
          onEarlier={onEarlier}
          // The phone's header floats over the list: start below it, scroll under it.
          top={
            <>
              <div style={{ height: 'var(--h-pad-top, 0px)' }} />
              {earlier}
            </>
          }
          bottom={bottom}
          renderItem={({ item: row }) =>
            row.kind === 'agent' ? (
              <div style={{ paddingTop: 12 }}>
                {onOpenSubagent ? (
                  <SubagentCard
                    cwd={snap.cwd}
                    item={shownSubagent(row.card, snap.state)}
                    onOpen={onOpenSubagent}
                    via={row.id}
                  />
                ) : (
                  <div aria-disabled="true" style={{ pointerEvents: 'none' }}>
                    <SubagentCard
                      cwd={snap.cwd}
                      item={shownSubagent(row.card, snap.state)}
                      onOpen={() => undefined}
                      via={row.id}
                    />
                  </div>
                )}
              </div>
            ) : row.kind === 'tools' ? (
              <div style={{ paddingTop: 12 }}>
                <ToolGroupRow
                  id={row.id}
                  tools={row.tools.map((t) =>
                    shownTool(t, snap.state, lastTurn),
                  )}
                  cwd={snap.cwd}
                  openIds={openGroups}
                  onToggle={toggleGroup}
                />
                {ai &&
                  row.tools.flatMap((t) =>
                    (plan?.after.get(t.id) ?? []).map((r) => (
                      <div key={r.userItemId} style={{ marginTop: 22 }}>
                        <FallbackList round={r} ai={ai} cwd={snap.cwd} />
                      </div>
                    )),
                  )}
              </div>
            ) : (
              itemBlock(row.item)
            )
          }
        />
        {away && (
          <div
            style={{
              position: 'absolute',
              left: '50%',
              bottom: 'calc(var(--chat-overlap, 0px) + 12px)',
              transform: 'translateX(-50%)',
              display: 'flex',
              gap: 8,
              whiteSpace: 'nowrap',
            }}
          >
            <Pressable
              data-id="chat-jump-previous"
              aria-label="Jump to previous message"
              onPress={() => {
                previousMessage.current?.();
              }}
              style={jumpStyle}
            >
              <span aria-hidden="true">↑</span> Previous
            </Pressable>
            <Pressable
              data-id="chat-jump-latest"
              aria-label="Jump to latest message"
              onPress={pin}
              style={jumpStyle}
            >
              <span aria-hidden="true">↓</span> Jump to latest
            </Pressable>
          </div>
        )}
      </div>
    </OutputHost.Provider>
  );
}

const jumpStyle: React.CSSProperties = {
  height: 36,
  padding: '0 12px',
  borderRadius: 18,
  background: v('surface'),
  color: v('text'),
  boxShadow: 'var(--h-shadow)',
  border: `1px solid ${v('line')}`,
  fontSize: 13,
  fontWeight: 500,
  display: 'flex',
  alignItems: 'center',
  gap: 6,
};
