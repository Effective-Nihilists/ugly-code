import { AgentMenu } from './AgentMenu';
import { Link } from '../../router';
import { RepositoryList } from './GitWorkspace';
// The session page's left panel (desktop widths only): every session, favorites
// first then newest, each with one mark (Needs you, Working, New). Clicking a
// row switches to that session in place, keeping the current tab.
import { agentSummary } from '../ui/homeModel';
import { SettingsButton } from './AppSettings';
import { TaskTime } from './TaskTime';
import { FavoriteStar } from './FavoriteStar';
import React from 'react';
import { Input, Pressable, ScrollView } from 'ugly-app/client';
import type { AgentRow, SessionRow } from '../../../shared/harness/types';
import {
  harnessLabel,
  harnessQuery,
} from '../../../shared/harness/harnessRoute';
import { MARK_LABEL, SessionMarkIcon } from './SessionMarkIcon';
import { forkOfText, rowRepo } from './homeModel';
import { newSessionIds, panelOrder, rowMark } from './sessionMarks';
import { v } from './theme';
import { useSeen } from './useSeen';
import { useSessionList } from './useSessionList';
import { readPanelLayout, savePanelLayout } from './panelLayout';

export const PANEL_WIDTH = 260;

// Keep search and scroll when returning to a session from Home.
let lastQuery = '';
let lastScroll: string | undefined;
const scrollStore = {
  get: (): string | undefined => lastScroll,
  set: (x: string): void => {
    lastScroll = x;
  },
};

const PANEL_CSS = `
[data-id="panel-manage"]{text-decoration:none}
[data-id="panel-manage"]:hover{color:var(--h-accent)!important;text-decoration:underline}
.h-pnew>button{all:unset;box-sizing:border-box;width:32px;height:32px;display:grid;place-items:center;border-radius:8px;cursor:pointer;color:var(--h-accent)}
.h-pnew>button:hover{background:var(--h-raised)}
.h-pnew>button:focus-visible{outline:2px solid var(--h-accent);outline-offset:-2px}
.h-psearch input{width:100%;height:32px;box-sizing:border-box;padding:0 12px;border-radius:6px;border:1px solid var(--h-line);background:var(--h-bg);color:var(--h-text);font:inherit;font-size:13px;outline:none;transition:border-color .15s,box-shadow .15s}
.h-psearch input::placeholder{color:var(--h-muted)}
.h-psearch input:focus{border-color:var(--h-accent);box-shadow:0 0 0 3px var(--h-accentSoft)}
.h-prow{position:relative;display:flex;align-items:center;border-radius:10px;padding:0 4px}
.h-prow>a{all:unset;box-sizing:border-box;flex:1;min-width:0;display:flex;align-items:center;gap:10px;padding:8px 4px 8px 8px;border-radius:10px;cursor:pointer}
.h-panel-mark{display:flex;align-items:center;justify-content:center;pointer-events:none}
@media (hover:hover){
  .h-prow .h-panel-mark{position:absolute;transition:opacity .15s}
  .h-panel-star svg:not(.activity-spinner){opacity:0;transition:opacity .15s}
  .h-prow:hover .h-panel-mark,.h-panel-star:focus-within .h-panel-mark{opacity:0}
  .h-prow:hover .h-panel-star svg:not(.activity-spinner),.h-panel-star:focus-within svg{opacity:1}
}
@media (hover:none){.h-panel-star{margin-left:14px}.h-panel-mark{position:absolute;right:100%}}

.h-panel-group{font-size:12px;font-weight:600;color:var(--h-muted);margin:10px 12px 4px}
.h-panel-body{position:relative;overflow:hidden;container-type:size;flex:1;min-height:0;display:flex;flex-direction:column}
.h-panel-content{display:flex;flex-direction:column;min-height:100cqh}
.h-panel-body .h-prow :focus{scroll-margin-bottom:100px}
.h-panel-controls{position:sticky;bottom:0;margin-top:auto;padding:8px 12px 12px;display:grid;gap:7px;pointer-events:none;background:linear-gradient(transparent,var(--h-bg) 95%)}
.h-panel-controls > *{pointer-events:auto;min-width:0}
.h-panel-controls .h-psearch input{background:color-mix(in srgb,var(--h-surface) 82%,transparent);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px)}
[data-id="panel-usage"]:empty{display:none}
.h-prow:hover{background:var(--h-raised)}
.h-prow:has(>a[aria-current="page"]){background:transparent}
.h-prow[data-agent-parent]:has(>a[aria-current="page"]){background:var(--h-accentSoft)}
.h-selection{transition:none;position:absolute;inset:0 8px auto;border-radius:10px;background:var(--h-accentSoft);pointer-events:none}
@media(prefers-reduced-motion:no-preference){.h-selection{transition:transform 210ms cubic-bezier(.23,1,.32,1)}}
.h-prow>a:focus-visible{outline:2px solid var(--h-accent);outline-offset:-2px}
`;

