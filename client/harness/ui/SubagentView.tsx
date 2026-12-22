// Read-only history of one sub-agent: its prompt, tool calls, results and final report,
// rendered like the main chat. Items come from its transcript (through the index task,
// polled while it runs) merged with what the proxy saw live. No input: a Stop button
// shows only while it runs in our proxy.
import React from 'react';
import { Button, Pressable } from 'ugly-app/client';
import type {
  ChatItem,
  HarnessKind,
  ProxySnapshot,
  SubagentItem,
} from '../../../shared/harness/types';
import {
  readSubagentHistory,
  type SubagentHistory,
} from '../index/indexClient';
import type { ProxyHandle } from '../proxy/proxyClient';
import { ChatList } from './ChatList';
import { SubagentElapsed, SubagentStatusPill } from './SubagentCard';
import {
  mergeSubagentItems,
  subagentKindLine,
  viewItems,
} from './subagentModel';
import { v } from './theme';

export const POLL_MS = 3000;
/** Polling stops when its transcript has not grown for this long (a lost agent). */
export const STALL_MS = 10 * 60_000;

function cardFromMeta(
  toolUseId: string,
  h: SubagentHistory | null,
  items: ChatItem[],
): SubagentItem | undefined {
  const m = h?.meta;
  if (!m) return undefined;
  return {
    kind: 'subagent',
    id: toolUseId,
    turn: 0,
    description: m.description || 'Sub-agent',
    prompt: '',
    ...(m.agentType !== undefined ? { subagentType: m.agentType } : {}),
    ...(m.model !== undefined ? { model: m.model } : {}),
    background: m.background,
    status: m.finished ? 'done' : 'running',
    agentId: m.agentId,
    toolUses: items.filter((i) => i.kind === 'tool' || i.kind === 'subagent')
      .length,
  };
}

const noAnswer = (): Promise<{ ok: boolean }> => Promise.resolve({ ok: false });
const noop = (): void => undefined;

