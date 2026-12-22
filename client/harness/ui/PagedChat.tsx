import React from 'react';
import { Button, Input } from 'ugly-app/client';
import type { ProxyHandle } from '../proxy/proxyClient';
import type { ChatItem } from '../../../shared/harness/types';
import { ChatList } from './ChatList';
import { FullMessageContext } from './fullMessage';

type Props = React.ComponentProps<typeof ChatList> & {
  handle: ProxyHandle | null;
  savedReader?: ProxyHandle['history'];
};
export function PagedChat(props: Props) {
  return (
    <Conversation
      key={props.snap.sessionId + '-' + (props.snap.cursor?.run ?? '')}
      {...props}
    />
  );
}
function Conversation({ snap, handle, earlier, savedReader, ...rest }: Props) {
  const [page, setPage] = React.useState<{
    items: ChatItem[];
    more: boolean;
  }>();
  const nav = React.useRef<HTMLDivElement>(null);
  const anchor = React.useRef<
    | {
        el: HTMLElement;
        height: number;
        top: number;
      }
    | undefined
  >(undefined);
  React.useLayoutEffect(() => {
    const before = anchor.current;
    if (!before) return;
    before.el.scrollTop = before.top + (before.el.scrollHeight - before.height);
    anchor.current = undefined;
  }, [page]);
  const [busy, setBusy] = React.useState(false);
  const [search, setSearch] = React.useState<string>();
  const [error, setError] = React.useState('');
  const [full, setFull] = React.useState(
    new Map<string, { old: ChatItem; item: ChatItem }>(),
  );
  const items = React.useMemo(() => {
    const live = new Set(snap.items.map((i) => i.id));
    const older = page?.items.filter((i) => !live.has(i.id)) ?? [];
    return [
      ...older,
      ...snap.items.map((i) => {
        const loaded = full.get(i.id);
        return loaded?.old === i ? loaded.item : i;
      }),
    ];
  }, [page, snap.items, full]);
  const matches = React.useMemo(() => {
    const q = search?.trim().toLowerCase();
    return q
      ? items.filter((it) =>
          it.kind === 'user' || it.kind === 'assistant'
            ? it.text.toLowerCase().includes(q)
            : it.kind === 'tool' &&
              [it.name, it.resultText, ...it.paths].some((x) =>
                x?.toLowerCase().includes(q),
              ),
        )
      : items;
  }, [items, search]);
  const load = React.useCallback(
    async (item: ChatItem) => {
      const reader = handle?.history?.bind(handle) ?? savedReader;
      if (!reader)
        throw new Error('Reopen the live session to load this message.');
      const next = (await reader(item.id, true)).items.at(0);
      if (next?.id !== item.id) throw new Error('Message unavailable.');
      setFull((prev) => new Map(prev).set(item.id, { old: item, item: next }));
    },
    [handle, savedReader],
  );
  async function older() {
    const first = items.at(0);
    if (!handle?.history || !first) return;
    setBusy(true);
    setError('');
    try {
      const next = await handle.history(first.id);
      const el = nav.current?.closest<HTMLElement>('[data-id="chat-list"]');
      if (el)
        anchor.current = { el, top: el.scrollTop, height: el.scrollHeight };
      setPage((p) => ({
        items: [...next.items, ...(p?.items ?? [])],
        more: next.more,
      }));
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'Could not load earlier messages.',
      );
    } finally {
      setBusy(false);
    }
  }
  React.useEffect(() => {
    if (!snap.items.length) {
      setPage(undefined);
      setFull(new Map());
    }
  }, [snap.items.length]);
  return (
    <FullMessageContext.Provider
      value={handle?.history || savedReader ? load : null}
    >
      <ChatList
        {...rest}
        snap={{ ...snap, items: matches }}
        earlier={
          <>
            {earlier}
            <div
              ref={nav}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              {(page?.more ?? snap.earlier) && handle?.history && (
                <Button
                  variant="ghost"
                  data-id="live-earlier"
                  disabled={busy}
                  onClick={() => {
                    void older();
                  }}
                >
                  {busy ? 'Loading history…' : 'Load earlier messages'}
                </Button>
              )}
              {items.length > 0 && (
                <Button
                  variant="ghost"
                  data-id="search-chat"
                  style={{
                    height: 22,
                    minHeight: 22,
                    padding: '0 8px',
                    fontSize: 13,
                  }}
                  onClick={() => {
                    setSearch(search === undefined ? '' : undefined);
                  }}
                >
                  {search === undefined ? 'Search chat' : 'Clear search'}
                </Button>
              )}
              {search !== undefined && (
                <>
                  <Input
                    data-id="search-transcript"
                    aria-label="Search loaded messages"
                    placeholder="Search loaded messages"
                    value={search}
                    onChange={setSearch}
                  />
                  <span>{matches.length} matches</span>
                </>
              )}
            </div>
            {error && <span>{error}</span>}
          </>
        }
      />
    </FullMessageContext.Provider>
  );
}
