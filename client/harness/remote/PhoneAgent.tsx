import React from 'react';
import { Button, Modal } from 'ugly-app/client';
import { HistoryChunk, readChunks } from '../../../shared/harness/historyPage';
import type {
  ProxySnapshot,
  ChatItem,
  SubagentItem,
} from '../../../shared/harness/types';
import type { ProxyHandle } from '../proxy/proxyClient';
import { ChatList } from '../ui/ChatList';
import { ImageHost } from '../ui/GeneratedImage';
import { mergeSubagentItems, viewItems } from '../ui/subagentModel';
import { pageRelay } from './remoteClient';

export function PhoneAgent({
  fallback,
  computerId,
  snap,
  handle,
  open,
  close,
}: {
  fallback: SubagentItem;
  computerId: string;
  snap: ProxySnapshot;
  handle: ProxyHandle | null;
  open: (item: SubagentItem) => void;
  close: () => void;
}) {
  const { id } = fallback;
  const card = [...snap.items, ...(snap.nestedAgents ?? [])].find(
    (i) => i.id === id,
  );
  const agent = card?.kind === 'subagent' ? card : fallback;
  const [full, setFull] = React.useState<SubagentItem>();
  const [clipError, setClipError] = React.useState(false);
  const agentId = agent.taskId ?? agent.agentId;
  const running = agent.status === 'running';
  const [messages, setMessages] = React.useState<ChatItem[]>();
  const [more, setMore] = React.useState(false);
  const [error, setError] = React.useState('');
  const [stopError, setStopError] = React.useState('');
  const [stopping, setStopping] = React.useState(false);
  const { sessionId } = snap;
  React.useEffect(() => {
    if (!agent.clipped) return;
    let gone = false;
    const load =
      handle?.history?.(id, true) ??
      readChunks(
        (chunk) =>
          pageRelay().call(
            computerId,
            'sessionHistory',
            { sessionId, payload: { chunk } },
            HistoryChunk,
          ),
        id,
        true,
      );
    load
      .then((page) => {
        if (gone) return;
        const item = page.items.find((i) => i.id === id);
        if (item?.kind !== 'subagent' || item.clipped)
          throw new Error('Full message unavailable.');
        setFull(item);
        setClipError(false);
      })
      .catch(() => {
        if (!gone) setClipError(true);
      });
    return () => {
      gone = true;
    };
  }, [agent.clipped, id, running, handle, sessionId, computerId]);
  React.useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live: ChatItem[] = [];
    let saved: ChatItem[] = [];
    const read = async () => {
      const [disk, proxy] = await Promise.allSettled([
        readChunks(
          (p) =>
            pageRelay().call(
              computerId,
              'agentHistory',
              { sessionId, payload: p },
              HistoryChunk,
            ),
          id,
          false,
          agentId,
        ),
        handle?.subagent(id),
      ]);
      if (gone) return;
      if (disk.status === 'fulfilled') {
        saved = disk.value.items;
        setMore(disk.value.more);
      }
      if (proxy.status === 'fulfilled' && proxy.value) live = proxy.value;
      setMessages(mergeSubagentItems(saved, live));
      setError(
        disk.status === 'rejected' && !live.length
          ? 'Could not load saved agent messages.'
          : proxy.status === 'rejected' && running
            ? 'Could not refresh live messages.'
            : '',
      );
      if (running) timer = setTimeout(() => void read(), 5000);
    };
    void read();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [id, running, handle, sessionId, computerId, agentId]);
  const items = viewItems(
    messages ?? [],
    agent.clipped && full?.status === agent.status ? full : agent,
  );
  return (
    <Modal
      data-id="phone-agent"
      title={agent.description || 'Subagent'}
      onClose={close}
      width={520}
    >
      <div
        style={{ height: '62dvh', display: 'flex', flexDirection: 'column' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
            {agent.status} ·{' '}
            {agent.activity ?? agent.subagentType ?? snap.harness}
          </span>
          {running && handle && (
            <Button
              data-id="phone-agent-stop"
              aria-label="Stop subagent"
              variant="ghost"
              disabled={stopping}
              onClick={() => {
                setStopping(true);
                setStopError('');
                handle
                  .stopSubagent(id)
                  .then((r) => {
                    if (!r.ok)
                      setStopError(
                        'This agent is no longer running on the computer.',
                      );
                  })
                  .catch(() => {
                    setStopError('Could not stop this agent.');
                  })
                  .finally(() => {
                    setStopping(false);
                  });
              }}
            >
              {stopping ? 'Stopping…' : 'Stop'}
            </Button>
          )}
        </div>
        {agent.clipped && clipError && (
          <span role="alert">
            The full agent prompt or report is unavailable.
          </span>
        )}
        {stopError && <span role="alert">{stopError}</span>}
        {error && <span role="alert">{error}</span>}
        {more && <span>Showing the most recent agent messages.</span>}
        {items.length ? (
          <div style={{ flex: 1, minHeight: 0 }}>
            <ImageHost.Provider value={{ computerId, sessionId }}>
              <ChatList
                snap={{
                  ...snap,
                  items,
                  queued: [],
                  streamingText: '',
                  pending: [],
                  state: running ? 'running' : 'idle',
                  nestedAgents: [],
                }}
                onOpenSubagent={(child) => {
                  const item = items.find((i) => i.id === child);
                  if (item?.kind === 'subagent') open(item);
                }}
                onAnswer={() => Promise.resolve({ ok: false })}
                onReview={() => undefined}
              />
            </ImageHost.Provider>
          </div>
        ) : (
          <div>{messages ? 'No messages available.' : 'Loading messages…'}</div>
        )}
      </div>
    </Modal>
  );
}
