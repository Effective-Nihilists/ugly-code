import type { UpgradeWait } from '../proxy/upgradeWait';
import { UpgradeNotice } from '../ui/UpgradeNotice';
import { PresentationHost } from '../ui/PresentationHost';
import { PhoneBinary, PhoneWebsite } from './PhonePreview';
import { loopbackUrl, sourceLocation } from '../../../shared/harness/preview';
import { isInside } from '../../../shared/harness/paths';
import { ChatDock } from '../ui/ChatDock';
import { RECONNECT_MS } from './linkRecovery';
import { UsageAccountLink } from '../ui/UsageAccountLink';
import { budgetLines, usageDetailRows } from '../ui/usageModel';
// A session on one of the user's computers, from the phone: chat, approvals,
// questions, composer, undo and status over the relay, plus Changes (diffs and
// commit) and a read-only Code view read from that computer. The session runs on
// the desktop. Opened inside Studio on that same computer, the link goes to the
// local session page instead.
import { HistoryChunk, readChunks } from '../../../shared/harness/historyPage';
import { sessionRunningAgents } from '../ui/subagentModel';
import { RunningAgentsStrip } from '../ui/RunningAgents';
import { PhoneAgent } from './PhoneAgent';
import { SessionPanelView } from '../ui/SessionPanel';
import { NewSessionPopup } from '../ui/NewSessionPopup';
import type { SessionRow } from '../../../shared/harness/types';
import { SubagentToolId } from '../../../shared/harness/schemas';
import { agentRow } from '../proxy/agentActivity';
import { imageMime } from '../../../shared/harness/chatFiles';
import { GeneratedImage, ImageHost } from '../ui/GeneratedImage';
import { RemoteFileContext } from '../ui/FileLink';
import { useSavedHistory } from './useSavedHistory';
import { SettingsButton } from '../ui/AppSettings';
import React from 'react';
import { Button, Modal, useSafeAreaInsets } from 'ugly-app/client';
import { nativePlatform } from 'ugly-app/native';
import { isDesktopShell } from '../../lib/homeView';
import { z } from 'zod';
import {
  ComputerIdSchema,
  SessionIdSchema,
  type RemoteSessionRow,
} from '../../../shared/harness/remote';
import { harnessLabel } from '../../../shared/harness/harnessRoute';
import { resolveInCwd } from '../../../shared/harness/paths';
import { sessionWrittenPaths } from '../../../shared/harness/turnWrites';
import type {
  ProxySnapshot,
  SubagentItem,
} from '../../../shared/harness/types';
import { collectAssetsFrom } from '../assets/sessionAssets';
import type { SessionReposInfo } from '../index/indexClient';
import type { ProxyHandle } from '../proxy/proxyClient';
import { Link, useRouter } from '../../router';
import { forkableHarness } from '../forks/forkers';
import {
  listSessionRowsFromTask,
  thisComputerIfRunning,
} from '../index/indexClient';
import { AiSendSheet } from '../ui/AiSendSheet';
import { AiTray } from '../ui/AiTray';
import { ChangesView } from '../ui/ChangesView';
import { PagedChat } from '../ui/PagedChat';
import { SessionCode } from '../ui/SessionCode';
import { SessionTurnActions } from '../ui/SessionTurnActions';
import { useOutgoing, type Outgoing } from '../ui/useOutgoing';
import { Composer } from '../ui/Composer';
import { SessionUpdates, ReturnToSession } from '../ui/SessionUpdates';
import { FavoriteStar } from '../ui/FavoriteStar';
import {
  OpeningSession,
  PhoneBar,
  SessionInfo,
  type PhoneTab,
} from './phoneSessionFrame';
import { openRename } from '../ui/RenamePopup';
import {
  appendComposer,
  createSessionController,
  documentLooking,
  prefillComposer,
  stashSend,
  takeSend,
  type SessionView,
} from '../ui/sessionController';
import { ForkPopup } from '../ui/ForkPopup';
import { ForksPill, type FamilyTarget } from '../ui/ForksPill';
import type { ChangesSource } from '../ui/sources';
import {
  openUndoConfirm,
  prefillRestored,
  RecoveryList,
  type Restored,
} from '../ui/undoFlow';
import { themeVars, useHarnessMode, v } from '../ui/theme';
import { useAiComments } from '../ui/useAiComments';
import { sourceSide, useForksFrom } from '../ui/useForks';
import { useRouterRef } from '../ui/useRouterRef';
import { watchSeen } from '../ui/watchSeen';
import { PhoneFileView } from './PhoneFileView';
import { inferSessionCwd, phoneAiApi } from './phoneAiApi';
import { phoneForksApi } from './phoneForksApi';
import { pageRelay } from './remoteClient';
import {
  listRemoteSessions,
  markRemoteSessionsSeen,
  openRemoteProxy,
  renameRemoteSession,
  setRemoteFavorite,
  startRemoteSession,
  sendRemoteMessage,
} from './remoteProxy';
import {
  remoteFolderSource,
  startNewRemoteSession,
  readRemoteSessionWork,
  remoteChangesSource,
  remoteReviewQuery,
  remoteFileSource,
} from './remoteSources';
import { withSessionWork } from '../ui/sessionWorkModel';
import { useSessionWork } from '../ui/useSessionWork';
import { Note, PhoneShell, type PhoneVars } from './phoneUi';

const ParamsSchema = z.object({
  computerId: ComputerIdSchema,
  sessionId: SessionIdSchema,
  agent: SubagentToolId.optional().catch(undefined),
  fromUpdate: SessionIdSchema.optional().catch(undefined),
});
/** How often an open session asks its computer for its name and star. */
const ROW_REFRESH_MS = 5000;

type Info =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'missing'; computerName: string }
  | {
      kind: 'ready';
      computerName: string;
      row: RemoteSessionRow;
      history?: boolean;
    };

function statusOf(
  snap: ProxySnapshot | null,
  row: RemoteSessionRow,
): RemoteSessionRow['status'] {
  if (snap === null) return row.status;
  if (snap.state === 'needs_you') return 'needs_you';
  if (snap.state === 'running') return 'working';
  return 'idle';
}

