// The session page's left panel (desktop widths only): every session, favorites
// first then most recent, each with one mark (Needs you, Working, New). Clicking a
// row switches to that session in place, keeping the current tab.
import { FavoriteStar, FAVORITE_ROW_CSS } from './FavoriteStar';
import React from 'react';
import { Input, Pressable, ScrollView } from 'ugly-app/client';
import type { SessionRow } from '../../../shared/harness/types';
import { MARK_LABEL, SessionMarkIcon } from './SessionMarkIcon';
import { forkOfText, rowRepo } from './homeModel';
import { newSessionIds, panelOrder, rowMark } from './sessionMarks';
import { v } from './theme';
import { useSeen } from './useSeen';
import { useSessionList } from './useSessionList';
import { useHeldOrder, useHold } from './heldOrder';

export const PANEL_WIDTH = 260;

// Each session switch mounts a new page (and panel); the search text and the
// scroll position carry over from the last one.
let lastQuery = '';
let lastScroll: string | undefined;
const scrollStore = {
  get: (): string | undefined => lastScroll,
  set: (x: string): void => {
    lastScroll = x;
  },
};

const PANEL_CSS = `
.h-pnew>button{all:unset;box-sizing:border-box;width:100%;height:34px;display:flex;align-items:center;gap:8px;padding:0 12px;border-radius:10px;cursor:pointer;font-size:13.5px;font-weight:500;color:var(--h-accent)}
.h-pnew>button:hover{background:var(--h-raised)}
.h-pnew>button:focus-visible{outline:2px solid var(--h-accent);outline-offset:-2px}
.h-psearch input{width:100%;height:32px;box-sizing:border-box;padding:0 12px;border-radius:16px;border:1px solid var(--h-line);background:var(--h-bg);color:var(--h-text);font:inherit;font-size:13px;outline:none;transition:border-color .15s,box-shadow .15s}
.h-psearch input::placeholder{color:var(--h-muted)}
.h-psearch input:focus{border-color:var(--h-accent);box-shadow:0 0 0 3px var(--h-accentSoft)}
${FAVORITE_ROW_CSS}
.h-prow{display:flex;align-items:center;border-radius:10px;padding-right:5px}
.h-prow>button{all:unset;box-sizing:border-box;flex:1;min-width:0;display:flex;align-items:center;gap:10px;padding:8px 5px 8px 12px;border-radius:10px;cursor:pointer}
.h-prow:hover{background:var(--h-raised)}
.h-prow:has(>button[aria-current="page"]){background:var(--h-accentSoft)}
.h-prow>button:focus-visible{outline:2px solid var(--h-accent);outline-offset:-2px}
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
  row,
  current,
  unseen,
  favorite,
  onToggleFavorite,
  onOpen,
}: {
  row: SessionRow;
  current: boolean;
  unseen: boolean;
  favorite: boolean;
  onToggleFavorite: () => void;
  /** `newTab`: Cmd or Ctrl was held. */
  onOpen: (newTab: boolean) => void;
}): React.ReactElement {
  const mark = rowMark(row.status, unseen);
  const mod = React.useRef(false);
  return (
    <div
      className="h-prow h-row"
      onClickCapture={(e) => {
        mod.current = e.metaKey || e.ctrlKey;
      }}
    >
      <Pressable
        as="button"
        data-id={`panel-row-${row.sessionId}`}
        aria-label={
          mark === null ? row.title : `${row.title}, ${MARK_LABEL[mark]}`
        }
        aria-current={current ? 'page' : undefined}
        onPress={() => {
          const newTab = mod.current;
          mod.current = false;
          onOpen(newTab);
        }}
        activeOpacity={0.7}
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
            {rowRepo(row)}
            {row.fork !== undefined ? ` · ${forkOfText(row.fork)}` : ''}
          </span>
        </span>
        <span
          style={{
            width: 10,
            display: 'flex',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <SessionMarkIcon mark={mark} sessionId={row.sessionId} />
        </span>
      </Pressable>
      <div className="h-fav" data-on={favorite ? '1' : '0'}>
        <FavoriteStar
          idPrefix="panel-star"
          sessionId={row.sessionId}
          on={favorite}
          onToggle={onToggleFavorite}
          size={30}
        />
      </div>
    </div>
  );
}

export function SessionPanel({
  currentId,
  favorites,
  onToggleFavorite,
  onOpen,
  onNew,
  onCollapse,
}: {
  currentId: string;
  favorites: ReadonlySet<string>;
  onToggleFavorite: (id: string) => void;
  onOpen: (row: SessionRow, newTab: boolean) => void;
  /** New session; `newTab`: Cmd or Ctrl was held. */
  onNew: (newTab: boolean) => void;
  onCollapse: () => void;
}): React.ReactElement {
  const { rawRows, live, model, error } = useSessionList();
  const seen = useSeen();
  const [query, setQueryState] = React.useState(lastQuery);
  const setQuery = (q: string): void => {
    lastQuery = q;
    setQueryState(q);
  };
  const sorted = React.useMemo(
    () => panelOrder(model.rows, favorites, query),
    [model.rows, favorites, query],
  );
  // Rows hold still under the pointer; the list re-sorts when it leaves. Each
  // group holds on its own, so a favorite is never held below the others.
  const { held, holdProps } = useHold();
  const favRows = useHeldOrder(
    sorted.filter((r) => favorites.has(r.sessionId)),
    held,
    `fav${query}`,
  );
  const restRows = useHeldOrder(
    sorted.filter((r) => !favorites.has(r.sessionId)),
    held,
    `rest${query}`,
  );
  const rows = [...favRows, ...restRows];
  const unseen = React.useMemo(
    () => newSessionIds(model.rows, live, seen),
    [model.rows, live, seen],
  );
  const listRef = React.useRef<HTMLDivElement>(null);
  const newMod = React.useRef(false);

  // Up / Down move between rows; Enter (a native button) opens the focused one.
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const buttons = [
      ...(listRef.current?.querySelectorAll<HTMLElement>(
        '[data-id^="panel-row-"]',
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
    <nav
      aria-label="Sessions"
      data-id="session-panel"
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
      <style>{PANEL_CSS}</style>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '16px 12px 10px 16px',
        }}
      >
        <span style={{ flex: 1, fontWeight: 600, fontSize: 14 }}>Sessions</span>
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
      <div
        className="h-pnew"
        style={{ padding: '0 8px 8px' }}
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
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
          New session
        </Pressable>
      </div>
      <div style={{ padding: '0 12px 8px' }}>
        <Input
          data-id="panel-search"
          className="h-psearch"
          placeholder="Search"
          aria-label="Search sessions"
          value={query}
          onChange={setQuery}
        />
      </div>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <ScrollView data-id="panel-scroll" pageDataStore={scrollStore}>
          {/* A list of buttons; the arrow keys move focus between them. */}
          <div
            ref={listRef}
            data-id="panel-list"
            onKeyDown={onKeyDown}
            {...holdProps}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              padding: '0 8px 12px',
            }}
          >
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
            {rows.map((r) => (
              <PanelRow
                key={r.sessionId}
                row={r}
                favorite={favorites.has(r.sessionId)}
                onToggleFavorite={() => {
                  onToggleFavorite(r.sessionId);
                }}
                current={r.sessionId === currentId}
                unseen={unseen.has(r.sessionId)}
                onOpen={(newTab) => {
                  onOpen(r, newTab);
                }}
              />
            ))}
          </div>
        </ScrollView>
      </div>
    </nav>
  );
}
