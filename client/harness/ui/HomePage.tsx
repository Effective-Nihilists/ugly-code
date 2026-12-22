import { RepositoryList } from './GitWorkspace';
import { ActivitySpinner } from '../../ActivitySpinner';
import { CodexArchive } from './CodexArchive';
// The Home screen: "Waiting on you" inbox, search + filters, and a table of
// every local Claude and Codex session with status, last active and disk size.
import { SettingsButton } from './AppSettings';
import { readPreference } from './preferences';
import { TaskTime } from './TaskTime';
import React from 'react';
import { Button, Input, Modal, Pressable, ScrollView } from 'ugly-app/client';
import type { SessionRow } from '../../../shared/harness/types';
import { harnessQuery } from '../../../shared/harness/harnessRoute';
import { useRouter } from '../../router';
import { PhoneAccessRow } from '../remote/PhoneAccessRow';
import {
  codexArchiveViaTask,
  deleteSessionViaTask,
  listForks,
  renameSessionViaTask,
} from '../index/indexClient';
import { sessionIdFromNew } from '../proxy/proxyClient';
import {
  forkDoneRows,
  forkOfText,
  rowRepo,
  formatActive,
  formatBytes,
  GB,
  harnessKinds,
  homeGroups,
  inboxEntries,
  rowSubtitle,
  type HarnessFilter,
  type HomeFilter,
} from './homeModel';
import { cwdFor } from './compareModel';
import { budgetLines } from './usageModel';
import { FAVORITE_ROW_CSS, FavoriteStar } from './FavoriteStar';
import { GlassTabs } from './GlassTabs';
import { NewSessionPopup } from './NewSessionPopup';
import { NewDot } from './SessionMarkIcon';
import { lastFinishedAt, newSessionIds } from './sessionMarks';
import { markSessionsSeen, useSeen } from './useSeen';
import { useSessionList } from './useSessionList';
import { useHeldOrder, useHold } from './heldOrder';
import { openRename } from './RenamePopup';
import { useFavorites } from './useFavorites';
import { useMediaTools } from './useMediaTools';
import { openSessionInNewTab } from './sessionUrl';
import { ProofBrand, ProofRibbon, ThemeToggle } from './Proof';
import { DISPLAY, SANS, themeVars, useHarnessMode, v } from './theme';

// Fixed widths for the trailing star and "..." cells, shared by the header row so
// every column header sits exactly over its cells.
const FAV_W = 32;
const MENU_W = 40;
// A row's cells start 16 px in (the open button's own padding); the header matches.
const ROW_PAD = '4px 8px 4px 0';
const HEADER_PAD = '0 8px 10px 16px';

// The framework Input carries Tailwind classes this app does not build, so the
// field is styled here: a rounded search field as tall as the New session button.
const SEARCH_CSS = `
.h-search input{width:100%;height:44px;box-sizing:border-box;padding:0 18px 0 42px;border-radius:7px;border:1px solid var(--h-line);background:var(--h-surface);color:var(--h-text);font:inherit;font-size:14.5px;outline:none;transition:border-color .15s,box-shadow .15s}
.h-search input::placeholder{color:var(--h-muted)}
.h-search input:focus{border-color:var(--h-accent);box-shadow:0 0 0 3px var(--h-accentSoft)}
`;

// Session, Status, Active and Disk plus the star and menu need ~400 px of fixed
// width; in a narrow window the Session column shrank to nothing and its header
// printed over Status. Below this width Active and Disk step aside.
const NARROW_CSS = `
@media (max-width: 480px){[data-id=harness-home] h1 svg{width:15vw}}
@media (max-width: 365px){[data-id=harness-home] h1 svg{display:none}}
.h-row:hover{background:var(--h-raised)}
@media (max-width: 640px){.h-wide{display:none!important}}
`;

function GroupLabel({
  id,
  text,
}: {
  id: string;
  text: string;
}): React.ReactElement {
  return (
    <div
      role="row"
      data-id={id}
      style={{
        padding: '14px 16px 8px',
        borderTop: `1px solid ${v('line')}`,
        color: v('muted'),
        fontSize: 12,
        fontWeight: 600,
        letterSpacing: '0.04em',
        textTransform: 'uppercase',
      }}
    >
      <span role="cell">{text}</span>
    </div>
  );
}