/** Keep the live controller and its transcript through relay repairs. */
function useLiveSession(
  computerId: string,
  sessionId: string,
  enabled: boolean,
  saved: ProxySnapshot | undefined,
) {
  const [view, setView] = React.useState<SessionView>({
    snap: null,
    handle: null,
  });
  const [epoch, setEpoch] = React.useState(0);
  const repair = React.useRef<(() => void) | null>(null);
  const refreshLive = React.useCallback(() => {
    if (repair.current) repair.current();
    else setEpoch((n) => n + 1);
  }, []);

  React.useEffect(() => {
    if (!enabled) return undefined;
    // A suspended browser can miss even the last event of a short turn.
    let timer: number | undefined;
    const refresh = (): void => {
      window.clearTimeout(timer);
      if (document.visibilityState !== 'hidden')
        timer = window.setTimeout(refreshLive, 80);
    };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('pageshow', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('pageshow', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [enabled, refreshLive]);

  React.useEffect(() => {
    if (!enabled) return undefined;
    const c = createSessionController(
      { sessionId, cwd: '', resume: true },
      {
        cliPath: () => Promise.resolve({ path: 'remote' }),
        openProxy: () =>
          Promise.resolve(
            openRemoteProxy({
              relay: pageRelay(),
              computerId,
              sessionId,
              // Repair in place so recovered history and the current task
              // cursor survive gaps and late snapshots cannot rewind chat.
              onGap: () => {
                c.refresh();
              },
            }),
          ),
      },
      (next) => {
        repair.current = next.snap && next.handle ? c.refresh : null;
        setView((previous) =>
          previous.snap && !next.snap && next.error
            ? { ...previous, error: next.error }
            : next,
        );
      },
    );
    c.start();
    return () => {
      repair.current = null;
      c.dispose();
    };
  }, [computerId, sessionId, enabled, epoch]);
  const refresh = React.useCallback(() => {
    setEpoch((n) => n + 1);
  }, []);
  const { outgoing, track, handle } = useOutgoing(
    { ...view, snap: view.snap ?? saved ?? null },
    refreshLive,
  );
  return { ...view, handle, outgoing, track, retry: refresh };
}

/** The repos the session works in, asked of the computer when Code or a turn review opens. */
function usePhoneRepos(
  source: ChangesSource,
  paths: string[],
  refresh: number,
  enabled: boolean,
): { repos: SessionReposInfo | null; error: string | null } {
  const [state, setState] = React.useState<{
    repos: SessionReposInfo | null;
    error: string | null;
  }>({ repos: null, error: null });
  const key = React.useMemo(
    () => [...new Set(paths)].sort().join('\n'),
    [paths],
  );
  React.useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    source
      .repos('', key === '' ? [] : key.split('\n'))
      .then((repos) => {
        if (alive) setState({ repos, error: null });
      })
      .catch((e: unknown) => {
        if (alive)
          setState({
            repos: null,
            error: e instanceof Error ? e.message : String(e),
          });
      });
    return () => {
      alive = false;
    };
  }, [source, key, refresh, enabled]);
  return state;
}

/** The phone shares turn actions and undo recovery with the desktop. */
function PhoneSessionMenu({
  onComments,
  target,
  turnActions,
  handle,
  running,
  onRename,
  onClose,
  onRestored,
}: {
  target: import('../ui/AgentSettings').AgentTarget;
  onComments: () => void;
  turnActions: React.ReactNode;
  handle: ProxyHandle | null;
  running: boolean;
  /** Absent when that computer cannot rename from a phone yet. */
  onRename?: () => void;
  onClose: () => void;
  onRestored: (r: Restored) => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [note, setNote] = React.useState<string | null>(null);
  return (
    <Modal
      title="Session"
      onClose={onClose}
      width={340}
      data-id="phone-session-menu-popup"
    >
      <div
        style={{
          ...themeVars(mode),
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <SettingsButton
          id="phone-app-settings"
          initial={target}
          label
          onClose={onClose}
        />
        {onRename !== undefined && (
          <Button
            data-id="phone-rename"
            variant="secondary"
            style={{ minHeight: 44, borderRadius: 22 }}
            onClick={onRename}
          >
            Rename session
          </Button>
        )}
        <Button
          data-id="menu-ai-comments"
          variant="secondary"
          style={{ minHeight: 44, borderRadius: 22 }}
          onClick={onComments}
        >
          @ai comments
        </Button>
        {turnActions}
        {handle && (
          <RecoveryList
            handle={handle}
            running={running}
            buttonHeight={44}
            onRestored={onRestored}
            onError={setNote}
            empty={
              <Note id="phone-recoveries-empty">
                Nothing to restore. Each undo saves the files it replaces, and
                they show up here.
              </Note>
            }
          />
        )}
        {note !== null && (
          <Note id="phone-menu-note" tone="del">
            {note}
          </Note>
        )}
      </div>
    </Modal>
  );
}

function SessionPicker({
  onFavorite,
  snap,
  computerId,
  sessionId,
  initial,
  onClose,
  onOpen,
}: {
  computerId: string;
  sessionId: string;
  snap: ProxySnapshot | null;
  onFavorite: (id: string, value: boolean) => Promise<void>;
  initial: RemoteSessionRow[];
  onClose: () => void;
  onOpen: (id: string, agent?: string) => void;
}): React.ReactElement {
  const router = useRouter();
  const [rows, setRows] = React.useState(initial);
  const [error, setError] = React.useState(false);
  const mode = useHarnessMode();
  const [notice, setNotice] = React.useState('');
  const [loading, setLoading] = React.useState(!initial.length);
  const changes = React.useRef(0);
  const pending = React.useRef(new Set<string>());
  const panelRows = React.useRef<readonly SessionRow[] | null>(null);
  const folders = React.useMemo(
    () => remoteFolderSource(pageRelay(), computerId),
    [computerId],
  );
  React.useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const before = changes.current;
      try {
        const result = await listRemoteSessions(pageRelay(), computerId, {
          include: sessionId,
        });
        if (!alive) return;
        if (before === changes.current && !pending.current.size)
          setRows(result.sessions);
        setError(false);
      } catch {
        if (alive) setError(true);
      } finally {
        if (alive) {
          setLoading(false);
          timer = setTimeout(() => {
            void refresh();
          }, ROW_REFRESH_MS);
        }
      }
    };
    void refresh();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [computerId, sessionId]);
  const toggleFavorite = (id: string) => {
    const prev = rows.find((r) => r.sessionId === id)?.favorite;
    if (prev === undefined || pending.current.has(id)) return;
    pending.current.add(id);
    changes.current++;
    const show = (favorite: boolean) => {
      setRows((list) =>
        list.map((r) => (r.sessionId === id ? { ...r, favorite } : r)),
      );
    };
    setNotice('');
    show(!prev);
    void onFavorite(id, !prev)
      .catch(() => {
        show(prev);
        setNotice('Could not save the favorite.');
      })
      .finally(() => {
        pending.current.delete(id);
        changes.current++;
      });
  };
  const sessions = React.useMemo(
    () =>
      rows.map((r): SessionRow => ({
        sessionId: r.sessionId,
        harness: r.harness ?? 'claude',
        title: r.title,
        cwd: r.repo,
        diskBytes: 0,
        status: r.status,
        lastActive: r.lastActive,
        turnStartedAt: r.turnStartedAt,
        turnDurationMs: r.turnDurationMs,
        agents: r.agents,
        agentNames: r.agentNames,
        ...(r.fork
          ? {
              fork: {
                ...r.fork,
                rootSessionId: r.fork.rootSessionId ?? r.fork.sourceSessionId,
              },
            }
          : {}),
      })),
    [rows],
  );
  const favorites = React.useMemo(
    () => new Set(rows.filter((r) => r.favorite).map((r) => r.sessionId)),
    [rows],
  );
  const agents = new Map(rows.map((r) => [r.sessionId, r.agentRows ?? []]));
  if (snap) {
    const merged = new Map(agents.get(sessionId)?.map((a) => [a.id, a]));
    for (const item of [...snap.items, ...(snap.nestedAgents ?? [])])
      if (item.kind === 'subagent') merged.set(item.id, agentRow(item));
    agents.set(sessionId, [...merged.values()]);
  }
  const start = () => {
    const popup = router.openPopup(
      <NewSessionPopup
        root={null}
        folders={folders}
        onClose={() => {
          popup.hide();
        }}
        onStart={(cwd, harness) => {
          popup.hide();
          setNotice('Starting session…');
          void startNewRemoteSession(pageRelay(), computerId, cwd, harness)
            .then((result) => {
              onClose();
              onOpen(result.sessionId);
            })
            .catch((e: unknown) => {
              setNotice(
                e instanceof Error ? e.message : 'Could not start session.',
              );
            });
        }}
      />,
      { mode: 'transient' },
    );
  };
  const [expanded, setExpanded] = React.useState(false);
  const activeHarness =
    snap?.harness ?? rows.find((r) => r.sessionId === sessionId)?.harness;
  const budgets = budgetLines(
    rows.flatMap((r) =>
      r.limits ? [{ harness: r.harness ?? 'claude', limits: r.limits }] : [],
    ),
    snap,
  );
  const current = budgets.find((b) => b.harness === activeHarness);
  const extra = snap
    ? usageDetailRows(snap.usage).filter(
        (r) => !['5-hour', 'Week'].includes(r.label),
      )
    : [];
  if (snap?.usage.contextPct !== undefined)
    extra.unshift({
      label: 'Context used',
      value: String(Math.round(snap.usage.contextPct)) + '%',
    });
  const hasDetails = budgets.length > 0 || extra.length > 0;
  return (
    <Modal
      title="Sessions"
      data-id="phone-session-picker"
      className="phone-session-picker"
      onClose={onClose}
      width={420}
    >
      <div
        style={{
          ...themeVars(mode),
          color: v('text'),
          minHeight: 0,
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {notice && <Note id="picker-note">{notice}</Note>}
        {error && rows.length > 0 && (
          <Note id="picker-error" tone="del">
            Showing the last session list.
          </Note>
        )}
        <SessionPanelView
          computerId={computerId}
          sessions={sessions}
          currentId={sessionId}
          panelRows={panelRows}
          favorites={favorites}
          onToggleFavorite={toggleFavorite}
          starredAllowed={
            new Set(
              rows
                .filter((r) => r.favorite !== undefined)
                .map((r) => r.sessionId),
            )
          }
          agentsBySession={agents}
          unseen={
            new Set(
              rows
                .filter((r) => r.unreadAt !== undefined || r.fork?.done)
                .map((r) => r.sessionId),
            )
          }
          loading={loading || (error && !rows.length)}
          failed={error}
          onOpen={(row, agent) => {
            onClose();
            if (row.sessionId !== sessionId || agent)
              onOpen(row.sessionId, agent);
          }}
          onNew={start}
          onCollapse={onClose}
          selectRepository={(path) => {
            onClose();
            router.push('git', { computerId, path });
          }}
          settings={
            <>
              <Link
                to="remote"
                params={{}}
                data-id="picker-home"
                aria-label="Home"
                title="Home"
                style={{
                  minHeight: 44,
                  display: 'grid',
                  placeItems: 'center',
                  color: v('text'),
                  textDecoration: 'none',
                  fontWeight: 600,
                }}
                onClick={() => {
                  onClose();
                  router.push('remote', {});
                }}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinejoin="round"
                >
                  <path d="M3 10 12 2l9 8v11h-6v-7H9v7H3Z" />
                </svg>
              </Link>
              <SettingsButton
                id="picker-settings"
                initial={{
                  computerId,
                  sessionId,
                  harness:
                    rows.find((r) => r.sessionId === sessionId)?.harness ??
                    'claude',
                }}
                onClose={onClose}
              />
            </>
          }
          mobileUsage={
            <>
              <Button
                data-id="picker-usage"
                aria-label={current?.text ?? 'Usage unavailable'}
                variant="ghost"
                aria-expanded={hasDetails ? expanded : undefined}
                disabled={!hasDetails}
                style={{
                  minHeight: 44,
                  padding: 0,
                  justifyContent: 'flex-start',
                  fontSize: 13,
                }}
                onClick={() => {
                  setExpanded(!expanded);
                }}
              >
                {current?.compact ?? 'Usage unavailable'}
                {hasDetails && (
                  <span aria-hidden="true">{expanded ? '▴' : '▾'}</span>
                )}
              </Button>
            </>
          }
          usageBadge={
            <>
              {expanded &&
                budgets.map((b) => (
                  <div
                    key={b.harness}
                    data-id={'picker-limit-' + b.harness}
                    title={b.title}
                    style={{ fontSize: 13, paddingBottom: 6 }}
                  >
                    <div>{b.text}</div>
                    <UsageAccountLink harness={b.harness} />
                  </div>
                ))}
              {expanded && activeHarness && !current && (
                <UsageAccountLink harness={activeHarness} />
              )}
              {expanded && extra.length > 0 && (
                <div style={{ fontSize: 13, paddingBottom: 10 }}>
                  {extra.map(({ label, value }) => (
                    <div
                      key={label}
                      style={{
                        display: 'flex',
                        gap: 10,
                        justifyContent: 'space-between',
                        paddingTop: 4,
                      }}
                    >
                      <span>{label}</span>
                      <span>{value}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          }
        />
      </div>
    </Modal>
  );
}

/** Shared by saved and live sessions so starting the agent preserves the composer. */
function LiveTabs({
  computerName,
  requestedAgent,
  onPauseLink,
  updates,
  details,
  previousTitle,
  startAndSend,
  earlier,
  savedPages,
  resolveFiles,
  openSessions,
  outgoing,
  computerId,
  sessionId,
  snap,
  handle,
  onFork,
  error,
  onRename,
}: {
  computerName: string;
  requestedAgent: { id: string } | undefined;
  onPauseLink: () => void;
  computerId: string;
  sessionId: string;
  snap: ProxySnapshot;
  handle: ProxyHandle | null;
  startAndSend?: (text: string) => Promise<void>;
  earlier?: React.ReactNode;
  savedPages?: React.ComponentProps<typeof PagedChat>['savedPages'];
  updates: React.ReactNode;
  details: React.ReactNode;
  previousTitle: string | undefined;
  resolveFiles: boolean;
  openSessions: () => void;
  outgoing: Outgoing[];
  /** Absent when this session, or its computer, cannot fork. */
  onFork?: (turn: number, defaultText?: string) => void;
  error: React.ReactNode;
  onRename?: () => void;
}): React.ReactElement {
  const router = useRouter();
  const { keyboard, top } = useSafeAreaInsets();
  // The footer takes care of the bottom inset until the keyboard replaces it.
  const pads: PhoneVars = {
    paddingTop: `max(${top}px,var(--safe-area-inset-top,0px))`,
    ...(!keyboard.showing ? { '--h-pad-bottom': '0px' } : {}),
  };
  const [tab, setTab] = React.useState<PhoneTab>('chat');
  const [codeOpened, setCodeOpened] = React.useState(false);
  const [changesTick, setChangesTick] = React.useState(0);
  const [scopeTurn, setScopeTurn] = React.useState<number | undefined>(
    undefined,
  );
  const attachPreview = React.useRef<((file: File) => void) | null>(null);
  const [question, setQuestion] = React.useState<{
    text: string;
    image?: File | undefined;
  }>();
  React.useEffect(() => {
    if (!question || tab !== 'chat') return;
    if (question.image) attachPreview.current?.(question.image);
    appendComposer(sessionId, question.text);
    setQuestion(undefined);
  }, [question, tab, sessionId]);
  const askAboutPreview = (text: string, image?: File) => {
    setQuestion({ text, image });
    setTab('chat');
    setFile(null);
    setWebsite(undefined);
    setBinary('');
  };
  const [pendingPrefill, setPendingPrefill] = React.useState<string | null>(
    null,
  );
  const [pendingRestored, setPendingRestored] = React.useState<Restored | null>(
    null,
  );
  const changesSource = React.useMemo(
    () => remoteChangesSource(pageRelay(), computerId, sessionId),
    [computerId, sessionId],
  );
  const reviewSource = React.useMemo(
    () => ({
      computerId,
      changes: changesSource,
      query: remoteReviewQuery(pageRelay(), computerId, sessionId),
    }),
    [changesSource, computerId, sessionId],
  );
  const fileSource = React.useMemo(
    () => remoteFileSource(pageRelay(), computerId, sessionId),
    [computerId, sessionId],
  );
  const cwd = snap.cwd;
  const [agents, setAgents] = React.useState<SubagentItem[]>([]);
  const openedAgent = React.useRef<typeof requestedAgent>(undefined);
  React.useEffect(() => {
    if (!requestedAgent || openedAgent.current === requestedAgent) return;
    const card = [...snap.items, ...(snap.nestedAgents ?? [])].find(
      (a) => a.kind === 'subagent' && a.id === requestedAgent.id,
    );
    if (card?.kind === 'subagent') {
      openedAgent.current = requestedAgent;
      setTab('chat');
      setAgents([card]);
    }
  }, [requestedAgent, snap]);
  const current = agents.at(-1);
  const openAgent = (card: SubagentItem) => {
    setAgents((prev) => [...prev, card]);
  };
  const activeAgents = React.useMemo(() => sessionRunningAgents(snap), [snap]);
  const openActive = (id: string) => {
    const card = activeAgents.find((a) => a.id === id);
    if (card) openAgent(card);
  };

  // Tool and turn paths, absolute: what the session wrote, for Code's list.
  const absolute = React.useMemo(
    () =>
      snap.items.map((it) =>
        it.kind === 'tool' || it.kind === 'turnEnd'
          ? { ...it, paths: it.paths.map((p) => resolveInCwd(p, cwd)) }
          : it,
      ),
    [snap.items, cwd],
  );
  const turnEnds = snap.items.reduce(
    (n, i) => (i.kind === 'turnEnd' ? n + 1 : n),
    0,
  );
  // Read once Changes or Code is opened: earlier turns, shell writes and commits too.
  const loadWork = React.useCallback(
    () => readRemoteSessionWork(pageRelay(), computerId, sessionId),
    [computerId, sessionId],
  );
  const work = useSessionWork(
    loadWork,
    `${turnEnds}:${changesTick}:${tab}`,
    tab !== 'chat',
  );
  const assets = React.useMemo(
    () => withSessionWork(collectAssetsFrom(absolute, [], cwd), work, cwd),
    [absolute, work, cwd],
  );
  // Only the session's own writes pick its repos and its This session diff.
  const written = React.useMemo(
    () => sessionWrittenPaths(snap.items, cwd),
    [snap.items, cwd],
  );
  const { repos, error: reposError } = usePhoneRepos(
    changesSource,
    written,
    turnEnds * 1000 + changesTick,
    tab !== 'chat',
  );
  const running =
    snap.state === 'running' ||
    snap.state === 'needs_you' ||
    snap.queued.length > 0;

  // `@ai` comments: the host scans the session's folder; the phone lists, adds and sends them.
  const aiApi = React.useMemo(
    () => phoneAiApi(pageRelay(), computerId, sessionId),
    [computerId, sessionId],
  );
  const [trayOpen, setTrayOpen] = React.useState(false);
  const [file, setFile] = React.useState<{
    column?: number;
    fromLink?: boolean;
    hash?: string;
    path: string;
    line: number;
  } | null>(null);
  const [preview, setPreview] = React.useState('');
  const [website, setWebsite] = React.useState<URL>();
  const [binary, setBinary] = React.useState('');
  const [fileNote, setFileNote] = React.useState('');
  const fileRequest = React.useRef(0);
  const openChatFile = React.useCallback(
    (raw: string, hash = '') => {
      const { path, line, column } = sourceLocation(raw);
      const request = ++fileRequest.current;
      const show = (target: string) => {
        if (request !== fileRequest.current) return;
        setFileNote('');
        setTrayOpen(false);
        if (imageMime(target)) {
          setPreview(target);
          return;
        }
        if (
          /\.(?:pdf|svg|avif|mp4|webm|mov|wav|mp3|zip|gz|docx?|xlsx?|pptx?|bin)$/i.test(
            target,
          )
        ) {
          setBinary(target);
          return;
        }
        setFile({
          path: target,
          line: line ?? 1,
          column,
          fromLink: line === undefined,
          hash,
        });
      };
      if (!resolveFiles || !isInside(path, snap.cwd)) {
        show(path);
        return;
      }
      setFileNote('Opening file…');
      void pageRelay()
        .call(
          computerId,
          'resolveChatFile',
          { sessionId, payload: { path } },
          z.object({ path: z.string() }),
        )
        .then((result) => {
          show(result.path);
        })
        .catch((e: unknown) => {
          if (request === fileRequest.current)
            setFileNote(e instanceof Error ? e.message : String(e));
        });
    },
    [computerId, sessionId, resolveFiles, snap.cwd],
  );
  const aiComments = useAiComments(aiApi, {
    open: trayOpen || file !== null,
    turnEnds,
  });
  const sheetOpening = React.useRef(false);
  const openSendSheet = (): void => {
    const scan = aiComments.scan;
    if (scan === null || sheetOpening.current) return;
    sheetOpening.current = true;
    // The session's folder is in its snapshot; if that is empty, take it from the host's
    // own message for these comments.
    const known = snap.cwd;
    void (
      known !== ''
        ? Promise.resolve(known)
        : inferSessionCwd(pageRelay(), computerId, sessionId, scan.comments)
    )
      .then((cwd) => {
        const popup = router.openPopup(
          <AiSendSheet
            scan={scan}
            sessionId={sessionId}
            cwd={cwd}
            phone
            sessions={[]}
            onClose={() => {
              sheetOpening.current = false;
              popup.hide();
            }}
            onPut={(_target, text) => {
              setTrayOpen(false);
              appendComposer(sessionId, text);
            }}
          />,
          { mode: 'transient' },
        );
      })
      .catch(() => {
        sheetOpening.current = false;
      });
  };

  React.useEffect(() => {
    if (pendingRestored === null || tab !== 'chat') return;
    setPendingRestored(null);
    prefillRestored(sessionId, pendingRestored);
  }, [pendingRestored, tab, sessionId]);

  React.useEffect(() => {
    if (pendingPrefill === null || tab !== 'chat') return;
    setPendingPrefill(null);
    prefillComposer(sessionId, pendingPrefill);
  }, [pendingPrefill, tab, sessionId]);

  // A fork's "What should the fork try?" (ruling 8), sent once its proxy attaches. Taken
  // before sending, so a reload or a second attach never sends it again; a failed send
  // lands in the composer instead (after anything typed there meanwhile), with why.
  const [unsent, setUnsent] = React.useState<string | null>(null);
  const [sendNote, setSendNote] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (handle === null) return;
    const t = takeSend(sessionId);
    if (t === null || t.trim() === '') return;
    handle.send(t).catch((e: unknown) => {
      console.warn('remote: sending the fork prompt failed', e);
      setUnsent(t);
      setSendNote(e instanceof Error ? e.message : String(e));
    });
  }, [handle, sessionId]);
  React.useEffect(() => {
    if (unsent === null || tab !== 'chat' || handle === null) return;
    setUnsent(null);
    appendComposer(sessionId, unsent);
  }, [unsent, tab, handle, sessionId]);

  const select = (k: PhoneTab): void => {
    if (k === 'code') setCodeOpened(true);
    if (k === 'changes') setChangesTick((n) => n + 1);
    if (k !== 'changes') setScopeTurn(undefined);
    setTab(k);
  };
  const toChat = (text: string): void => {
    setPendingPrefill(text);
    setScopeTurn(undefined);
    setTab('chat');
  };

  const askUndo = (turn: number): void => {
    if (handle === null) return;
    openUndoConfirm(router, handle, sessionId, turn);
  };

  const openMenu = (): void => {
    const popup = router.openPopup(
      <PhoneSessionMenu
        onComments={() => {
          popup.hide();
          select('chat');
          setTrayOpen(true);
        }}
        target={{ computerId, sessionId, harness: snap.harness }}
        turnActions={
          handle && (
            <SessionTurnActions
              phone
              snap={snap}
              onClose={() => {
                popup.hide();
              }}
              onUndo={askUndo}
              {...(onFork ? { onFork } : {})}
            />
          )
        }
        handle={handle}
        running={running}
        {...(onRename !== undefined
          ? {
              onRename: () => {
                popup.hide();
                onRename();
              },
            }
          : {})}
        onClose={() => {
          popup.hide();
        }}
        onRestored={(r) => {
          popup.hide();
          setTab('chat');
          setPendingRestored(r);
        }}
      />,
      { mode: 'transient' },
    );
  };

  return (
    <>
      <div
        onClickCapture={(e) => {
          if (!(e.target instanceof Element)) return;
          const a = e.target.closest('a[href]');
          if (!a) return;
          const url = loopbackUrl(a.getAttribute('href') ?? '');
          if (!url) return;
          e.preventDefault();
          e.stopPropagation();
          setWebsite(url);
        }}
        style={{
          ...pads,
          position: 'relative',
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {website && (
          <PhoneWebsite
            url={website}
            computerId={computerId}
            sessionId={sessionId}
            computerName={computerName}
            close={() => {
              setWebsite(undefined);
            }}
            ask={askAboutPreview}
          />
        )}
        {binary && (
          <PhoneBinary
            key={binary}
            path={binary}
            computerId={computerId}
            sessionId={sessionId}
            computerName={computerName}
            close={() => {
              setBinary('');
            }}
            ask={askAboutPreview}
          />
        )}
        {previousTitle && <ReturnToSession title={previousTitle} />}
        {error}
        {tab === 'chat' && (
          <PresentationHost
            snap={snap}
            key={snap.sessionId}
            remote={{
              computerId,
              sessionId,
              open: openChatFile,
              resolve: resolveFiles,
            }}
          >
            <AiTray
              scan={aiComments.scan}
              scanError={aiComments.error}
              api={aiApi}
              items={snap.items}
              cwd={snap.cwd}
              open={trayOpen}
              onToggle={() => {
                setTrayOpen((o) => !o);
              }}
              onOpenFile={(path, line) => {
                setTrayOpen(false);
                setFile({ path, line });
              }}
              onSend={openSendSheet}
              onChanged={() => {
                aiComments.refresh();
              }}
            />
            <div
              style={{
                flex: 1,
                minHeight: 0,
                display: 'flex',
                padding: '0 14px',
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <ImageHost.Provider value={{ computerId, sessionId }}>
                  <PagedChat
                    hasComposer={handle !== null || startAndSend !== undefined}
                    handle={handle}
                    savedReader={(id) =>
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
                      )
                    }
                    onOpenAgentItem={openAgent}
                    earlier={earlier}
                    savedPages={savedPages}
                    outgoing={outgoing}
                    snap={snap}
                    ai={{
                      scan: aiComments.scan,
                      onOpenFile: (path, line) => {
                        setTrayOpen(false);
                        setFile({ path, line });
                      },
                    }}
                    onAnswer={async (id, d) => {
                      if (handle === null) return { ok: false };
                      return handle.answer(id, d);
                    }}
                    onReview={(turn) => {
                      setScopeTurn(turn);
                      setChangesTick((n) => n + 1);
                      setTab('changes');
                    }}
                    {...(onFork !== undefined ? { onFork } : {})}
                  />
                </ImageHost.Provider>
              </div>
            </div>
            <ChatDock>
              {handle && activeAgents.length > 0 && !keyboard.showing && (
                <RunningAgentsStrip
                  agents={activeAgents}
                  onOpen={openActive}
                  inset={14}
                />
              )}
              {current && (
                <PhoneAgent
                  key={current.id}
                  fallback={current}
                  open={openAgent}
                  computerId={computerId}
                  snap={snap}
                  handle={handle}
                  close={() => {
                    setAgents((prev) => prev.slice(0, -1));
                  }}
                />
              )}
              {fileNote && <Note id="phone-file-note">{fileNote}</Note>}
              {sendNote !== null && (
                <div style={{ padding: '0 14px 8px' }}>
                  <Note id="phone-send-note" tone="del">
                    {sendNote}
                  </Note>
                </div>
              )}

              {(handle !== null || startAndSend) && (
                <Composer
                  attachPreview={attachPreview}
                  onPauseLink={onPauseLink}
                  onOpenAgent={(id) => {
                    const card = [
                      ...snap.items,
                      ...(snap.nestedAgents ?? []),
                    ].find((a) => a.id === id && a.kind === 'subagent');
                    if (card?.kind === 'subagent') openAgent(card);
                  }}
                  updates={updates}
                  computerId={computerId}
                  {...(startAndSend ? { startAndSend } : {})}
                  sessionId={sessionId}
                  snap={snap}
                  handle={handle}
                  inset={14}
                  onSent={() => {
                    setSendNote(null);
                  }}
                />
              )}
            </ChatDock>
          </PresentationHost>
        )}
        {preview && (
          <Modal
            title={preview.split('/').pop() ?? 'Preview'}
            width={760}
            onClose={() => {
              setPreview('');
            }}
            data-id="chat-preview"
          >
            <ImageHost.Provider value={{ computerId, sessionId }}>
              <GeneratedImage key={preview} path={preview} preview />
            </ImageHost.Provider>
          </Modal>
        )}
        {file !== null && (
          // The Code tab is read-only; this view is where an @ai comment is added.
          <RemoteFileContext.Provider value={openChatFile}>
            <ImageHost.Provider value={{ computerId, sessionId }}>
              <PhoneFileView
                key={file.path + ':' + String(file.line)}
                preview={file.fromLink}
                hash={file.hash ?? ''}
                column={file.column}
                computerId={computerId}
                sessionId={sessionId}
                api={aiApi}
                path={file.path}
                line={file.line}
                scan={aiComments.scan}
                cwd={snap.cwd}
                onClose={() => {
                  setFile(null);
                }}
                onChanged={() => {
                  aiComments.refresh();
                }}
                onAskInChat={askAboutPreview}
              />
            </ImageHost.Provider>
          </RemoteFileContext.Provider>
        )}
        {tab === 'changes' && (
          <Button
            data-id="phone-back-to-code"
            variant="ghost"
            onClick={() => {
              select('code');
            }}
          >
            Back to Code
          </Button>
        )}
        {tab === 'changes' &&
          (reposError !== null ? (
            <div style={{ padding: 16 }}>
              <Note id="phone-changes-error" tone="del">
                {reposError}
              </Note>
            </div>
          ) : (
            <ChangesView
              sessionId={sessionId}
              source={changesSource}
              // One repo: diffs and commits run at its root, which the computer accepts.
              cwd={repos?.kind === 'single' ? repos.root : cwd}
              repos={repos}
              running={running}
              onPrefill={toChat}
              {...(scopeTurn !== undefined ? { scopeTurn } : {})}
              written={written}
              work={work}
              agent={harnessLabel(snap.harness)}
              onAskClaudeToCommit={toChat}
            />
          ))}
        {/* Mounted from the first visit and hidden after, so the open file and scroll survive. */}
        {(codeOpened || tab === 'code') && (
          <div
            data-id="phone-code-tab"
            style={{
              display: tab === 'code' ? 'flex' : 'none',
              flex: 1,
              minHeight: 0,
              flexDirection: 'column',
            }}
          >
            {reposError ? (
              <Note id="phone-code-error" tone="del">
                {reposError}
              </Note>
            ) : (
              <SessionCode
                computerId={computerId}
                reviewSource={reviewSource}
                repos={repos}
                sessionId={sessionId}
                running={running}
                written={written}
                refresh={turnEnds * 1000 + changesTick}
                onRefresh={() => {
                  setChangesTick((n) => n + 1);
                }}
                cwd={cwd}
                assets={assets}
                work={work}
                compact
                active={tab === 'code'}
                files={fileSource}
                readOnly
                // Like the desktop: the question goes into the composer for the user to
                // review and send. Nothing reaches Claude unseen.
                onAsk={toChat}
              />
            )}
          </div>
        )}
      </div>
      {!keyboard.showing && (
        <>
          <PhoneBar
            tab={tab}
            select={select}
            openSessions={openSessions}
            openMenu={openMenu}
          />
          {details}
        </>
      )}
    </>
  );
}

function Session({
  agentId,
  onPauseLink,
  computerId,
  sessionId,
  fromUpdate,
}: {
  onPauseLink: () => void;
  fromUpdate: string | undefined;
  agentId: string | undefined;
  computerId: string;
  sessionId: string;
}): React.ReactElement {
  const router = useRouter();
  const routerRef = useRouterRef();
  const [info, setInfo] = React.useState<Info>({ kind: 'loading' });
  const [requestedAgent, requestAgent] = React.useState(
    agentId ? { id: agentId } : undefined,
  );
  const [sessionRows, setSessionRows] = React.useState<RemoteSessionRow[]>([]);
  const [starting, setStarting] = React.useState(false);
  const [upgrade, showUpgrade] = React.useState<
    UpgradeWait & { token: string }
  >();
  const waiting = React.useRef<AbortController | null>(null);
  React.useEffect(
    () => () => {
      waiting.current?.abort();
    },
    [],
  );
  const [startError, setStartError] = React.useState<string | null>(null);

  const load = React.useCallback(() => {
    listRemoteSessions(pageRelay(), computerId, { include: sessionId })
      .then((r) => {
        setSessionRows(r.sessions);
        const row = r.sessions.find((s) => s.sessionId === sessionId);
        setInfo(
          row === undefined
            ? { kind: 'missing', computerName: r.computer.name }
            : {
                kind: 'ready',
                computerName: r.computer.name,
                row,
                history: r.computer.history === true,
              },
        );
      })
      .catch((e: unknown) => {
        setInfo({
          kind: 'error',
          message: e instanceof Error ? e.message : String(e),
        });
      });
  }, [computerId, sessionId]);

  // Inside desktop Studio on the computer that runs it, use the local session
  // page. The phone apps have no local task to ask.
  React.useEffect(() => {
    if (!isDesktopShell(nativePlatform())) {
      load();
      return undefined;
    }
    // An object, so control-flow analysis does not freeze the flag across awaits.
    const st = { alive: true };
    (async () => {
      // Never starts or restarts the index task: a link from a URL only redirects
      // when this computer's running task says the id is ours.
      const me = await thisComputerIfRunning();
      if (me?.id !== computerId) return false;
      const row = (await listSessionRowsFromTask([])).find(
        (r) => r.sessionId === sessionId,
      );
      if (row === undefined || !st.alive) return false;
      routerRef.current.replace('s/:sessionId', {
        sessionId,
        cwd: row.cwd,
        ...(row.harness === 'codex' ? { h: 'codex' } : {}),
      });
      return true;
    })()
      .catch(() => false)
      .then((redirected) => {
        if (st.alive && !redirected) load();
      })
      .catch(() => undefined);
    return () => {
      st.alive = false;
    };
  }, [computerId, sessionId, load, routerRef]);

  /** Show a name or star at once on this page. */
  const patchRow = React.useCallback((p: Partial<RemoteSessionRow>): void => {
    setInfo((i) =>
      i.kind === 'ready' ? { ...i, row: { ...i.row, ...p } } : i,
    );
  }, []);
  // A session can start elsewhere while the phone reads its transcript.
  // A list that lags must never close an already attached session.
  const ready = info.kind === 'ready';
  const stopped = ready && info.row.status === 'not_running';
  const edits = React.useRef(0);
  React.useEffect(() => {
    if (!ready) return undefined;
    let disposed = false;
    let loading = false;
    const refresh = () => {
      if (disposed || loading) return;
      if (document.visibilityState !== 'visible') return;
      loading = true;
      const at = edits.current;
      listRemoteSessions(pageRelay(), computerId, { include: sessionId })
        .then((r) => {
          if (disposed) return;
          setSessionRows(r.sessions);
          const row = r.sessions.find((s) => s.sessionId === sessionId);
          if (row !== undefined && at === edits.current)
            patchRow({
              title: row.title,
              favorite: row.favorite,
              ...(stopped && row.status !== 'not_running'
                ? { status: row.status }
                : {}),
            });
        })
        .catch(() => undefined) // offline: the page says so itself
        .finally(() => {
          loading = false;
        });
    };
    // A stopped transcript has no live event stream. Recheck on wake so a
    // desktop turn and its queue become visible without another navigation.
    const t = setInterval(refresh, ROW_REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      clearInterval(t);
    };
  }, [ready, computerId, sessionId, patchRow, stopped]);

  const live = info.kind === 'ready' && info.row.status !== 'not_running';
  const supportsHistory = info.kind === 'ready' && info.history === true;
  const saved = useSavedHistory(
    computerId,
    sessionId,
    supportsHistory && !live,
  );
  const view = useLiveSession(computerId, sessionId, live, saved.page?.snap);
  const snap = view.snap ?? saved.page?.snap ?? null;
  const handle = view.snap ? view.handle : null;

  // A new Codex session can open under the page id its computer gave it before Codex
  // named the thread; the snapshot names the real id, so move the URL there.
  const realId = snap?.harness === 'codex' ? snap.sessionId : undefined;
  React.useEffect(() => {
    if (realId === undefined || realId === sessionId) return;
    if (!SessionIdSchema.safeParse(realId).success) {
      console.error('remote: Codex reported an unusable session id', realId);
      return;
    }
    routerRef.current.replace(':computerId/:sessionId', {
      computerId,
      sessionId: realId,
    });
  }, [realId, sessionId, computerId, routerRef]);

  // Forks work whether or not the session is running: a finished fork's proxy stops
  // itself, and the push for it lands here.
  const forksApi = React.useMemo(
    () => phoneForksApi(pageRelay(), computerId),
    [computerId],
  );
  const harness =
    snap?.harness ??
    (info.kind === 'ready' ? (info.row.harness ?? 'claude') : 'claude');
  const forksView = useForksFrom(
    forksApi,
    sessionId,
    info.kind === 'ready' && forkableHarness(harness),
  );
  const { refresh: refreshForks } = forksView;

  // A fork looked at here is not announced again (Home's row, the push).
  const isFork = forksView.all.some((r) => r.forkId === sessionId);
  const turnEnds = (snap?.items ?? []).filter(
    (i) => i.kind === 'turnEnd',
  ).length;
  React.useEffect(() => {
    if (!isFork) return undefined;
    return watchSeen({
      ids: [sessionId],
      looking: documentLooking,
      // A turn end shows up in the snapshot, which starts this again.
      turnEnds: () => Promise.resolve(new Map()),
      mark: (id, at) => {
        forksApi.markSeen(id, at);
      },
    });
  }, [isFork, turnEnds, forksApi, sessionId]);

  const markRead = React.useCallback(
    async (marks: { sessionId: string; at: number }[]) => {
      await markRemoteSessionsSeen(computerId, pageRelay(), marks);
      const times = new Map(marks.map((m) => [m.sessionId, m.at]));
      setSessionRows((rows) =>
        rows.map((row) => {
          if (
            row.unreadAt === undefined ||
            (times.get(row.sessionId) ?? -1) < row.unreadAt
          )
            return row;
          return { ...row, unreadAt: undefined };
        }),
      );
    },
    [computerId],
  );
  const unreadAt = sessionRows.find((r) => r.sessionId === sessionId)?.unreadAt;
  const displayed = snap !== null;
  React.useEffect(() => {
    if (!displayed || unreadAt === undefined) return;
    const read = () => {
      if (documentLooking.now())
        void markRead([{ sessionId, at: unreadAt }]).catch(() => undefined);
    };
    read();
    return documentLooking.subscribe(read);
  }, [displayed, sessionId, unreadAt, markRead]);

  const openSession = (id: string): void => {
    router.push(':computerId/:sessionId', { computerId, sessionId: id });
  };
  const openForkTarget = (t: FamilyTarget): void => {
    if (t !== 'root') openSession(t.forkId);
    else if (forksView.root !== null) openSession(forksView.root.sessionId);
  };
  const compareForkTarget = (t: FamilyTarget): void => {
    if (t === 'root' && forksView.root === null) return;
    // The original against this fork, or a fork against the session it came from.
    const [a, b] =
      t === 'root'
        ? [forksView.root?.sessionId ?? '', sessionId]
        : [
            sourceSide(t, forksView.all, { sessionId, cwd: '' }).sessionId,
            t.forkId,
          ];
    router.push(':computerId/compare/:a/:b', { computerId, a, b });
  };
  const forksPill = (
    <ForksPill
      forks={forksView.forks}
      root={forksView.root}
      live={forksView.live}
      unseenDone={forksView.unseenDone}
      omitted={forksView.omitted}
      onOpen={openForkTarget}
      onCompare={compareForkTarget}
      touch
    />
  );
  const rowTitle = info.kind === 'ready' ? info.row.title : '';
  const openFork = (turn: number, defaultText = ''): void => {
    const pop = router.openPopup(
      <ForkPopup
        turn={turn}
        defaultText={defaultText}
        defaultTitle={`${rowTitle} (fork)`}
        onClose={() => {
          pop.hide();
        }}
        onFork={async (text, title) => {
          const r = await forksApi
            .create({ harness, sessionId, cwd: '', turn, title })
            // Also after a lost reply: the fork may be there.
            .finally(refreshForks);
          if (!r.ok) throw new Error(r.error);
          const { forkId } = r.record;
          if (text !== '') stashSend(forkId, text);
          // Its page needs a running session. When the start fails, the page says it is
          // not running and offers Resume, and the message waits for that.
          await startRemoteSession(pageRelay(), computerId, forkId).catch(
            (e: unknown) => {
              console.warn('remote: starting the fork failed', e);
            },
          );
          pop.hide();
          openSession(forkId);
        }}
      />,
      { mode: 'transient' },
    );
  };

  const openSessions = () => {
    const pop = router.openPopup(
      <SessionPicker
        snap={snap}
        computerId={computerId}
        sessionId={sessionId}
        initial={sessionRows}
        onFavorite={async (id, on) => {
          edits.current++;
          try {
            await setRemoteFavorite(pageRelay(), computerId, id, on);
            if (id === sessionId) patchRow({ favorite: on });
            setSessionRows((list) =>
              list.map((row) =>
                row.sessionId === id ? { ...row, favorite: on } : row,
              ),
            );
          } finally {
            edits.current++;
          }
        }}
        onClose={() => {
          pop.hide();
        }}
        onOpen={(id, agent) => {
          if (!agent) {
            openSession(id);
            return;
          }
          if (id === sessionId) {
            requestAgent({ id: agent });
            return;
          }
          router.push(':computerId/:sessionId', {
            computerId,
            sessionId: id,
            agent,
          });
        }}
      />,
      { mode: 'transient' },
    );
  };
  if (info.kind === 'loading' || info.kind === 'error') {
    return (
      <OpeningSession
        openSessions={openSessions}
        details={
          <SessionInfo
            footer
            title={
              info.kind === 'loading'
                ? 'Opening session…'
                : 'Session unavailable'
            }
            sub={computerId}
          />
        }
      >
        {info.kind === 'loading' ? (
          <Note id="remote-session-loading">Connecting to your computer…</Note>
        ) : (
          <>
            <Note id="remote-session-error" tone="del">
              {info.message}
            </Note>
            <Button
              data-id="remote-session-retry"
              variant="secondary"
              style={{ minHeight: 44, borderRadius: 22 }}
              onClick={() => {
                setInfo({ kind: 'loading' });
                load();
              }}
            >
              Try again
            </Button>
          </>
        )}
      </OpeningSession>
    );
  }
  if (info.kind === 'missing') {
    return (
      <OpeningSession
        openSessions={openSessions}
        loading={false}
        details={
          <SessionInfo
            footer
            title="Session not found"
            sub={info.computerName}
          />
        }
      >
        <div style={{ padding: 16 }}>
          <Note id="remote-session-missing">
            This session is not on {info.computerName}. It may have been
            deleted.
          </Note>
        </div>
      </OpeningSession>
    );
  }

  const { row, computerName } = info;
  const agent = harnessLabel(snap?.harness ?? row.harness ?? 'claude');
  // Codex is named on the phone; Claude, the default, is not.
  const sub =
    agent === 'Codex'
      ? `${row.repo} · Codex · ${computerName}`
      : `${row.repo} · ${computerName}`;
  const favorite = row.favorite;
  const setFavorite = (on: boolean): void => {
    edits.current++;
    patchRow({ favorite: on });
    setRemoteFavorite(pageRelay(), computerId, row.sessionId, on)
      .catch((e: unknown) => {
        console.warn('remote: saving a favorite failed', e);
        patchRow({ favorite: !on });
      })
      .finally(() => {
        edits.current++;
      });
  };
  const star =
    favorite !== undefined ? (
      <FavoriteStar
        sessionId={row.sessionId}
        on={favorite}
        size={44}
        onToggle={() => {
          setFavorite(!favorite);
        }}
      />
    ) : undefined;
  const rename = (): void => {
    openRename(routerRef.current, row.title, async (name) => {
      const title = await renameRemoteSession(
        pageRelay(),
        computerId,
        row.sessionId,
        name,
      );
      edits.current++;
      patchRow({ title });
    });
  };
  const details = (
    <SessionInfo
      title={row.title}
      sub={sub}
      star={star}
      status={statusOf(view.snap, row)}
      footer
    >
      {forksPill}
    </SessionInfo>
  );
  const resume = async () => {
    if (waiting.current) throw new Error('Already opening this session.');
    const controller = new AbortController();
    waiting.current = controller;
    try {
      await startRemoteSession(pageRelay(), computerId, sessionId, {
        signal: controller.signal,
        show: showUpgrade,
      });
      patchRow({ status: 'idle' });
    } finally {
      waiting.current = null;
      showUpgrade(undefined);
    }
  };
  const upgradeModal = upgrade && (
    <Modal
      data-id="phone-upgrade"
      title="Session update"
      width={440}
      onClose={() => {
        waiting.current?.abort(new Error('Stopped waiting.'));
      }}
    >
      <UpgradeNotice key={upgrade.token} state={upgrade} />
    </Modal>
  );
  if (!live && supportsHistory && !snap && !saved.error)
    return (
      <OpeningSession openSessions={openSessions} details={details}>
        <Note id="remote-history-loading">Loading conversation…</Note>
      </OpeningSession>
    );
  if (!live && !snap) {
    return (
      <OpeningSession
        openSessions={openSessions}
        loading={starting}
        details={details}
      >
        <div
          style={{
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <Note id="remote-session-stopped">
            {saved.error ??
              agent +
                ' is not running on ' +
                computerName +
                '. Resume it to chat.'}
          </Note>
          <Button
            data-id="remote-session-resume"
            variant="primary"
            disabled={starting}
            style={{
              minHeight: 44,
              borderRadius: 22,
              alignSelf: 'flex-start',
              background: v('accent'),
              color: v('accentText'),
            }}
            onClick={() => {
              setStarting(true);
              setStartError(null);
              resume()
                .catch((e: unknown) => {
                  setStartError(e instanceof Error ? e.message : String(e));
                })
                .finally(() => {
                  setStarting(false);
                });
            }}
          >
            {starting ? 'Starting...' : 'Resume here'}
          </Button>
          {upgradeModal}
          {startError !== null && (
            <Note id="remote-session-start-error" tone="del">
              {startError}
            </Note>
          )}
        </div>
      </OpeningSession>
    );
  }
  const error = view.error !== undefined && (
    <div
      style={{
        padding: '12px 16px',
        pointerEvents: 'auto',
        background: v('bg'),
      }}
    >
      <Note id="remote-session-error" tone="del">
        {view.error}
      </Note>
      <Button
        data-id="remote-session-retry"
        variant="secondary"
        style={{ minHeight: 44 }}
        onClick={view.retry}
      >
        Reconnect
      </Button>
    </div>
  );
  if (!snap)
    return (
      <OpeningSession openSessions={openSessions} details={details}>
        {view.error === undefined ? (
          <Note id="remote-session-loading">
            {view.notice ?? 'Opening session…'}
          </Note>
        ) : (
          error
        )}
      </OpeningSession>
    );
  return (
    <>
      <LiveTabs
        computerName={computerName}
        requestedAgent={requestedAgent}
        onPauseLink={onPauseLink}
        details={details}
        previousTitle={
          fromUpdate
            ? (sessionRows.find((r) => r.sessionId === fromUpdate)?.title ??
              'previous session')
            : undefined
        }
        updates={
          <SessionUpdates
            rows={sessionRows.filter(
              (r) =>
                r.sessionId !== sessionId && r.sessionId !== snap.sessionId,
            )}
            markRead={markRead}
            onOpen={(id) => {
              router.push(':computerId/:sessionId', {
                computerId,
                sessionId: id,
                fromUpdate: sessionId,
              });
            }}
          />
        }
        resolveFiles={supportsHistory}
        {...(!view.snap && saved.page
          ? {
              startAndSend: (text: string) =>
                view.track(text, async () => {
                  if (!live) await resume();
                  await sendRemoteMessage(
                    pageRelay(),
                    computerId,
                    sessionId,
                    text,
                  );
                }),
              savedPages: saved.page.before > 0 ? saved : undefined,
              earlier: saved.page.before > 0 && (
                <>
                  <Button
                    variant="ghost"
                    data-id="history-earlier"
                    disabled={saved.busy}
                    onClick={saved.more}
                  >
                    {saved.busy ? 'Loading…' : 'Load earlier messages'}
                  </Button>
                  {saved.error && <Note id="history-error">{saved.error}</Note>}
                </>
              ),
            }
          : {})}
        openSessions={openSessions}
        outgoing={view.outgoing}
        computerId={computerId}
        sessionId={sessionId}
        snap={snap}
        handle={handle}
        // A computer too old for forks never answers the list: no Fork there.
        {...(forksView.loaded ? { onFork: openFork } : {})}
        error={
          <>
            {upgradeModal}
            {error}
          </>
        }
        {...(favorite !== undefined ? { onRename: rename } : {})}
      />
    </>
  );
}

export default function RemoteSessionPage(
  props: Record<string, unknown>,
): React.ReactElement {
  const parsed = ParamsSchema.safeParse(props);
  const [paused, pause] = React.useState(false);
  React.useEffect(() => {
    if (!paused) return;
    const timer = window.setTimeout(() => {
      pause(false);
    }, RECONNECT_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [paused]);
  return (
    <PhoneShell id="remote-session">
      {paused ? (
        <div style={{ padding: 16 }}>
          <Note id="link-paused">
            This phone session is paused. Leave other phone sessions on this
            computer closed. We’ll reconnect in 6½ minutes. Your message will
            not be sent automatically.
          </Note>
          <Button
            data-id="resume-desktop-link"
            onClick={() => {
              pause(false);
            }}
          >
            Reconnect now
          </Button>
        </div>
      ) : parsed.success ? (
        <Session
          onPauseLink={() => {
            pause(true);
          }}
          agentId={parsed.data.agent}
          fromUpdate={parsed.data.fromUpdate}
          key={`${parsed.data.computerId}/${parsed.data.sessionId}`}
          computerId={parsed.data.computerId}
          sessionId={parsed.data.sessionId}
        />
      ) : (
        <>
          <SessionInfo title="Not a session link" sub="" />
          <div style={{ padding: 16 }}>
            <Note id="remote-session-bad-link">
              This link does not name a computer and a session. Go back to your
              computers.
            </Note>
          </div>
        </>
      )}
    </PhoneShell>
  );
}
