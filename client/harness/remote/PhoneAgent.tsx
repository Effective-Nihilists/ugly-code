import React from 'react';
import { Modal } from 'ugly-app/client';
import type { ProxySnapshot, ChatItem } from '../../../shared/harness/types';
import type { ProxyHandle } from '../proxy/proxyClient';
import { ChatList } from '../ui/ChatList';
import { ImageHost } from '../ui/GeneratedImage';

export function PhoneAgent({
  id,
  computerId,
  snap,
  handle,
  close,
}: {
  id: string;
  computerId: string;
  snap: ProxySnapshot;
  handle: ProxyHandle;
  close: () => void;
}) {
  const card = [...snap.items, ...(snap.nestedAgents ?? [])].find(
    (i) => i.id === id,
  );
  const agent = card?.kind === 'subagent' ? card : undefined;
  const running = agent?.status === 'running';
  const [items, setItems] = React.useState<ChatItem[]>();
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => {
      handle
        .subagent(id)
        .then((rows) => {
          if (!gone) {
            setItems(rows);
            setError('');
          }
        })
        .catch(() => {
          if (!gone) setError('Could not load the agent conversation.');
        })
        .finally(() => {
          if (!gone && running) timer = setTimeout(read, 5000);
        });
    };
    read();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [id, running, handle]);
  return (
    <Modal
      data-id="phone-agent"
      title={agent?.description ?? 'Subagent'}
      onClose={close}
      width={520}
    >
      <div
        style={{ height: '62dvh', display: 'flex', flexDirection: 'column' }}
      >
        {agent && (
          <div>
            {agent.status} ·{' '}
            {agent.activity ?? agent.subagentType ?? snap.harness}
          </div>
        )}
        {error && <span role="alert">{error}</span>}
        {items?.length ? (
          <div style={{ flex: 1, minHeight: 0 }}>
            <ImageHost.Provider
              value={{ computerId, sessionId: snap.sessionId }}
            >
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
                onAnswer={() => Promise.resolve({ ok: false })}
                onReview={() => undefined}
              />
            </ImageHost.Provider>
          </div>
        ) : (
          <div>
            {items
              ? (agent?.report ?? 'No live messages available.')
              : error
                ? ''
                : 'Loading messages…'}
          </div>
        )}
      </div>
    </Modal>
  );
}