const STATUS_LABEL: Record<SessionRow['status'], string> = {
  needs_you: 'Needs you',
  working: 'Working',
  idle: 'Idle',
  not_running: 'Not running',
};

function statusColor(s: SessionRow['status']): string {
  if (s === 'needs_you') return v('warn');
  if (s === 'working') return v('ok');
  return v('muted');
}

function commonParent(paths: string[]): string | null {
  if (paths.length === 0) return null;
  const split = paths.map((p) => p.split('/'));
  const first = split[0];
  let n = first.length - 1;
  for (const s of split) {
    let i = 0;
    while (i < n && i < s.length - 1 && s[i] === first[i]) i++;
    n = i;
  }
  const out = first.slice(0, n).join('/');
  return out.length > 1 ? out : null;
}

function Dot({ s }: { s: SessionRow['status'] }): React.ReactElement {
  if (s === 'working') return <ActivitySpinner size={12} />;
  return (
    <span
      aria-hidden="true"
      style={{
        width: 7,
        height: 7,
        borderRadius: 4,
        boxSizing: 'border-box',
        // Filled: needs you. Ring: our proxy runs it, resting. None: not running.
        background: s === 'idle' ? 'transparent' : statusColor(s),
        border: s === 'idle' ? `1.5px solid ${v('ok')}` : 'none',
        display: s === 'not_running' ? 'none' : 'inline-block',
      }}
    />
  );
}