export function SubagentView({
  sessionId,
  cwd,
  harness = 'claude',
  toolUseId,
  card,
  handle,
  parentTitle,
  onBack,
  onOpen,
}: {
  sessionId: string;
  cwd: string;
  /** Codex reads the sub-agent's own rollout (its card's agentId is the thread id). */
  harness?: HarnessKind;
  toolUseId: string;
  /** Its card in the parent chat, when the parent is the main session. */
  card: SubagentItem | undefined;
  handle: ProxyHandle | null;
  parentTitle: string;
  onBack: () => void;
  onOpen: (toolUseId: string) => void;
}): React.ReactElement {
  const [live, setLive] = React.useState<ChatItem[]>([]);
  const [hist, setHist] = React.useState<SubagentHistory | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [stopNote, setStopNote] = React.useState<string | null>(null);
  const [stopping, setStopping] = React.useState(false);

  // What the proxy saw live, then every new message as it arrives.
  React.useEffect(() => {
    setLive([]);
    if (handle === null) return;
    let alive = true;
    const off = handle.onEvent((e) => {
      if (e.type === 'subItems' && e.toolUseId === toolUseId)
        setLive((prev) => mergeSubagentItems(prev, e.items));
    });
    handle
      .subagent(toolUseId)
      .then((items) => {
        if (alive) setLive((prev) => mergeSubagentItems(items, prev));
      })
      .catch((e: unknown) => {
        console.warn('harness: sub-agent live items failed', e);
      });
    return () => {
      alive = false;
      off();
    };
  }, [handle, toolUseId]);

  const merged = React.useMemo(
    () => mergeSubagentItems(hist?.items ?? [], live),
    [hist, live],
  );
  const shown = card ?? cardFromMeta(toolUseId, hist, merged);
  const running =
    shown === undefined ? hist === null : shown.status === 'running';
  const agentId = card?.taskId ?? card?.agentId;

  // The transcript: now, then every POLL_MS while it runs (until it stops growing for
  // STALL_MS), and once more when it ends.
  React.useEffect(() => {
    let alive = true;
    let t: ReturnType<typeof setInterval> | null = null;
    let bytes = -1;
    let grewAt = Date.now();
    let loading = false;
    const load = (): void => {
      if (loading) return;
      loading = true;
      readSubagentHistory(cwd, sessionId, toolUseId, agentId, harness)
        .then((h) => {
          if (!alive) return;
          setHist(h);
          setLoadError(null);
          if (h.bytes !== bytes) {
            bytes = h.bytes;
            grewAt = Date.now();
          } else if (t !== null && Date.now() - grewAt > STALL_MS) {
            clearInterval(t);
            t = null;
          }
        })
        .catch((e: unknown) => {
          if (alive) setLoadError(e instanceof Error ? e.message : String(e));
        })
        .finally(() => {
          loading = false;
        });
    };
    const poll = (): void => {
      if (t !== null && !document.hidden) load();
    };
    load();
    if (running) {
      t = setInterval(poll, POLL_MS);
      document.addEventListener('visibilitychange', poll);
    }
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', poll);
      if (t !== null) clearInterval(t);
    };
  }, [cwd, sessionId, toolUseId, agentId, harness, running]);

  const items = viewItems(merged, shown);
  const snap: ProxySnapshot = {
    sessionId,
    cwd,
    harness,
    state: running ? 'running' : 'idle',
    items,
    pending: [],
    streamingText: '',
    usage: {},
    slashCommands: [],
    model: shown?.model ?? '',
    turn: 0,
    queued: [],
  };
  const canStop =
    running &&
    handle !== null &&
    card !== undefined &&
    (card.taskId ?? card.agentId) !== undefined;

  return (
    <div
      data-id="subagent-view"
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          padding: '12px 0 12px',
          borderBottom: `1px solid ${v('line')}`,
        }}
      >
        <nav
          aria-label="Breadcrumb"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 13,
            color: v('muted'),
            minWidth: 0,
          }}
        >
          <Pressable
            data-id="subagent-back"
            aria-label={`Back to ${parentTitle}`}
            onPress={onBack}
            style={{
              color: v('accent'),
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              minWidth: 0,
              maxWidth: '50%',
            }}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
              style={{ flexShrink: 0 }}
            >
              <path d="M15 6l-6 6 6 6" />
            </svg>
            <span
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {parentTitle}
            </span>
          </Pressable>
          <span aria-hidden="true">/</span>
          <span
            data-id="subagent-crumb"
            style={{
              color: v('text'),
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              minWidth: 0,
            }}
          >
            {shown?.description ?? 'Sub-agent'}
          </span>
        </nav>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
            fontSize: 12.5,
            color: v('muted'),
          }}
        >
          {shown !== undefined && <SubagentStatusPill status={shown.status} />}
          {shown !== undefined && <span>{subagentKindLine(shown)}</span>}
          {shown !== undefined && <SubagentElapsed card={shown} />}
          <span data-id="subagent-readonly">Read only</span>
          <span style={{ flex: 1 }} />
          {canStop && (
            <Button
              data-id="subagent-stop"
              aria-label={`Stop ${shown?.description ?? 'this sub-agent'}`}
              variant="ghost"
              disabled={stopping}
              style={{
                height: 30,
                padding: '0 12px',
                borderRadius: 15,
                border: `1px solid ${v('line')}`,
                background: v('surface'),
                color: v('del'),
                fontSize: 12.5,
              }}
              onClick={() => {
                setStopping(true);
                handle
                  .stopSubagent(toolUseId)
                  .then((r) => {
                    setStopNote(
                      r.ok
                        ? null
                        : 'It is no longer running here, so it could not be stopped.',
                    );
                  })
                  .catch((e: unknown) => {
                    setStopNote(e instanceof Error ? e.message : String(e));
                  })
                  .finally(() => {
                    setStopping(false);
                  });
              }}
            >
              {stopping ? 'Stopping...' : 'Stop'}
            </Button>
          )}
        </div>
        {stopNote !== null && (
          <div
            data-id="subagent-stop-note"
            style={{ fontSize: 12.5, color: v('del') }}
          >
            {stopNote}
          </div>
        )}
        {hist !== null && hist.omitted > 0 && (
          <div
            data-id="subagent-omitted"
            style={{ fontSize: 12.5, color: v('muted') }}
          >
            Showing the last {hist.items.length} messages. {hist.omitted}{' '}
            earlier ones are only in the transcript.
          </div>
        )}
        {loadError !== null && (
          <div
            data-id="subagent-load-error"
            style={{ fontSize: 12.5, color: v('del') }}
          >
            Could not read its transcript: {loadError}
          </div>
        )}
        {hist !== null && hist.meta === null && live.length === 0 && (
          <div
            data-id="subagent-no-transcript"
            style={{ fontSize: 12.5, color: v('muted') }}
          >
            {card === undefined
              ? 'Agent not found in this session.'
              : 'Its transcript is not on disk yet.'}
          </div>
        )}
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        {hist === null && items.length === 0 && loadError === null ? (
          <div
            data-id="subagent-loading"
            style={{ padding: '16px 0', color: v('muted') }}
          >
            Loading its messages...
          </div>
        ) : (
          <ChatList
            snap={snap}
            onAnswer={noAnswer}
            onReview={noop}
            onOpenSubagent={onOpen}
          />
        )}
      </div>
    </div>
  );
}
