import { ChevronDown, ChevronRight } from 'lucide-react';
import { statusLabel } from './subagentModel';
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
.h-agent-rows{margin:0 4px 4px 18px;padding-left:6px;border-left:1px solid var(--h-line);display:grid;gap:2px;min-width:0}
.h-agent-rows a{display:flex;align-items:center;gap:6px;padding:7px 8px;border-radius:8px;color:var(--h-text);text-decoration:none;font-size:12.5px;min-width:0}
.h-agent-rows a:hover{background:var(--h-raised)}
.h-agent-rows a[aria-current=page]{background:var(--h-accentSoft);font-weight:600}
.h-agent-rows a:focus-visible{outline:2px solid var(--h-accent)}
.h-panel-group{font-size:12px;font-weight:600;color:var(--h-muted);margin:10px 12px 4px}
.h-panel-body{container-type:size;flex:1;min-height:0;display:flex;flex-direction:column}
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
  const [expanded, toggle] = React.useState(!!currentAgent);
  React.useEffect(() => {
    if (currentAgent) toggle(true);
  }, [currentAgent]);
  const show = expanded && agents.length > 0;
  const selected = show && agents.some((a) => a.id === currentAgent);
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
          to="s/:sessionId"
          params={params}
          draggable={false}
          data-id={`panel-row-${row.sessionId}`}
          aria-label={
            mark === null ? row.title : `${row.title}, ${MARK_LABEL[mark]}`
          }
          aria-current={current && !selected ? 'page' : undefined}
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
        </div>
        {agents.length > 0 && (
          <Pressable
            as="button"
            data-id={'panel-expand-' + row.sessionId}
            aria-label={(show ? 'Hide' : 'Show') + ' agents for ' + row.title}
            aria-expanded={show}
            onPress={() => {
              toggle(!expanded);
            }}
            style={{
              display: 'grid',
              placeItems: 'center',
              width: 28,
              height: 32,
              flexShrink: 0,
              color: v('muted'),
              padding: 0,
              border: 0,
              background: 'transparent',
              cursor: 'pointer',
            }}
          >
            {show ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          </Pressable>
        )}
      </div>
      {show && (
        <div
          className="h-agent-rows"
          role="group"
          aria-label={'Agents for ' + row.title}
        >
          {agents.map((a) => (
            <Link
              key={a.id}
              to="s/:sessionId"
              params={{ ...params, agent: a.id }}
              data-id={'panel-agent-' + row.sessionId + '-' + a.id}
              aria-current={currentAgent === a.id ? 'page' : undefined}
              onClick={() => {
                onOpen(a.id);
              }}
            >
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {a.description}
              </span>
              <span
                style={{
                  fontSize: 11,
                  color: a.status === 'running' ? v('accent') : v('muted'),
                }}
              >
                {statusLabel(a.status)}
              </span>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

export function SessionPanel({
  currentAgent,
  snapshotAgents,
  repository,
  currentId,
  favorites,
  onToggleFavorite,
  onOpen,
  onNew,
  usageBadge,
  onCollapse,
}: {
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
}): React.ReactElement {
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
  const [expanded, toggle] = React.useState(true);
  const [query, setQueryState] = React.useState(lastQuery);
  const setQuery = (q: string): void => {
    lastQuery = q;
    setQueryState(q);
  };
  const [layout, setLayout] = React.useState(readPanelLayout);
  const previousFavorites = React.useRef(favorites);
  const [dragging, setDragging] = React.useState<string | null>(null);
  const [target, setTarget] = React.useState<string | null>(null);
  const all = React.useMemo(
    () => panelOrder(model.rows, favorites, '', layout),
    [model.rows, favorites, layout],
  );
  const rows = React.useMemo(
    () => (query ? panelOrder(model.rows, favorites, query, layout) : all),
    [model.rows, favorites, query, layout, all],
  );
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
      savePanelLayout([
        id,
        ...all.map((r) => r.sessionId).filter((x) => x !== id),
      ]),
    );
  }, [favorites, all]);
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
        setLayout(savePanelLayout(ids));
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
  const unseen = React.useMemo(
    () => newSessionIds(model.rows, live, seen),
    [model.rows, live, seen],
  );
  const listRef = React.useRef<HTMLDivElement>(null);
  const selection = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const marker = selection.current;
    const list = listRef.current;
    if (!list || !marker) return;
    const row = list.querySelector<HTMLElement>(
      '.h-prow:not([data-agent-parent]):has(>a[aria-current="page"])',
    );
    marker.hidden = !row;
    if (!row) return;
    const position = () => {
      marker.style.height = String(row.offsetHeight) + 'px';
      marker.style.transform = 'translateY(' + String(row.offsetTop) + 'px)';
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(list);
    observer.observe(row);
    return () => {
      observer.disconnect();
    };
  }, [currentId, currentAgent, rows, agentsBySession]);
  const newMod = React.useRef(false);

  // Up / Down move between rows; Enter (a native button) opens the focused one.
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const buttons = [
      ...(listRef.current?.querySelectorAll<HTMLElement>(
        '[data-id^="panel-row-"], .h-agent-rows a',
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
        width: PANEL_WIDTH,
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        borderRight: `1px solid ${v('line')}`,
        background: v('surface'),
        minHeight: 0,
        boxSizing: 'border-box',
        paddingTop: 'var(--safe-area-inset-top)',
        paddingBottom: 'var(--safe-area-inset-bottom)',
        paddingLeft: 'var(--safe-area-inset-left)',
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
          <SettingsButton id="panel-settings" initial={current} />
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
        </div>
        <div className="h-panel-body">
          <ScrollView data-id="panel-scroll" pageDataStore={scrollStore}>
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
                <div
                  className="h-selection"
                  ref={selection}
                  aria-hidden="true"
                />
                {error !== null && rawRows === null && (
                  <div style={{ padding: 12, color: v('del'), fontSize: 13 }}>
                    Could not load sessions.
                  </div>
                )}
                {rawRows === null && error === null && (
                  <div style={{ padding: 12, color: v('muted'), fontSize: 13 }}>
                    Loading...
                  </div>
                )}
                {rawRows !== null && rows.length === 0 && (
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
                {' '}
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
          <RepositoryList query={query} compact current={repository} />
        </div>
      </nav>
    </div>
  );
}
