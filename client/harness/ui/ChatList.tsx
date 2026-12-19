// The conversation: user bubbles, assistant markdown, compact tool rows, turn-end rows,
// streaming text and any pending approvals pinned at the bottom.
import React from 'react';
import { FlatList, type FlatListHandle } from 'ugly-app/client';
import type {
  ApprovalDecision,
  ChatItem,
  ProxySnapshot,
} from '../../../shared/harness/types';
import { ApprovalCard } from './ApprovalCard';
import { FileLink } from './FileLink';
import { expireMissing } from '../native/fileExists';
import { Markdown } from './Markdown';
import { SubagentCard } from './SubagentCard';
import { shownSubagent } from './subagentModel';
import { MONO, v } from './theme';
import { toolTarget, toolVerb } from './toolText';
import { TurnEndRow } from './TurnEndRow';

const STICK_PX = 80;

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

function ItemRow({
  item,
  cwd,
  inFlight,
  epoch,
  canUndo,
  onReview,
  onUndo,
  onOpenSubagent,
}: {
  item: ChatItem;
  cwd: string;
  /** The turn is still running: do not linkify its text yet. */
  inFlight: boolean;
  epoch: number;
  canUndo: boolean;
  onReview?: (turn: number) => void;
  onUndo?: (turn: number) => void;
  onOpenSubagent?: (toolUseId: string) => void;
}): React.ReactElement {
  switch (item.kind) {
    case 'user':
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
    case 'assistant':
      return (
        <Markdown
          data-id={`assistant-${item.id}`}
          text={item.text}
          cwd={cwd}
          epoch={epoch}
          linkify={!inFlight}
        />
      );
    case 'tool':
      return <ToolRow item={item} cwd={cwd} />;
    case 'turnEnd':
      return (
        <TurnEndRow
          item={item}
          canUndo={canUndo}
          {...(onReview ? { onReview } : {})}
          {...(onUndo ? { onUndo } : {})}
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
  onOpenSubagent,
}: {
  snap: ProxySnapshot;
  onAnswer: (
    approvalId: string,
    d: ApprovalDecision,
  ) => Promise<{ ok: boolean }>;
  /** Without these (the phone), turn rows show only their summary. */
  onReview?: (turn: number) => void;
  onUndo?: (turn: number) => void;
  /** Open a sub-agent card's read-only history. Without it (the phone) cards are not tappable. */
  onOpenSubagent?: (toolUseId: string) => void;
}): React.ReactElement {
  const listRef = React.useRef<FlatListHandle>(null);
  const stick = React.useRef(true);
  const layoutH = React.useRef(0);
  const sizeRef = React.useRef(0);
  const epoch = snap.items.reduce(
    (n, i) => (i.kind === 'turnEnd' ? n + 1 : n),
    0,
  );
  const lastTurn = snap.items.reduce((n, i) => Math.max(n, i.turn), 0);
  const lastTurnEnded = snap.items.some(
    (i) => i.kind === 'turnEnd' && i.turn === lastTurn,
  );
  const runningTurn =
    snap.state === 'running' && !lastTurnEnded ? lastTurn : -1;
  // Negative stat results expire when a turn ends (Claude may have created the file).
  React.useMemo(() => {
    expireMissing();
  }, [epoch]);
  const canUndo =
    snap.state !== 'running' &&
    snap.state !== 'needs_you' &&
    snap.state !== 'error' &&
    snap.queued.length === 0;

  // Stable callbacks: FlatList re-subscribes (and re-fires the size callback) when they change.
  const onLayout = React.useCallback((l: { height: number }) => {
    layoutH.current = l.height;
  }, []);
  const onScroll = React.useCallback((offset: number) => {
    stick.current = offset + layoutH.current >= sizeRef.current - STICK_PX;
  }, []);
  const onContentSizeChange = React.useCallback((size: number) => {
    sizeRef.current = size;
    // Follow new content only while the reader is at the bottom.
    if (stick.current) listRef.current?.scrollTo(size);
  }, []);

  // Sending a message always jumps to the bottom.
  const lastUserId = [...snap.items]
    .reverse()
    .find((i) => i.kind === 'user')?.id;
  const seenUser = React.useRef(lastUserId);
  React.useEffect(() => {
    if (lastUserId === seenUser.current) return;
    seenUser.current = lastUserId;
    stick.current = true;
    listRef.current?.scrollTo(sizeRef.current);
  }, [lastUserId]);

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
        <ApprovalCard key={p.id} approval={p} onAnswer={onAnswer} />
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
    <FlatList
      data-id="chat-list"
      listRef={listRef}
      data={snap.items}
      keyExtractor={(it) => it.id}
      bottom={bottom}
      onLayout={onLayout}
      onScroll={onScroll}
      onContentSizeChange={onContentSizeChange}
      renderItem={({ item }) => (
        <div style={{ paddingTop: 22 }}>
          <ItemRow
            item={
              item.kind === 'subagent' ? shownSubagent(item, snap.state) : item
            }
            cwd={snap.cwd}
            inFlight={item.turn === runningTurn}
            epoch={epoch}
            canUndo={canUndo}
            {...(onReview ? { onReview } : {})}
            {...(onUndo ? { onUndo } : {})}
            {...(onOpenSubagent ? { onOpenSubagent } : {})}
          />
        </div>
      )}
    />
  );
}
