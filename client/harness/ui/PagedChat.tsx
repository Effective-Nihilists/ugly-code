import React from 'react';
import { Button, Input } from 'ugly-app/client';
import type { ProxyHandle } from '../proxy/proxyClient';
import { transcriptSearch } from './transcriptSearch';
import type { ChatItem, SubagentItem } from '../../../shared/harness/types';
import { ChatList } from './ChatList';
import { FullMessageContext } from './fullMessage';

type Props = React.ComponentProps<typeof ChatList> & {
  handle: ProxyHandle | null;
  onOpenAgentItem?: (item: SubagentItem) => void;
  savedPages?:
    { busy: boolean; error: string | undefined; more: () => void } | undefined;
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
function Conversation({
  snap,
  handle,
  earlier,
  savedReader,
  savedPages,
  onOpenAgentItem,
  ...rest
}: Props) {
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
    return [...older, ...snap.items].map((i) => {
      const loaded = full.get(i.id);
      return loaded?.old === i ? loaded.item : i;
    });
  }, [page, snap.items, full]);
  const [selected, select] = React.useState<string>();
  const query = search?.trim() ?? '';
  const findMatches = React.useMemo(() => transcriptSearch(query), [query]);
  const hits = React.useMemo(() => findMatches(items), [items, findMatches]);
  const pos = Math.max(
    0,
    hits.findIndex((h) => h.item.id === selected),
  );
  const hit = hits.at(pos);
  const visible = React.useMemo(
    () => (query ? (hit ? [hit.item] : []) : undefined),
    [hit, query],
  );
  const clipped = items.find((i) => 'clipped' in i && i.clipped);
  const earlierPages = page?.more ?? snap.earlier;
  const incomplete =
    earlierPages === true || clipped !== undefined || savedPages !== undefined;
  const load = React.useCallback(
    async (item: ChatItem) => {
      const reader = handle?.history?.bind(handle) ?? savedReader;
      if (!reader)
        throw new Error('Reopen the live session to load this message.');
      const next = (await reader(item.id, true)).items.at(0);
      if (next?.id !== item.id || ('clipped' in next && next.clipped))
        throw new Error('Message unavailable.');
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
      if (
        next.more &&
        (!next.items.length || items.some((i) => i.id === next.items[0].id))
      )
        throw new Error('History changed. Reopen this session.');
      const el = nav.current?.closest<HTMLElement>('[data-id="chat-list"]');
      if (!query && el)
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
  // One request at a time. Clearing the query stops paging after the
  // in-flight read. Preserve fetched pages for later searches and normal chat.
  React.useEffect(() => {
    if (!query || busy || error || savedPages?.busy || savedPages?.error)
      return;
    if (clipped) {
      setBusy(true);
      void load(clipped)
        .catch((e: unknown) => {
          setError(
            e instanceof Error ? e.message : 'Could not read this message.',
          );
        })
        .finally(() => {
          setBusy(false);
        });
    } else if (savedPages) savedPages.more();
    else if (earlierPages && handle?.history && items.length) void older();
  });
  const open = search !== undefined;
  const field = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (open) field.current?.querySelector('input')?.focus();
  }, [open]);
  const move = (step: number) => {
    if (hits.length)
      select(hits[(pos + hits.length + step) % hits.length].item.id);
  };
  const close = () => {
    setSearch(undefined);
    select(undefined);
    setError('');
  };
  return (
    <FullMessageContext.Provider
      value={handle?.history || savedReader ? load : null}
    >
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
        {open && (
          <div
            style={{
              paddingTop: 'var(--h-pad-top, 0px)',
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              flexWrap: 'wrap',
              fontSize: 13,
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') close();
              if (
                e.key === 'Enter' &&
                e.target instanceof HTMLInputElement &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                move(e.shiftKey ? -1 : 1);
              }
            }}
          >
            <div ref={field} style={{ flex: '1 1 160px', minWidth: 0 }}>
              <Input
                data-id="search-transcript"
                aria-label="Search chat history"
                placeholder="Search chat history"
                value={search}
                onChange={(q) => {
                  setSearch(q);
                  select(undefined);
                }}
              />
            </div>
            {query && (
              <span role="status">
                {hit
                  ? String(pos + 1) + ' of ' + String(hits.length)
                  : incomplete
                    ? '0 matches'
                    : 'No matches'}
                {incomplete &&
                  (error || savedPages?.error
                    ? ' · Incomplete'
                    : ' · Searching…')}
              </span>
            )}
            <Button
              data-id="search-prev"
              variant="ghost"
              aria-label="Previous match"
              disabled={hits.length < 2}
              onClick={() => {
                move(-1);
              }}
            >
              ↑
            </Button>
            <Button
              data-id="search-next"
              variant="ghost"
              aria-label="Next match"
              disabled={hits.length < 2}
              onClick={() => {
                move(1);
              }}
            >
              ↓
            </Button>
            <Button
              data-id="search-clear"
              variant="ghost"
              aria-label="Close search"
              onClick={close}
            >
              Close
            </Button>
            {hit && (
              <div
                data-id="search-excerpt"
                style={{
                  width: '100%',
                  overflowWrap: 'anywhere',
                  lineHeight: 1.35,
                }}
              >
                Turn {hit.item.turn} · {hit.excerpt}
              </div>
            )}
            {error && (
              <Button
                data-id="search-retry"
                variant="ghost"
                onClick={() => {
                  setError('');
                }}
              >
                Retry
              </Button>
            )}
          </div>
        )}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            ...(open ? { '--h-pad-top': '0px' } : {}),
          }}
        >
          <ChatList
            {...rest}
            {...(onOpenAgentItem
              ? {
                  onOpenSubagent: (id: string) => {
                    const card =
                      items.find((i) => i.kind === 'subagent' && i.id === id) ??
                      snap.nestedAgents?.find((i) => i.id === id);
                    if (card?.kind === 'subagent') onOpenAgentItem(card);
                    else rest.onOpenSubagent?.(id);
                  },
                }
              : {})}
            snap={{ ...snap, items }}
            visibleItems={visible}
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
                  {earlierPages && handle?.history && !query && (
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
                  {!open && items.length > 0 && (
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
                        setSearch('');
                      }}
                    >
                      Search chat
                    </Button>
                  )}
                </div>
                {error && <span>{error}</span>}
              </>
            }
          />
        </div>
      </div>
    </FullMessageContext.Provider>
  );
}