function ConfirmDelete({
  row,
  onCancel,
  onConfirm,
}: {
  row: SessionRow;
  onCancel: () => void;
  onConfirm: () => Promise<string | null>;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  return (
    <Modal
      title="Delete session?"
      onClose={onCancel}
      width={420}
      data-id="delete-session-modal"
    >
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div style={{ lineHeight: 1.45 }}>
          <b>{row.title}</b> will be deleted from this computer, freeing{' '}
          <b data-id="delete-session-size">{formatBytes(row.diskBytes)}</b>.
          This cannot be undone.
          {row.fork?.status === 'active' && (
            <span data-id="delete-session-fork">
              {' '}
              Its folder and any files you have not kept are deleted too.
            </span>
          )}
        </div>
        {error !== null && (
          <div data-id="delete-session-error" style={{ color: v('del') }}>
            {error}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button
            data-id="delete-session-cancel"
            variant="ghost"
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            data-id="delete-session-confirm"
            variant="error"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void onConfirm().then((err) => {
                setBusy(false);
                setError(err);
              });
            }}
          >
            Delete
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function RowMenu({
  row,
  canDelete,
  onArchive,
  onRename,
  onDelete,
  onClose,
}: {
  row: SessionRow;
  canDelete: boolean;
  onArchive: () => Promise<void>;
  onRename: () => void;
  onDelete: () => void;
  onClose: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  return (
    <Modal
      title={row.title}
      onClose={onClose}
      width={320}
      data-id="session-menu"
    >
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <Button
          disabled={busy}
          data-id="session-menu-rename"
          variant="secondary"
          onClick={onRename}
        >
          Rename
        </Button>
        {canDelete && row.harness === 'codex' && !row.fork && (
          <Button
            data-id="session-menu-archive"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setFailed(false);
              void onArchive().catch(() => {
                setBusy(false);
                setFailed(true);
              });
            }}
          >
            Archive
          </Button>
        )}
        {failed && (
          <span role="alert">
            Could not archive this session. Check for running sessions or active
            forks.
          </span>
        )}
        <Button
          data-id="session-menu-delete"
          variant="error"
          disabled={!canDelete || busy}
          onClick={onDelete}
        >
          Delete
        </Button>
        {!canDelete && (
          <span style={{ fontSize: 12.5, color: v('muted') }}>
            A running session can't be deleted. Stop it first.
          </span>
        )}
      </div>
    </Modal>
  );
}

export default function HarnessHome(): React.ReactElement {
  useMediaTools();
  const router = useRouter();
  const mode = useHarnessMode();
  const [showAll, setShowAll] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [filter, setFilter] = React.useState<HomeFilter>(
    () => readPreference('filter').toLowerCase() as HomeFilter,
  );
  const [harness, setHarness] = React.useState<HarnessFilter>('all');
  const { rawRows, live, model, error, refresh } = useSessionList();
  // The account's 5-hour and weekly windows, per agent, from live sessions.
  const budget = React.useMemo(() => budgetLines(live), [live]);
  const seen = useSeen();
  const unseen = React.useMemo(
    () => newSessionIds(model.rows, live, seen),
    [model.rows, live, seen],
  );
  const [marking, setMarking] = React.useState(false);
  const [markError, setMarkError] = React.useState(false);
  const markAllRead = (): void => {
    const byId = new Map(live.map((l) => [l.sessionId, l]));
    const marks = model.rows
      .filter((row) => unseen.has(row.sessionId))
      .map((row) => ({
        sessionId: row.sessionId,
        at: lastFinishedAt(row, byId.get(row.sessionId)),
      }));
    setMarking(true);
    setMarkError(false);
    void markSessionsSeen(marks)
      .catch(() => {
        setMarkError(true);
      })
      .finally(() => {
        setMarking(false);
      });
  };
  const inbox = React.useMemo(
    () => inboxEntries(model.inbox, forkDoneRows(model.rows, live, seen)),
    [model.inbox, model.rows, live, seen],
  );
  const liveIds = React.useMemo(
    () => new Set(live.map((l) => l.sessionId)),
    [live],
  );
  const runningCount = model.rows.filter(
    (r) => r.status !== 'not_running',
  ).length;

  const favorites = useFavorites();
  const kinds = harnessKinds(model.rows);
  const bothKinds = kinds.claude && kinds.codex;
  // The chips go when one kind is left: never filter to an empty list.
  const harnessShown: HarnessFilter = bothKinds ? harness : 'all';
  const groups = React.useMemo(
    () =>
      homeGroups(model.rows, {
        query,
        filter,
        favorites: favorites.ids,
        harness: harnessShown,
      }),
    [model.rows, query, filter, favorites.ids, harnessShown],
  );
  const visibleCount = groups.favorites.length + groups.rest.length;
  // Rows hold still under the pointer; the list re-sorts when it leaves.
  const { held, holdProps } = useHold();
  const listKey = `${filter}\u0000${harnessShown}\u0000${query}`;
  const favRows = useHeldOrder(groups.favorites, held, `fav${listKey}`);
  const restRows = useHeldOrder(groups.rest, held, `rest${listKey}`);

  /** A finished fork opens compare: its source on the left, the fork on the right. */
  const openForkCompare = async (r: SessionRow): Promise<void> => {
    const sourceId = r.fork?.sourceSessionId;
    if (sourceId === undefined) {
      openSession(r);
      return;
    }
    let sourceCwd = model.rows.find((x) => x.sessionId === sourceId)?.cwd;
    if (sourceCwd === undefined)
      try {
        sourceCwd = cwdFor(sourceId, await listForks()) ?? undefined;
      } catch (e) {
        console.warn('harness: listing forks failed', e);
      }
    router.push('compare/:a/:b', {
      a: sourceId,
      b: r.sessionId,
      ...(sourceCwd !== undefined ? { acwd: sourceCwd } : {}),
      bcwd: r.cwd,
    });
  };

  const rowMod = React.useRef(false);
  const openSession = (r: SessionRow, newTab = false): void => {
    if (newTab) {
      openSessionInNewTab(r.sessionId, r.cwd, r.harness);
      return;
    }
    router.push('s/:sessionId', {
      sessionId: r.sessionId,
      cwd: r.cwd,
      ...(r.harness === 'codex' ? { h: 'codex' } : {}),
    });
  };

  const startNew = (): void => {
    const popup = router.openPopup(
      <NewSessionPopup
        root={commonParent(model.rows.map((r) => r.cwd))}
        onClose={() => {
          popup.hide();
        }}
        onStart={(cwd, harness = 'claude') => {
          popup.hide();
          router.push('s/:sessionId', {
            sessionId: sessionIdFromNew(),
            cwd,
            new: '1',
            ...harnessQuery(harness),
          });
        }}
      />,
      { mode: 'transient' },
    );
  };

  const askDelete = (r: SessionRow): void => {
    const confirm = router.openPopup(
      <ConfirmDelete
        row={r}
        onCancel={() => {
          confirm.hide();
        }}
        onConfirm={async () => {
          try {
            const res = await deleteSessionViaTask(
              r.sessionId,
              r.cwd,
              [...liveIds],
              r.harness,
            );
            if (!res.ok)
              return "This session is running, so it can't be deleted.";
            confirm.hide();
            await refresh();
            return null;
          } catch (e) {
            return e instanceof Error ? e.message : String(e);
          }
        }}
      />,
      { mode: 'transient' },
    );
  };

  const openMenu = (r: SessionRow): void => {
    // Only our own running proxy blocks a delete.
    const canDelete = r.status === 'not_running' && !liveIds.has(r.sessionId);
    const menu = router.openPopup(
      <RowMenu
        row={r}
        canDelete={canDelete}
        onArchive={async () => {
          await codexArchiveViaTask({ kind: 'archive', id: r.sessionId });
          menu.hide();
          await refresh();
        }}
        onClose={() => {
          menu.hide();
        }}
        onRename={() => {
          menu.hide();
          openRename(router, r.title, async (name) => {
            await renameSessionViaTask(r.sessionId, name);
            await refresh();
          });
        }}
        onDelete={() => {
          menu.hide();
          askDelete(r);
        }}
      />,
      { mode: 'transient' },
    );
  };

  const renderRow = (r: SessionRow): React.ReactElement => (
    <div
      key={r.sessionId}
      role="row"
      className="h-row"
      data-id={`session-row-${r.sessionId}`}
      onClickCapture={(e) => {
        rowMod.current = e.metaKey || e.ctrlKey;
      }}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        borderTop: `1px solid ${v('line')}`,
        padding: ROW_PAD,
      }}
    >
      <Pressable
        data-id={`open-${r.sessionId}`}
        aria-label={`Open ${r.title}`}
        onPress={() => {
          const newTab = rowMod.current;
          rowMod.current = false;
          openSession(r, newTab);
        }}
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          padding: '12px 0 12px 16px',
        }}
      >
        <span role="cell" style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontWeight: 500,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {unseen.has(r.sessionId) && (
              <NewDot
                sessionId={r.sessionId}
                style={{ marginRight: 8, verticalAlign: 2 }}
              />
            )}
            {r.title}
          </div>
          {r.fork !== undefined && (
            <div
              data-id={`fork-of-${r.sessionId}`}
              style={{
                color: v('muted'),
                fontSize: 13,
                marginTop: 3,
                // Two lines: on a phone's width one shows little of the title.
                display: '-webkit-box',
                WebkitBoxOrient: 'vertical',
                WebkitLineClamp: 2,
                overflow: 'hidden',
              }}
            >
              {forkOfText(r.fork)}
            </div>
          )}
          <div
            style={{
              color: v('muted'),
              fontSize: 13,
              marginTop: 3,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {rowSubtitle(r)}
            <TaskTime row={r} />
          </div>
        </span>
        <span
          role="cell"
          style={{
            width: 96,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
            color: statusColor(r.status),
            fontWeight: 500,
          }}
        >
          <Dot s={r.status} />
          {STATUS_LABEL[r.status]}
        </span>
        <span
          role="cell"
          className="h-wide"
          style={{ width: 72, color: v('muted') }}
        >
          {formatActive(r.lastActive)}
        </span>
        <span
          role="cell"
          className="h-wide"
          data-id={`disk-${r.sessionId}`}
          style={{
            width: 72,
            textAlign: 'right',
            color: r.diskBytes > GB ? v('del') : v('muted'),
            fontWeight: r.diskBytes > GB ? 500 : 400,
          }}
        >
          {formatBytes(r.diskBytes)}
        </span>
      </Pressable>
      <span
        className="h-fav"
        data-on={favorites.ids.has(r.sessionId) ? '1' : '0'}
        style={{ width: FAV_W, display: 'flex', justifyContent: 'center' }}
      >
        <FavoriteStar
          sessionId={r.sessionId}
          on={favorites.ids.has(r.sessionId)}
          onToggle={() => {
            favorites.toggle(r.sessionId);
          }}
        />
      </span>
      <span
        style={{ width: MENU_W, display: 'flex', justifyContent: 'center' }}
      >
        <Button
          data-id={`menu-${r.sessionId}`}
          aria-label={`Actions for ${r.title}`}
          variant="ghost"
          size="sm"
          onClick={() => {
            openMenu(r);
          }}
        >
          ⋯
        </Button>
      </span>
    </div>
  );

  return (
    <div
      data-id="harness-home"
      data-harness-root=""
      style={{
        ...themeVars(mode),
        height: '100%',
        background: v('bg'),
        color: v('text'),
        fontFamily: SANS,
        boxSizing: 'border-box',
        paddingTop: 'var(--safe-area-inset-top)',
        paddingLeft: 'var(--safe-area-inset-left)',
        paddingRight: 'var(--safe-area-inset-right)',
        paddingBottom: 'var(--safe-area-inset-bottom)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px clamp(14px,4vw,56px)',
          borderBottom: '1px solid ' + v('line'),
        }}
      >
        <ProofBrand />
        <span style={{ flex: 1 }} />
        <Button
          data-id="home-archive"
          variant="ghost"
          aria-label="Archived Codex sessions"
          onClick={() => {
            const popup = router.openPopup(
              <CodexArchive
                refresh={refresh}
                onClose={() => {
                  popup.hide();
                }}
              />,
              { mode: 'transient' },
            );
          }}
        >
          Archive
        </Button>
        <ThemeToggle />
        <SettingsButton id="home-settings" />
      </header>
      {/* ScrollView's root is a flex child: this column gives it the height left under the header. */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <ScrollView data-id="home-scroll">
          <main
            style={{
              width: '100%',
              maxWidth: 1460,
              margin: '0 auto',
              padding: 'clamp(18px,4vw,52px) clamp(12px,3vw,32px) 56px',
              boxSizing: 'border-box',
              display: 'flex',
              flexDirection: 'column',
              gap: 22,
            }}
          >
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: 12,
              }}
            >
              <h1
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'clamp(8px,2vw,30px)',
                  margin: '0 auto 0 0',
                  fontFamily: DISPLAY,
                  fontSize: 'clamp(36px,6vw,76px)',
                  fontWeight: 400,
                  letterSpacing: '-.055em',
                  lineHeight: 1.12,
                }}
              >
                Home <ProofRibbon />
              </h1>
              <Button
                data-id="new-session"
                variant="primary"
                style={{
                  background: v('accent'),
                  color: v('accentText'),
                  borderRadius: 7,
                  height: 44,
                }}
                onClick={startNew}
              >
                <span aria-hidden="true">＋ </span>New session
              </Button>
            </div>

            {markError && (
              <div role="alert" style={{ color: v('del') }}>
                Could not mark sessions as read. Try again.
              </div>
            )}
            {error !== null && (
              <div
                data-id="home-error"
                style={{ color: v('del'), fontSize: 14 }}
              >
                Could not load sessions: {error}
              </div>
            )}

            {inbox.length > 0 && (
              <section
                aria-label="Waiting on you"
                data-id="inbox"
                style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
              >
                <h2
                  style={{
                    margin: 0,
                    fontSize: 21,
                    fontFamily: DISPLAY,
                    fontWeight: 500,
                  }}
                >
                  Waiting on you
                </h2>
                {inbox.map(({ kind, row: r, tone, label }, i) => (
                  <Pressable
                    key={`${kind}:${r.sessionId}`}
                    data-id={
                      kind === 'fork_done'
                        ? `inbox-fork-${r.sessionId}`
                        : `inbox-row-${r.sessionId}`
                    }
                    aria-label={
                      kind === 'fork_done'
                        ? `Compare ${r.title}`
                        : `Answer ${r.title}`
                    }
                    onPress={() => {
                      if (kind === 'fork_done') void openForkCompare(r);
                      else openSession(r);
                    }}
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: 14,
                      padding: '14px 16px 14px 20px',
                      borderRadius: 5,
                      border: '1px solid ' + v('line'),
                      background:
                        i === 0
                          ? v(tone === 'warn' ? 'warnSoft' : 'accentSoft')
                          : v('surface'),
                    }}
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        width: 9,
                        height: 9,
                        borderRadius: 5,
                        background: v(tone),
                      }}
                    />
                    <span
                      style={{
                        flex: '999 1 280px',
                        minWidth: 0,
                        fontSize: 14.5,
                        lineHeight: 1.45,
                      }}
                    >
                      <b style={{ fontWeight: 600 }}>{r.title}</b>{' '}
                      <span style={{ color: v('muted') }}>
                        {rowRepo(r)}
                        <TaskTime row={r} /> · {formatActive(r.lastActive)}
                      </span>
                    </span>
                    <span
                      style={{
                        height: 36,
                        padding: '0 16px',
                        borderRadius: 18,
                        background: tone === 'warn' ? v('text') : v('accent'),
                        color: tone === 'warn' ? v('bg') : v('accentText'),
                        fontWeight: 600,
                        fontSize: 13,
                        display: 'flex',
                        alignItems: 'center',
                      }}
                    >
                      {label}
                    </span>
                  </Pressable>
                ))}
              </section>
            )}

            <div
              data-id="home-card"
              style={{
                minWidth: 0,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 12,
                  alignItems: 'center',
                  paddingBottom: 12,
                }}
              >
                {/* Never wider than the card: on a narrow window the tabs scroll. */}
                <div
                  data-id="home-filters-box"
                  style={{
                    flex: '1 1 360px',
                    minWidth: 0,
                    maxWidth: 480,
                    overflowX: 'auto',
                    scrollbarWidth: 'none',
                  }}
                >
                  <div style={{ minWidth: 360 }}>
                    <GlassTabs
                      data-id="home-filters"
                      ariaLabel="Filter sessions"
                      idPrefix="filter-"
                      height={38}
                      tabs={[
                        { key: 'all', label: 'All' },
                        { key: 'favorites', label: 'Favorites' },
                        {
                          key: 'running',
                          label:
                            runningCount > 0
                              ? `Running ${runningCount}`
                              : 'Running',
                        },
                        { key: 'largest', label: 'Largest first' },
                      ]}
                      selected={filter}
                      onSelect={setFilter}
                    />
                  </div>
                </div>
                {bothKinds && (
                  <div style={{ flex: '0 1 240px', minWidth: 200 }}>
                    <GlassTabs
                      data-id="home-harness-filters"
                      ariaLabel="Filter by agent"
                      idPrefix="harness-"
                      height={38}
                      tabs={[
                        { key: 'all', label: 'All' },
                        { key: 'claude', label: 'Claude' },
                        { key: 'codex', label: 'Codex' },
                      ]}
                      selected={harnessShown}
                      onSelect={setHarness}
                    />
                  </div>
                )}
                <Button
                  data-id="home-mark-all-read"
                  variant="ghost"
                  disabled={marking || unseen.size === 0}
                  onClick={markAllRead}
                  style={{ color: v('accent'), borderRadius: 6, height: 44 }}
                >
                  Mark all read
                </Button>
                <div
                  style={{
                    flex: '1 1 200px',
                    minWidth: 0,
                    position: 'relative',
                  }}
                >
                  <style>{SEARCH_CSS + FAVORITE_ROW_CSS + NARROW_CSS}</style>
                  <svg
                    aria-hidden="true"
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    style={{
                      position: 'absolute',
                      left: 16,
                      top: 14,
                      color: v('muted'),
                      pointerEvents: 'none',
                    }}
                  >
                    <circle cx="11" cy="11" r="7" />
                    <path d="M20 20l-3.5-3.5" />
                  </svg>
                  <Input
                    data-id="home-search"
                    className="h-search"
                    placeholder="Search sessions and repositories"
                    value={query}
                    onChange={setQuery}
                  />
                </div>
              </div>
              <style>{` .git-home{display:grid;grid-template-columns:minmax(0,1fr) 324px}.git-home>.git-library{grid-column:2;grid-row:1;border-left:1px solid var(--h-line)}.git-more-sessions{display:none}
@media(max-width:1080px){.git-home{display:flex;flex-direction:column}.git-home>.git-library{order:2;border-left:none}.git-home.recent [data-id^=session-row-]:nth-child(n+4 of [data-id^=session-row-]){display:none!important}.git-home .git-more-sessions{display:block}}`}</style>
              <div
                className={showAll || query ? 'git-home' : 'git-home recent'}
              >
                <RepositoryList sessions={model.rows} query={query} />
                <div
                  role="table"
                  aria-label="Sessions"
                  data-id="session-table"
                  {...holdProps}
                  style={{ fontSize: 14 }}
                >
                  <div
                    role="row"
                    style={{
                      display: 'flex',
                      gap: 12,
                      padding: HEADER_PAD,
                      color: v('muted'),
                      fontSize: 12.5,
                      fontWeight: 500,
                    }}
                  >
                    <span
                      role="columnheader"
                      style={{
                        flex: 1,
                        minWidth: 0,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      Session
                    </span>
                    <span role="columnheader" style={{ width: 96 }}>
                      Status
                    </span>
                    <span
                      role="columnheader"
                      className="h-wide"
                      style={{ width: 72 }}
                    >
                      Active
                    </span>
                    <span
                      role="columnheader"
                      className="h-wide"
                      style={{ width: 72, textAlign: 'right' }}
                    >
                      Disk
                    </span>
                    <span style={{ width: FAV_W }} />
                    <span style={{ width: MENU_W }} />
                  </div>
                  {rawRows === null && error === null && (
                    <div style={{ padding: 16, color: v('muted') }}>
                      Loading sessions...
                    </div>
                  )}
                  {rawRows !== null && visibleCount === 0 && (
                    <div
                      data-id="session-empty"
                      style={{
                        padding: 16,
                        color: v('muted'),
                        borderTop: `1px solid ${v('line')}`,
                      }}
                    >
                      {filter === 'favorites' && query.trim() === ''
                        ? 'No favorites yet. Star a session to keep it here.'
                        : 'No sessions found.'}
                    </div>
                  )}
                  {groups.favorites.length > 0 && filter !== 'favorites' && (
                    <GroupLabel id="group-favorites" text="Favorites" />
                  )}
                  {favRows.map(renderRow)}
                  {groups.favorites.length > 0 && groups.rest.length > 0 && (
                    <GroupLabel id="group-rest" text="All sessions" />
                  )}
                  {restRows.map(renderRow)}
                  {!query && restRows.length + favRows.length > 3 && (
                    <div className="git-more-sessions">
                      <Button
                        data-id="home-more-sessions"
                        variant="ghost"
                        onClick={() => {
                          setShowAll(!showAll);
                        }}
                      >
                        {showAll ? 'Show fewer sessions' : 'View all sessions'}
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {budget.length > 0 && (
              <div
                data-id="home-budget"
                aria-label="Usage limits"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '4px 18px',
                  fontSize: 13.5,
                  color: v('muted'),
                }}
              >
                {budget.map((b) => (
                  <span
                    key={b.harness}
                    data-id={`home-budget-${b.harness}`}
                    {...(b.title !== '' ? { title: b.title } : {})}
                  >
                    {b.text}
                  </span>
                ))}
              </div>
            )}
            {rawRows !== null && (
              <div
                data-id="home-footer"
                style={{ fontSize: 13.5, color: v('muted') }}
              >
                {kinds.codex
                  ? kinds.claude
                    ? 'Claude and Codex keep'
                    : 'Codex keeps'
                  : 'Claude keeps'}{' '}
                <b style={{ color: v('text'), fontWeight: 600 }}>
                  {formatBytes(model.totalBytes)}
                </b>{' '}
                of session data on this computer. {model.over50MB}{' '}
                {model.over50MB === 1 ? 'session is' : 'sessions are'} over 50
                MB.
              </div>
            )}
            <PhoneAccessRow />
          </main>
        </ScrollView>
      </div>
    </div>
  );
}