export function PanelToggleIcon(): React.ReactElement {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M9 4v16" />
    </svg>
  );
}

function PanelRow({
  computerId,
  canStar = true,
  agents,
  currentAgent,
  drag,
  row,
  current,
  unseen,
  favorite,
  onToggleFavorite,
  onOpen,
}: {
  computerId?: string;
  canStar?: boolean;
  agents: AgentRow[];
  currentAgent: string | undefined;
  drag: React.HTMLAttributes<HTMLDivElement>;
  row: SessionRow;
  current: boolean;
  unseen: boolean;
  favorite: boolean;
  onToggleFavorite: () => void;
  onOpen: (agent?: string) => void;
}): React.ReactElement {
  const mark = rowMark(row.status, unseen);
  const params = {
    sessionId: row.sessionId,
    cwd: row.cwd,
    ...harnessQuery(row.harness),
  };
  return (
    <>
      <div
        className="h-prow h-row"
        {...drag}
        data-agent-parent={!!currentAgent || undefined}
      >
        {/* Studio handles trusted split gestures on real links in capture phase. */}
        <Link
          {...(computerId
            ? {
                to: ':computerId/:sessionId' as const,
                params: { computerId, sessionId: row.sessionId },
              }
            : { to: 's/:sessionId' as const, params })}
          draggable={false}
          data-id={
            (computerId ? 'phone-switch-' : 'panel-row-') + row.sessionId
          }
          aria-label={
            mark === null ? row.title : `${row.title}, ${MARK_LABEL[mark]}`
          }
          aria-current={current ? 'page' : undefined}
          onClick={() => {
            onOpen();
          }}
        >
          <span style={{ flex: 1, minWidth: 0 }}>
            <span
              style={{
                display: 'block',
                fontSize: 13.5,
                fontWeight: current ? 600 : 500,
                color: v('text'),
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {row.title}
            </span>
            <span
              style={{
                display: 'block',
                fontSize: 12,
                color: v('muted'),
                marginTop: 2,
                lineHeight: '16px',
                paddingLeft: agents.length ? 21 : 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {harnessLabel(row.harness)}
              {agentSummary(row)}
              <TaskTime row={row} /> · {rowRepo(row)}
              {row.fork !== undefined ? ` · ${forkOfText(row.fork)}` : ''}
            </span>
          </span>
        </Link>
        <div className="h-panel-star">
          {canStar ? (
            <FavoriteStar
              idPrefix="panel-star"
              sessionId={row.sessionId}
              on={favorite}
              onToggle={onToggleFavorite}
              size={30}
              status={
                <span className="h-panel-mark" aria-hidden="true">
                  <SessionMarkIcon mark={mark} sessionId={row.sessionId} />
                </span>
              }
            />
          ) : (
            <SessionMarkIcon mark={mark} sessionId={row.sessionId} />
          )}
        </div>
        <AgentMenu
          computerId={computerId}
          agents={agents}
          session={row}
          currentAgent={currentAgent}
          onOpen={onOpen}
        />
      </div>
    </>
  );
}

interface PanelProps {
  panelRows: React.RefObject<readonly SessionRow[] | null>;
  pendingRow?: SessionRow | undefined;
  selectRepository?: ((path: string) => void) | undefined;
  repository?: string | undefined;
  currentId: string;
  currentAgent?: string | undefined;
  snapshotAgents?: AgentRow[] | undefined;
  favorites: ReadonlySet<string>;
  onToggleFavorite: (id: string) => void;
  onOpen: (row: SessionRow, agent?: string) => void;
  /** New session; `newTab`: Cmd or Ctrl was held. */
  onNew: (newTab: boolean) => void;
  usageBadge: React.ReactNode;
  onCollapse: () => void;
}
export function SessionPanel(props: PanelProps) {
  const { currentId, snapshotAgents } = props;

  const { rawRows, live, model, error } = useSessionList();
  const current = model.rows.find(
    (row) => row.sessionId === currentId && row.status !== 'not_running',
  );
  const agentsBySession = React.useMemo(() => {
    const bySession = new Map(
      live.map((s) => [s.sessionId, s.agentRows ?? []]),
    );
    if (snapshotAgents?.length) {
      const merged = new Map(
        (bySession.get(currentId) ?? []).map((a) => [a.id, a]),
      );
      for (const a of snapshotAgents) merged.set(a.id, a);
      bySession.set(currentId, [...merged.values()]);
    }
    return bySession;
  }, [live, currentId, snapshotAgents]);
  const seen = useSeen();
  const unseen = React.useMemo(
    () => newSessionIds(model.rows, live, seen),
    [model.rows, live, seen],
  );

  return (
    <SessionPanelView
      {...props}
      agentsBySession={agentsBySession}
      unseen={unseen}
      sessions={model.rows}
      loading={rawRows === null}
      failed={error !== null}
      settings={<SettingsButton id="panel-settings" initial={current} />}
    />
  );
}
export function SessionPanelView({
  sessions,
  loading,
  failed,
  agentsBySession,
  unseen,
  computerId,
  settings,
  starredAllowed,
  mobileUsage,

  panelRows,
  pendingRow,
  currentAgent,

  repository,
  selectRepository,
  currentId,
  favorites,
  onToggleFavorite,
  onOpen,
  onNew,
  usageBadge,
  onCollapse,
}: PanelProps & {
  mobileUsage?: React.ReactNode;
  sessions: SessionRow[];
  loading: boolean;
  failed: boolean;
  agentsBySession: Map<string, AgentRow[]>;
  unseen: Set<string>;
  computerId?: string;
  settings: React.ReactNode;
  starredAllowed?: Set<string>;
}) {
  const [expanded, toggle] = React.useState(true);
  const [query, setQueryState] = React.useState(computerId ? '' : lastQuery);
  const setQuery = (q: string): void => {
    if (!computerId) lastQuery = q;
    setQueryState(q);
  };
  const [layout, setLayout] = React.useState(() => readPanelLayout(computerId));
  const previousFavorites = React.useRef(favorites);
  const [dragging, setDragging] = React.useState<string | null>(null);
  const [target, setTarget] = React.useState<string | null>(null);
  const candidates = React.useMemo(
    () =>
      pendingRow && !sessions.some((r) => r.sessionId === pendingRow.sessionId)
        ? [pendingRow, ...sessions]
        : sessions,
    [pendingRow, sessions],
  );
  const all = React.useMemo(
    () => panelOrder(candidates, favorites, '', layout),
    [candidates, favorites, layout],
  );
  const rows = React.useMemo(
    () => (query ? panelOrder(candidates, favorites, query, layout) : all),
    [query, candidates, favorites, layout, all],
  );
  React.useLayoutEffect(() => {
    panelRows.current = rows;
    return () => {
      panelRows.current = null;
    };
  }, [panelRows, rows]);
  React.useLayoutEffect(() => {
    const before = previousFavorites.current;
    previousFavorites.current = favorites;
    // A whole set arriving from the index on first load must not undo a drag.
    if (before === favorites || !all.length) return;
    const changed = all.filter(
      (r) => before.has(r.sessionId) !== favorites.has(r.sessionId),
    );
    if (changed.length !== 1) return;
    const id = changed[0].sessionId;
    setLayout(
      savePanelLayout(
        [id, ...all.map((r) => r.sessionId).filter((x) => x !== id)],
        computerId,
      ),
    );
  }, [favorites, all, computerId]);
  const dragProps = (id: string): React.HTMLAttributes<HTMLDivElement> => {
    const valid =
      dragging !== null &&
      dragging !== id &&
      favorites.has(id) === favorites.has(dragging);
    const index = (sid: string) => all.findIndex((r) => r.sessionId === sid);
    const finish = () => {
      setDragging(null);
      setTarget(null);
    };
    return {
      draggable: true,
      onDragStart: (e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('application/x-ugly-session', id);
        setDragging(id);
      },
      onDragOver: (e) => {
        if (!valid) {
          setTarget(null);
          return;
        }
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setTarget(id);
      },
      onDrop: (e) => {
        if (!valid) return;
        e.preventDefault();
        const ids = all.map((r) => r.sessionId).filter((x) => x !== dragging);
        ids.splice(index(id), 0, dragging);
        setLayout(savePanelLayout(ids, computerId));
        finish();
      },
      onDragEnd: finish,
      style: {
        opacity: dragging === id ? 0.5 : 1,
        boxShadow:
          valid && target === id
            ? 'inset 0 ' +
              (index(dragging) < index(id) ? '-2px' : '2px') +
              ' ' +
              v('accent')
            : undefined,
      },
    };
  };
  const listRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    // Filtering a long list from the sticky search field can leave every
    // match above the visible portion of the scroll view.
    if (query) listRef.current?.scrollIntoView({ block: 'start' });
  }, [query]);
  const selection = React.useRef<HTMLDivElement>(null);
  // Both lists scroll independently. Measure the selected row in the shared
  // panel so the same highlight can travel between a chat and a repository.
  React.useLayoutEffect(() => {
    const marker = selection.current;
    const panel = marker?.parentElement;
    if (!marker || !panel) return;
    let observed: HTMLElement | null | undefined;
    const resize = new ResizeObserver(() => {
      position();
    });
    const position = (scroll = false) => {
      const row = panel.querySelector<HTMLElement>(
        '.h-prow:not([data-agent-parent]) > a[aria-current="page"], .git-library a[aria-current="page"]',
      )?.parentElement;
      if (observed !== row) {
        if (observed) resize.unobserve(observed);
        if (row) resize.observe(row);
        observed = row;
      }
      if (!row) {
        marker.hidden = true;
        return;
      }
      const rect = row.getBoundingClientRect();
      const bounds = panel.getBoundingClientRect();
      const library = panel.querySelector('.git-library');
      const split = library?.getBoundingClientRect().top ?? bounds.bottom;
      const git = library?.contains(row);
      marker.hidden =
        !rect.height ||
        rect.bottom <= (git ? split : bounds.top) ||
        rect.top >= (git ? bounds.bottom : split);
      if (marker.hidden) return;
      if (scroll) marker.style.transition = 'none';
      marker.style.left = String(rect.left - bounds.left) + 'px';
      marker.style.width = String(rect.width) + 'px';
      marker.style.height = String(rect.height) + 'px';
      marker.style.transform =
        'translateY(' + String(rect.top - bounds.top) + 'px)';
      if (scroll) {
        marker.getBoundingClientRect();
        marker.style.transition = '';
      }
    };
    const scroll = () => {
      position(true);
    };
    const changes = new MutationObserver(() => {
      position();
    });
    changes.observe(panel, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-current'],
    });
    resize.observe(panel);
    for (const part of panel.querySelectorAll(
      '.git-library,[data-id="panel-list"]',
    ))
      resize.observe(part);
    panel.addEventListener('scroll', scroll, true);
    position();
    return () => {
      resize.disconnect();
      changes.disconnect();
      panel.removeEventListener('scroll', scroll, true);
    };
  }, []);
  React.useLayoutEffect(() => {
    if (!pendingRow) return;
    listRef.current
      ?.querySelector<HTMLElement>('a[aria-current="page"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [pendingRow]);
  const newMod = React.useRef(false);

  // Up / Down move between rows; Enter (a native button) opens the focused one.
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const buttons = [
      ...(listRef.current?.querySelectorAll<HTMLElement>(
        '[data-id^="panel-row-"], [data-id^="phone-switch-"]',
      ) ?? []),
    ];
    if (buttons.length === 0) return;
    e.preventDefault();
    const at = buttons.findIndex((b) => b === document.activeElement);
    const cur =
      at >= 0
        ? at
        : buttons.findIndex((b) => b.getAttribute('aria-current') === 'page');
    const next =
      e.key === 'ArrowDown'
        ? Math.min(buttons.length - 1, cur + 1)
        : Math.max(0, cur < 0 ? 0 : cur - 1);
    buttons[next]?.focus();
  };

  return (
    <div
      style={{
        flex: computerId ? '1 1 auto' : undefined,
        width: computerId ? '100%' : PANEL_WIDTH,
        maxWidth: '100vw',
        flexShrink: computerId ? 1 : 0,
        display: 'flex',
        flexDirection: 'column',
        borderRight: computerId ? undefined : `1px solid ${v('line')}`,
        background: v('surface'),
        minHeight: 0,
        boxSizing: 'border-box',
        paddingTop: computerId ? 0 : 'var(--safe-area-inset-top)',
        paddingBottom: computerId ? 0 : 'var(--safe-area-inset-bottom)',
        paddingLeft: computerId ? 0 : 'var(--safe-area-inset-left)',
      }}
    >
      <nav
        aria-label="Sessions"
        data-id="session-panel"
        style={{
          display: 'flex',
          flexDirection: 'column',
          flex: 1,
          minHeight: 0,
        }}
      >
        <style>{PANEL_CSS}</style>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            height: 'var(--session-header-height)',
            flexShrink: 0,
            padding: '0 12px 0 16px',
          }}
        >
          <Pressable
            data-id="panel-toggle-sessions"
            aria-label="Toggle session list"
            aria-expanded={expanded}
            onPress={() => {
              toggle(!expanded);
            }}
            style={{ color: v('muted'), padding: '8px 0' }}
          >
            {expanded ? '⌄' : '›'}
          </Pressable>
          {computerId ? (
            <div style={{ flex: 1, minWidth: 0 }}>{mobileUsage}</div>
          ) : (
            <Link
              to=""
              params={{}}
              data-id="panel-manage"
              aria-label="Manage sessions"
              style={{
                flex: 1,
                fontWeight: 600,
                fontSize: 22,
                letterSpacing: '-.04em',
                textAlign: 'left',
                border: 0,
                background: 'transparent',
                fontFamily: 'var(--font-heading)',
                padding: '6px 0',
                color: v('text'),
              }}
            >
              Sessions
            </Link>
          )}
          <div
            className="h-pnew"
            onClickCapture={(e) => {
              newMod.current = e.metaKey || e.ctrlKey;
            }}
          >
            <Pressable
              as="button"
              data-id="panel-new"
              aria-label="New session"
              onPress={() => {
                const newTab = newMod.current;
                newMod.current = false;
                onNew(newTab);
              }}
              activeOpacity={0.7}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M12 5v14M5 12h14" />
              </svg>
            </Pressable>
          </div>
          {settings}
          {!computerId && (
            <Pressable
              data-id="panel-collapse"
              aria-label="Hide session list"
              onPress={onCollapse}
              style={{
                width: 30,
                height: 30,
                borderRadius: 15,
                color: v('muted'),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <PanelToggleIcon />
            </Pressable>
          )}
        </div>
        <div className="h-panel-body">
          <div className="h-selection" ref={selection} aria-hidden="true" />
          <ScrollView
            data-id="panel-scroll"
            {...(computerId ? {} : { pageDataStore: scrollStore })}
          >
            <div className="h-panel-content">
              {/* A list of buttons; the arrow keys move focus between them. */}
              <div
                ref={listRef}
                data-id="panel-list"
                onKeyDown={onKeyDown}
                style={{
                  position: 'relative',
                  display: expanded ? 'flex' : 'none',
                  flexDirection: 'column',
                  gap: 2,
                  padding: '0 8px 4px',
                }}
              >
                {failed && loading && (
                  <div style={{ padding: 12, color: v('del'), fontSize: 13 }}>
                    Could not load sessions.
                  </div>
                )}
                {loading && !failed && (
                  <div style={{ padding: 12, color: v('muted'), fontSize: 13 }}>
                    Loading...
                  </div>
                )}
                {!loading && rows.length === 0 && (
                  <div style={{ padding: 12, color: v('muted'), fontSize: 13 }}>
                    No sessions found.
                  </div>
                )}
                {rows.map((r, i) => (
                  <React.Fragment key={r.sessionId}>
                    {i === 0 && favorites.has(r.sessionId) && (
                      <h3 className="h-panel-group">Favorites</h3>
                    )}
                    {i > 0 &&
                      favorites.has(rows[i - 1].sessionId) &&
                      !favorites.has(r.sessionId) && (
                        <h3 className="h-panel-group">Other sessions</h3>
                      )}
                    <PanelRow
                      computerId={computerId}
                      canStar={
                        !starredAllowed || starredAllowed.has(r.sessionId)
                      }
                      drag={dragProps(r.sessionId)}
                      row={r}
                      agents={agentsBySession.get(r.sessionId) ?? []}
                      currentAgent={
                        r.sessionId === currentId ? currentAgent : undefined
                      }
                      favorite={favorites.has(r.sessionId)}
                      onToggleFavorite={() => {
                        onToggleFavorite(r.sessionId);
                      }}
                      current={r.sessionId === currentId}
                      unseen={unseen.has(r.sessionId)}
                      onOpen={(agent) => {
                        onOpen(r, agent);
                      }}
                    />
                  </React.Fragment>
                ))}
              </div>
              <div className="h-panel-controls">
                <Input
                  data-id="panel-search"
                  className="h-psearch"
                  placeholder="Search"
                  aria-label="Search sessions and repositories"
                  value={query}
                  onChange={setQuery}
                />
                <div data-id="panel-usage">{usageBadge}</div>
              </div>
            </div>
          </ScrollView>
          <RepositoryList
            computerId={computerId}
            query={query}
            compact
            current={repository}
            selectRepository={selectRepository}
          />
        </div>
      </nav>
    </div>
  );
}
