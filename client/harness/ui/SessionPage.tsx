import { PresentationHost } from './PresentationHost';
import { SessionLoading } from './SessionLoading';
import { ActivitySpinner } from '../../ActivitySpinner';
import type { UpgradeWait } from '../proxy/upgradeWait';
import { ChatDock } from './ChatDock';
import type { SessionRow } from '../../../shared/harness/types';
import { agentRow } from '../proxy/agentActivity';
// The session page: composes header, chat, composer and the Code / Changes tabs.
// Route params are parsed with zod. Every session opens through its proxy task
// (started, or reused when it already runs), resuming whenever a transcript exists;
// that includes sessions started outside ugly-code (a terminal, an IDE).
import React from 'react';
import { repoName } from '../../../shared/harness/paths';
import { titleFromUserTexts } from '../../../shared/harness/title';
import {
  harnessFromQuery,
  harnessLabel,
  harnessQuery,
} from '../../../shared/harness/harnessRoute';
import type { HarnessKind } from '../../../shared/harness/types';
import { Button, Overlay } from 'ugly-app/client';
import { z } from 'zod';
import { useBarHeight } from './useBarHeight';
import { RepositoryView } from './RepositoryView';
import { LocalFilesContext } from './localFiles';
import { Link, useRouter } from '../../router';
import {
  createFork,
  listSessionRowsFromTask,
  renameSessionViaTask,
  deleteSessionViaTask,
} from '../index/indexClient';
import { forkableHarness } from '../forks/forkers';
import { liveProxyStatuses } from '../proxy/proxyClient';
import { useOpenSessionFiles } from './AssetsRail';
import { openRename } from './RenamePopup';
import {
  refreshSessionList,
  sessionRowsSnapshot,
  useListedTitle,
  useListedStatus,
} from './useSessionList';
import { PagedChat } from './PagedChat';
import { ChangesView } from './ChangesView';
import { SessionCode } from './SessionCode';
import { desktopAiApi } from './aiCommentsApi';
import { useAiComments } from './useAiComments';
import { noteAiCommentViaTask } from '../index/indexClient';
import { Composer } from './Composer';
import { LocalSessionUpdates, ReturnToSession } from './SessionUpdates';
import { ForkPopup } from './ForkPopup';
import type { FamilyTarget } from './ForksPill';
import { memberCwd, sourceSide, useForks, type FamilySide } from './useForks';
import { openInTerminal } from './openInTerminal';
import { SessionHeader, UsageBadge, type SessionTab } from './SessionHeader';
import {
  resolveSession,
  shouldResume,
  type ResolvedSession,
} from './sessionMode';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';
import { openUndoConfirm, prefillRestored } from './undoFlow';
import { useFavorites } from './useFavorites';
import { useMediaTools } from './useMediaTools';
import { nextSessionAfterDelete, panelOrder } from './sessionMarks';
import { readPanelLayout } from './panelLayout';
import { PANEL_WIDTH, SessionPanel } from './SessionPanel';
import { sessionUrl, openNewSessionInNewTab } from './sessionUrl';
import { withSessionWork } from './sessionWorkModel';
import { useSessionWork } from './useSessionWork';
import { readSessionWork } from '../index/indexClient';
import { sessionRunningAgents, shownSubagent } from './subagentModel';
import { RunningAgentsStrip } from './RunningAgents';
import { SubagentView } from './SubagentView';
import {
  readPanelOpen,
  SessionFrameContext,
  useMediaQuery,
  writePanelOpen,
  type SessionFrame,
} from './sessionFrame';
import { useMarkSeenWhileLooking } from './useSeen';
import { useSessionAssets } from './useSessionAssets';
import { generatedAbsolutePaths } from './assetSpendModel';
import { useSessionRepos } from './useSessionRepos';
import { markRepoAssets } from '../assets/sessionAssets';
import {
  appendComposer,
  hasHandoff,
  prefillComposer,
  stashDraft,
  stashSend,
  takeDraft,
  takeSend,
  useProxySession,
} from './useProxySession';
import { AiTray } from './AiTray';
import { AiSendSheet, type AiTarget } from './AiSendSheet';
import { NewSessionPopup } from './NewSessionPopup';
import { sessionIdFromNew } from '../proxy/proxyClient';
import {
  sessionWrittenPaths,
  turnWritePaths,
} from '../../../shared/harness/turnWrites';

import { SubagentToolId } from '../../../shared/harness/schemas';

const ParamsSchema = z.object({
  sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  cwd: z
    .string()
    .min(1)
    .refine((s) => !s.includes('\0')),
  fromUpdate: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,80}$/)
    .optional()
    .catch(undefined),
  new: z.string().optional(),
  tab: z.enum(['chat', 'code', 'changes']).optional(),
  /** A sub-agent's read-only history (its Agent tool_use id). */
  agent: SubagentToolId.optional().catch(undefined),
  /** 'codex' for a Codex session; anything else is Claude (harnessFromQuery). */
  h: z.string().optional(),
});

/** Match the composer and transcript gutters, down to 8px in a 200px pane. */
const CHAT_INSET = 'clamp(8px, 10% - 12px, 32px)';
const MIN_CHAT_WIDTH = 200;
const DESKTOP_QUERY = `(min-width: ${PANEL_WIDTH + MIN_CHAT_WIDTH}px)`;

// Which sub-agent view this tab pushed onto history, so its Back can pop it (a view
// opened from a link or a reload has nothing to pop and replaces instead).
const AGENT_PUSHED_KEY = 'harness.agentPushed';
function markAgentPushed(id: string): void {
  try {
    sessionStorage.setItem(AGENT_PUSHED_KEY, id);
  } catch {
    // storage blocked: Back replaces instead
  }
}
function takeAgentPushed(id: string): boolean {
  try {
    const hit = sessionStorage.getItem(AGENT_PUSHED_KEY) === id;
    sessionStorage.removeItem(AGENT_PUSHED_KEY);
    return hit;
  } catch {
    return false;
  }
}

/**
 * The page beside the side panel. Theme comes from the Frame around it. Each
 * surface (side panel and main column) paints its own
 * background up into the safe-area insets and pads only its content, so no strip
 * of bare page colour shows at the top or bottom edge.
 */
function Shell({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  const frame = React.useContext(SessionFrameContext);
  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
      }}
    >
      <div
        data-id="session-page"
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          boxSizing: 'border-box',
          marginTop: 'var(--safe-area-inset-top)',
          marginBottom: 'var(--safe-area-inset-bottom)',
          marginLeft:
            frame?.panelOpen === true ? 0 : 'var(--safe-area-inset-left)',
          marginRight: 'var(--safe-area-inset-right)',
        }}
      >
        {children}
      </div>
    </div>
  );
}

type Selection = z.infer<typeof ParamsSchema>;

/**
 * Theme, safe area and, on desktop widths, the session list on the left. It sits
 * outside the per-session state, so switching sessions keeps the list (and its
 * search and scroll) in place.
 */
export function Frame({
  pendingRow,
  currentAgent,
  returnToParent,
  repository,
  selectRepository,
  select,
  sessionId,
  at,
  children,
}: {
  currentAgent?: string | undefined;
  returnToParent?: (() => void) | undefined;
  selectRepository?: ((path: string) => void) | undefined;
  repository?: string;
  pendingRow?: SessionRow | undefined;
  select: (next: Selection) => void;
  sessionId: string | null;
  /** The open session's folder and agent: where New session starts. */
  at?: { cwd: string; harness: HarnessKind };
  children: React.ReactNode;
}): React.ReactElement {
  const mode = useHarnessMode();
  const router = useRouter();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [open, setOpen] = React.useState(readPanelOpen);
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  React.useEffect(() => {
    if (desktop) setDrawerOpen(false);
  }, [desktop]);
  const favorites = useFavorites();
  const panelRows = React.useRef<readonly SessionRow[] | null>(null);
  const tabRef = React.useRef<SessionTab>('chat');
  const togglePanel = React.useCallback(() => {
    if (!desktop) {
      setDrawerOpen((visible) => !visible);
      return;
    }
    setOpen((o) => {
      writePanelOpen(!o);
      return !o;
    });
  }, [desktop]);
  const panelOpen = desktop && open;
  const startNew = (newTab: boolean): void => {
    if (newTab && at !== undefined) {
      openNewSessionInNewTab(sessionIdFromNew(), at.cwd, at.harness);
      return;
    }
    const popup = router.openPopup(
      <NewSessionPopup
        root={at?.cwd ?? repository ?? null}
        {...(at !== undefined
          ? { initial: at }
          : repository
            ? { initial: { cwd: repository } }
            : {})}
        onClose={() => {
          popup.hide();
        }}
        onStart={(cwd, harness = 'claude') => {
          popup.hide();
          const id = sessionIdFromNew();
          select({
            sessionId: id,
            cwd,
            new: '1',
            ...harnessQuery(harness),
          });
        }}
      />,
      { mode: 'transient' },
    );
  };
  // Keep the last badge mounted during route lookup. Details belong to the live session only.
  const [badge, setUsage] =
    React.useState<Parameters<SessionFrame['setUsage']>[0]>(null);

  const [snapshotAgents, setPanelAgents] =
    React.useState<Parameters<SessionFrame['setPanelAgents']>[0]>();
  const frame = React.useMemo<SessionFrame>(
    () => ({
      desktop,
      drawerOpen,
      panelOpen,
      togglePanel,
      favorites,
      tabRef,
      panelRows,
      setUsage,
      setPanelAgents,
      selectSession: select,
      returnToParent,
    }),
    [
      desktop,
      drawerOpen,
      panelOpen,
      togglePanel,
      favorites,
      returnToParent,
      select,
    ],
  );
  const panel = (
    <SessionPanel
      panelRows={panelRows}
      pendingRow={pendingRow}
      usageBadge={badge && <UsageBadge {...badge} desktop />}
      repository={repository}
      selectRepository={
        selectRepository &&
        ((path) => {
          setDrawerOpen(false);
          selectRepository(path);
        })
      }
      currentId={sessionId ?? ''}
      currentAgent={currentAgent}
      snapshotAgents={
        snapshotAgents?.sessionId === sessionId
          ? snapshotAgents.rows
          : undefined
      }
      favorites={favorites.ids}
      onToggleFavorite={favorites.toggle}
      onCollapse={togglePanel}
      onNew={(newTab) => {
        setDrawerOpen(false);
        startNew(newTab);
      }}
      onOpen={(r, agent) => {
        setDrawerOpen(false);
        if (
          r.sessionId === sessionId &&
          currentAgent === agent &&
          (!agent || tabRef.current === 'chat')
        )
          return;
        select({
          sessionId: r.sessionId,
          cwd: r.cwd,
          tab: agent ? 'chat' : tabRef.current,
          ...(agent ? { agent } : {}),
          ...harnessQuery(r.harness),
        });
      }}
    />
  );
  return (
    <SessionFrameContext.Provider value={frame}>
      <div
        data-id="session-frame"
        data-harness-root=""
        style={{
          ...themeVars(mode),
          height: '100%',
          background: v('bg'),
          color: v('text'),
          fontFamily: SANS,
          boxSizing: 'border-box',
          display: 'flex',
        }}
      >
        {panelOpen && panel}
        {!desktop && drawerOpen && (
          <Overlay
            open
            anchor={{ kind: 'rect', rect: { x: 0, y: 0, width: 0, height: 0 } }}
            side="bottom"
            align="start"
            offset={0}
            padding={0}
            layer="modal"
            modal
            role="dialog"
            aria-label="Sessions and Git"
            data-id="navigation-drawer"
            dismissOn={{ outside: true, escape: true }}
            onDismiss={() => {
              setDrawerOpen(false);
            }}
          >
            <div
              data-harness-root=""
              style={{
                ...themeVars(mode),
                display: 'flex',
                height: '100dvh',
                color: v('text'),
                fontFamily: SANS,
              }}
            >
              {panel}
            </div>
          </Overlay>
        )}
        {children}
      </div>
    </SessionFrameContext.Provider>
  );
}

function useFrame(): SessionFrame {
  const f = React.useContext(SessionFrameContext);
  if (f === null) throw new Error('SessionPage: missing Frame');
  return f;
}

function Notice({
  id,
  text,
  children,
}: {
  id: string;
  text: string;
  children?: React.ReactNode;
}): React.ReactElement {
  return (
    <Shell>
      <div
        style={{
          padding: 32,
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          alignItems: 'flex-start',
          maxWidth: 560,
        }}
      >
        <div data-id={id} style={{ fontSize: 15, lineHeight: 1.5 }}>
          {text}
        </div>
        {children}
      </div>
    </Shell>
  );
}

function BackLink(): React.ReactElement {
  return (
    <Link
      to=""
      params={{}}
      data-id="session-error-back"
      aria-label="Back to sessions"
      style={{ color: v('accent'), padding: '10px 16px' }}
    >
      Back
    </Link>
  );
}

function useIsPhone(): boolean {
  return useMediaQuery('(max-width: 720px)');
}

function Loaded({
  fromUpdate,
  sessionId,
  cwd,
  harness,
  resume,
  isNew,
  initialTab,
  agent,
  diskBytes,
  onReopen,
}: {
  sessionId: string;
  cwd: string;
  harness: HarnessKind;
  resume: boolean;
  /** The URL still carries ?new=1. */
  isNew: boolean;
  /** The tab to open on (kept when switching sessions from the panel). */
  initialTab: SessionTab;
  /** Show this sub-agent's history in place of the chat. */
  agent?: string;
  fromUpdate: string | undefined;
  diskBytes?: number;
  /** Start (or attach to) the proxy again: after Stop, or after a hand-off to a terminal. */
  onReopen: () => void;
}): React.ReactElement {
  const router = useRouter();

  const view = useProxySession(sessionId, cwd, resume, harness);
  const mounted = React.useRef(false);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const h = harnessQuery(harness);
  const {
    favorites,
    tabRef,
    panelRows,
    setPanelAgents,
    returnToParent,
    selectSession,
  } = useFrame();
  const [tab, setTab] = React.useState<SessionTab>(
    initialTab === 'changes' ? 'code' : initialTab,
  );
  React.useLayoutEffect(() => {
    if (agent) setTab('chat');
  }, [agent, returnToParent]);
  tabRef.current = tab;
  const [codeOpened, setCodeOpened] = React.useState(false);
  const [scopeTurn, setScopeTurn] = React.useState<number | undefined>(
    undefined,
  );
  // Text for the composer, set when "Ask Claude to commit" or a code selection switches to
  // Chat; the Composer mounts first, then it is filled.
  const [pendingPrefill, setPendingPrefill] = React.useState<string | null>(
    null,
  );
  // Text to add after what is in the composer (the @ai send sheet, a stashed draft).
  const [pendingAppend, setPendingAppend] = React.useState<string | null>(null);
  const [trayOpen, setTrayOpen] = React.useState(false);
  const [openAt, setOpenAt] = React.useState<
    { path: string; line: number; nonce: number } | undefined
  >(undefined);
  // Set once our proxy task is stopped (terminal opened, or it failed after the stop).
  const [handedOff, setHandedOff] = React.useState<{
    command?: string;
    reason?: string;
  } | null>(null);
  const [stopped, setStopped] = React.useState(false);
  const { snap, handle } = view;
  // Older tasks don't include agent IDs in their status. Use the open transcript too.
  const lastAgents = React.useRef('');
  React.useEffect(() => {
    if (!snap) return;
    const rows = [...snap.items, ...(snap.nestedAgents ?? [])].flatMap(
      (item) =>
        item.kind === 'subagent'
          ? [agentRow(shownSubagent(item, snap.state))]
          : [],
    );
    const key = JSON.stringify(rows);
    if (lastAgents.current === key) return;
    lastAgents.current = key;
    setPanelAgents({ sessionId, rows });
  }, [snap, sessionId, setPanelAgents]);
  const rawAssets = useSessionAssets(snap?.items, cwd, sessionId);
  // Looked up again after each turn and whenever Changes opens (Claude may have committed or edited).
  const turnEnds = (snap?.items ?? []).reduce(
    (n, i) => (i.kind === 'turnEnd' ? n + 1 : n),
    0,
  );
  const [reposTick, setReposTick] = React.useState(0);
  const touchedPaths = React.useMemo(
    () => rawAssets.map((a) => a.path),
    [rawAssets],
  );
  // Only the session's own writes pick its repos: a dirty sibling repo is not its work.
  const written = React.useMemo(
    () => sessionWrittenPaths(snap?.items ?? [], cwd),
    [snap?.items, cwd],
  );
  const repos = useSessionRepos(
    cwd,
    sessionId,
    written,
    turnEnds * 1000 + reposTick,
    snap !== null,
  );
  // The chat holds only its own tool calls after the last compaction; this also has
  // earlier turns, sub-agents, shell writes and commits.
  const loadWork = React.useCallback(
    () => readSessionWork(cwd, sessionId),
    [cwd, sessionId],
  );
  const work = useSessionWork(
    loadWork,
    `${turnEnds}:${reposTick}:${tab === 'code' || tab === 'changes' ? tab : ''}`,
    snap !== null,
  );
  const aiApi = React.useMemo(
    () =>
      desktopAiApi({
        sessionId,
        cwd,
        agentPaths: () => touchedPathsRef.current,
        turnPaths: () => turnWritePaths(itemsRef.current, cwd),
      }),
    [sessionId, cwd],
  );
  const touchedPathsRef = React.useRef(touchedPaths);
  touchedPathsRef.current = touchedPaths;
  const itemsRef = React.useRef(snap?.items ?? []);
  itemsRef.current = snap?.items ?? [];
  const aiComments = useAiComments(aiApi, {
    open: tab === 'code' || tab === 'changes' || trayOpen,
    turnEnds,
  });
  const noteInserted = React.useCallback((path: string, body: string): void => {
    noteAiCommentViaTask({ path, body }).catch((e: unknown) => {
      console.warn('could not record the @ai comment', e);
    });
  }, []);
  const assets = React.useMemo(() => {
    const all = withSessionWork(rawAssets, work, cwd);
    return repos?.kind === 'multi'
      ? markRepoAssets(
          all,
          repos.repos.map((r) => r.root),
        )
      : all;
  }, [rawAssets, work, cwd, repos]);
  const generated = React.useMemo(
    () => generatedAbsolutePaths(snap?.usage.assets, cwd),
    [snap?.usage.assets, cwd],
  );
  const openFiles = useOpenSessionFiles({ assets, cwd, generated });
  const compact = useIsPhone();
  // Looked at: on open, on focus, and whenever a turn ends while this page is in view.
  useMarkSeenWhileLooking(sessionId, `${turnEnds}:${snap?.state ?? ''}`);
  const agents = React.useMemo(
    () => (snap === null ? [] : sessionRunningAgents(snap)),
    [snap],
  );
  const openAgent = React.useCallback(
    (id: string) => {
      setTab('chat');
      markAgentPushed(id);
      router.push('s/:sessionId', {
        sessionId,
        cwd,
        agent: id,
        ...harnessQuery(harness),
      });
    },
    [router, sessionId, cwd, harness],
  );
  const agentCard = React.useMemo(() => {
    if (agent === undefined || snap === null) return undefined;
    const it =
      snap.items.find((i) => i.id === agent) ??
      snap.nestedAgents?.find((i) => i.id === agent);
    return it?.kind === 'subagent' ? shownSubagent(it, snap.state) : undefined;
  }, [agent, snap]);
  const running =
    snap !== null &&
    (snap.state === 'running' ||
      snap.state === 'needs_you' ||
      snap.queued.length > 0);

  // Once the first message exists the session is on disk: drop ?new=1, so a reopen resumes it.
  const hasUser = snap?.items.some((i) => i.kind === 'user') === true;
  React.useEffect(() => {
    // Router.replace remounts the entire session for a query change. Only the
    // reload URL needs updating. Ignore a previous page still fading out.
    if (!isNew || !hasUser) return;
    const url = new URL(window.location.href);
    if (url.pathname !== '/s/' + sessionId || !url.searchParams.has('new'))
      return;
    url.searchParams.delete('new');
    window.history.replaceState(window.history.state, '', url);
  }, [isNew, hasUser, sessionId]);

  // A new Codex session opens under the page's id; Codex names the thread itself and the
  // proxy reports it as the snapshot's sessionId. Move the URL to the real id (the one the
  // index, resume and reopen use) and hand this live view to that page: no second open.
  const realId = snap?.sessionId;
  React.useEffect(() => {
    if (isNew && realId && realId === sessionId) void refreshSessionList();
  }, [isNew, realId, sessionId]);
  const { handOff } = view;
  React.useEffect(() => {
    if (harness !== 'codex' || realId === undefined || realId === sessionId)
      return;
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(realId)) {
      console.error('harness: Codex reported an unusable session id', realId);
      return;
    }
    handOff(realId);
    selectSession({
      sessionId: realId,
      cwd,
      tab: tabRef.current,
      ...(isNew && !hasUser ? { new: '1' } : {}),
      ...(agent !== undefined ? { agent } : {}),
      h: 'codex',
    });
  }, [
    harness,
    realId,
    hasUser,
    sessionId,
    cwd,
    isNew,
    agent,
    handOff,
    selectSession,
    tabRef,
  ]);

  React.useEffect(() => {
    if (tab === 'code') {
      setCodeOpened(true);
      setReposTick((n) => n + 1);
    }
    if (tab === 'changes') setReposTick((n) => n + 1);
  }, [tab]);

  React.useEffect(() => {
    if (pendingPrefill === null || tab !== 'chat' || snap === null) return;
    setPendingPrefill(null);
    prefillComposer(sessionId, pendingPrefill);
  }, [pendingPrefill, tab, snap, sessionId]);

  React.useEffect(() => {
    if (pendingAppend === null || tab !== 'chat' || snap === null) return;
    setPendingAppend(null);
    appendComposer(sessionId, pendingAppend);
  }, [pendingAppend, tab, snap, sessionId]);

  // A first message parked for this session (a fork's "What should the fork try?",
  // ruling 8): sent once the proxy attaches. Taken before sending, so a reload or a
  // second attach never sends it again; a failed send lands in the composer instead.
  const attached = snap !== null && handle !== null;
  React.useEffect(() => {
    if (!attached) return;
    const t = takeSend(sessionId);
    if (t === null || t.trim() === '') return;
    handle.send(t).catch((e: unknown) => {
      console.warn('harness: sending the fork prompt failed', e);
      setPendingPrefill(t);
    });
  }, [attached, handle, sessionId]);

  // A draft another session's send sheet left for this one.
  React.useEffect(() => {
    const d = takeDraft(sessionId);
    if (d !== null) setPendingAppend(d);
  }, [sessionId]);

  const sheetOpening = React.useRef(false);
  const openSendSheet = (): void => {
    const scan = aiComments.scan;
    if (scan === null || sheetOpening.current) return;
    sheetOpening.current = true;
    void listSessionRowsFromTask([])
      .catch(() => [])
      .then((rows) => {
        const harnessOf = new Map(rows.map((r) => [r.sessionId, r.harness]));
        const sessions = rows
          .filter((r) => r.cwd === cwd && r.sessionId !== sessionId)
          .sort((a, b) => b.lastActive - a.lastActive)
          .slice(0, 6)
          .map((r) => ({
            sessionId: r.sessionId,
            cwd: r.cwd,
            title: r.title,
            harness: r.harness,
          }));
        const popup = router.openPopup(
          <AiSendSheet
            scan={scan}
            sessionId={sessionId}
            cwd={cwd}
            sessions={sessions}
            onClose={() => {
              sheetOpening.current = false;
              popup.hide();
            }}
            onPut={(target: AiTarget, text, rebuild) => {
              setTrayOpen(false);
              if (target.kind === 'this') {
                setPendingAppend(text);
                setTab('chat');
              } else if (target.kind === 'session') {
                stashDraft(target.sessionId, text);
                router.push('s/:sessionId', {
                  sessionId: target.sessionId,
                  cwd: target.cwd,
                  ...harnessQuery(harnessOf.get(target.sessionId) ?? 'claude'),
                });
              } else {
                const np = router.openPopup(
                  <NewSessionPopup
                    root={cwd}
                    onClose={() => {
                      np.hide();
                    }}
                    onStart={(newCwd, newHarness = 'claude') => {
                      np.hide();
                      const id = sessionIdFromNew();
                      stashDraft(id, rebuild(newCwd) ?? text);
                      router.push('s/:sessionId', {
                        sessionId: id,
                        cwd: newCwd,
                        new: '1',
                        ...harnessQuery(newHarness),
                      });
                    }}
                  />,
                  { mode: 'transient' },
                );
              }
            }}
          />,
          { mode: 'transient' },
        );
      });
  };

  // The name every list shows; the first message stands in until the session is listed.
  const listed = useListedTitle(sessionId);
  const listedAgents = useListedStatus(sessionId, harness)?.agentRows;
  const previousTitle = useListedTitle(fromUpdate ?? '');
  const firstWords = React.useMemo(
    () =>
      titleFromUserTexts(
        (snap?.items ?? []).flatMap((i) => (i.kind === 'user' ? [i.text] : [])),
      ),
    [snap?.items],
  );
  const title = listed ?? firstWords;

  const forkable = forkableHarness(harness);
  const forksView = useForks(sessionId, forkable);
  const { refresh: refreshForks } = forksView;
  const openFork = React.useCallback(
    (turn: number, defaultText = ''): void => {
      const pop = router.openPopup(
        <ForkPopup
          turn={turn}
          defaultText={defaultText}
          defaultTitle={`${title} (fork)`}
          onClose={() => {
            pop.hide();
          }}
          onFork={async (text, forkTitle) => {
            const r = await createFork({
              harness,
              sessionId,
              cwd,
              turn,
              title: forkTitle,
              ...(text !== '' ? { prompt: text } : {}),
            });
            if (!r.ok) throw new Error(r.error);
            pop.hide();
            refreshForks();
            if (text !== '') stashSend(r.record.forkId, text);
            // A turn 0 fork has no transcript yet: it opens as a new session.
            router.push('s/:sessionId', {
              sessionId: r.record.forkId,
              cwd: r.record.cwd,
              ...(r.record.sourceTurn === 0 ? { new: '1' } : {}),
              ...harnessQuery(r.record.harness),
            });
          }}
        />,
        { mode: 'transient' },
      );
    },
    [router, title, harness, sessionId, cwd, refreshForks],
  );
  const here = { sessionId, cwd };
  const ownFork = forksView.all.find((r) => r.forkId === sessionId);
  const openFamily = (side: FamilySide): void => {
    const rec = forksView.all.find((r) => r.forkId === side.sessionId);
    router.push('s/:sessionId', {
      sessionId: side.sessionId,
      cwd: side.cwd,
      // A turn 0 fork may have no transcript yet: open it as a new session.
      ...(rec?.sourceTurn === 0 ? { new: '1' } : {}),
      ...harnessQuery(rec?.harness ?? harness),
    });
  };
  const openForkTarget = (t: FamilyTarget): void => {
    if (t === 'root') {
      if (forksView.root !== null) openFamily(forksView.root);
      return;
    }
    openFamily({ sessionId: t.forkId, cwd: memberCwd(t) });
  };
  const compareForkTarget = (t: FamilyTarget): void => {
    let a: FamilySide;
    let b: FamilySide;
    if (t === 'root') {
      // The original against this fork.
      if (forksView.root === null) return;
      a = forksView.root;
      b = here;
    } else {
      a = sourceSide(t, forksView.all, here);
      b = { sessionId: t.forkId, cwd: memberCwd(t) };
    }
    router.push('compare/:a/:b', {
      a: a.sessionId,
      b: b.sessionId,
      acwd: a.cwd,
      bcwd: b.cwd,
    });
  };

  const askUndo = (turn: number): void => {
    if (handle === null) return;
    openUndoConfirm(router, handle, sessionId, turn, harness);
  };

  const terminal = async (): ReturnType<typeof openInTerminal> => {
    const r = await openInTerminal(sessionId, cwd, harness);
    if (r.ok) setHandedOff({});
    else if (r.stopped) setHandedOff({ command: r.command, reason: r.reason });
    return r;
  };

  const overlay =
    snap !== null &&
    !view.error &&
    tab === 'chat' &&
    agent === undefined &&
    !trayOpen;
  const bar = useBarHeight(overlay);
  if (stopped) {
    return (
      <Notice
        id="session-stopped"
        text={`Session stopped. ${harnessLabel(harness)} is no longer running for it. Opening it again resumes the conversation.`}
      >
        <div style={{ display: 'flex', gap: 8 }}>
          <Button data-id="session-reopen" variant="primary" onClick={onReopen}>
            Open again
          </Button>
          <BackLink />
        </div>
      </Notice>
    );
  }

  if (handedOff !== null) {
    return (
      <Notice
        id="handed-off"
        text={
          handedOff.reason ??
          'Opened in a terminal. This session now runs there.'
        }
      >
        {handedOff.command !== undefined && (
          <div
            data-id="handed-off-command"
            style={{
              fontFamily: MONO,
              fontSize: 12.5,
              background: v('raised'),
              borderRadius: 10,
              padding: '10px 12px',
              userSelect: 'all',
              wordBreak: 'break-all',
            }}
          >
            {handedOff.command}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8 }}>
          <Button
            data-id="handed-off-reopen"
            variant="primary"
            onClick={onReopen}
          >
            Open here again
          </Button>
          <BackLink />
        </div>
      </Notice>
    );
  }

  const hasFiles =
    snap !== null && tab === 'chat' && agent === undefined && assets.length > 0;
  return (
    <Shell>
      <div
        ref={bar.ref}
        className={overlay ? 'session-top overlay' : 'session-top'}
      >
        {fromUpdate && (
          <ReturnToSession title={previousTitle ?? 'previous session'} />
        )}
        <SessionHeader
          onComments={() => {
            setTrayOpen(true);
          }}
          {...(!compact && hasFiles ? { onFiles: openFiles } : {})}
          onUndo={askUndo}
          sessionId={sessionId}
          favorite={favorites.ids.has(sessionId)}
          onToggleFavorite={() => {
            favorites.toggle(sessionId);
          }}
          title={title}
          subtitle={`${repoName(ownFork?.repoRoot ?? cwd)} · ${harnessLabel(harness)}`}
          tab={tab}
          onTab={(t) => {
            setTab(t);
            if (t !== 'changes') setScopeTurn(undefined);
          }}
          {...(diskBytes !== undefined ? { diskBytes } : {})}
          snap={snap}
          handle={handle}
          onBack={() => {
            router.push('', {});
          }}
          onOpenTerminal={terminal}
          onStopped={() => {
            setStopped(true);
          }}
          onRestored={(r) => {
            prefillRestored(sessionId, r);
          }}
          onDelete={async () => {
            if (!handle) throw new Error('Session unavailable.');
            const id = snap?.sessionId ?? sessionId;
            const visible = panelRows.current;
            const before =
              visible &&
              visible.length > 1 &&
              visible.some((row) => row.sessionId === id)
                ? visible
                : panelOrder(
                    sessionRowsSnapshot(),
                    favorites.ids,
                    '',
                    readPanelLayout(),
                  );
            await handle.stop();
            setStopped(true);
            const live = (await liveProxyStatuses()).map((s) => s.sessionId);
            if (live.includes(id))
              throw new Error(
                'This session is still running. Stop it before deleting it.',
              );
            const result = await deleteSessionViaTask(id, cwd, live, harness);
            if (!result.ok)
              throw new Error(
                'Could not delete the session. Its history was kept.',
              );
            await refreshSessionList();
            // A slow stop must not pull the user back from a different session.
            if (!mounted.current) return;
            const next = nextSessionAfterDelete(
              id,
              before,
              sessionRowsSnapshot(),
            );
            if (!next) {
              router.replace('', {});
              return;
            }
            selectSession({
              sessionId: next.sessionId,
              cwd: next.cwd,
              tab: tabRef.current,
              ...harnessQuery(next.harness),
            });
          }}
          onRename={() => {
            openRename(router, title, async (name) => {
              await renameSessionViaTask(sessionId, name);
              await refreshSessionList();
            });
          }}
          runningAgents={agents}
          onOpenAgent={openAgent}
          {...(forkable
            ? {
                forks: {
                  forks: forksView.forks,
                  root: forksView.root,
                  live: forksView.live,
                  unseenDone: forksView.unseenDone,
                  onOpen: openForkTarget,
                  onCompare: compareForkTarget,
                },
                onFork: openFork,
              }
            : {})}
        />
        <AiTray
          scan={aiComments.scan}
          scanError={aiComments.error}
          api={aiApi}
          items={snap?.items ?? []}
          cwd={cwd}
          open={trayOpen}
          onToggle={() => {
            setTrayOpen((o) => !o);
          }}
          onOpenFile={(path, line) => {
            setTrayOpen(false);
            setOpenAt((o) => ({ path, line, nonce: (o?.nonce ?? 0) + 1 }));
            setTab('code');
          }}
          onSend={openSendSheet}
          onChanged={() => {
            aiComments.refresh();
          }}
        />
        {compact && hasFiles && (
          <div style={{ padding: '6px 16px 0', display: 'flex' }}>
            <Button
              data-id="assets-button"
              variant="ghost"
              style={{
                padding: '6px 10px',
                borderRadius: 18,
                color: v('muted'),
                fontSize: 13,
              }}
              onClick={openFiles}
            >{`Files (${assets.length})`}</Button>
          </div>
        )}
      </div>
      <div
        className={overlay ? 'session-chat-body' : undefined}
        style={{
          // Leave the header's top padding clear of scrolling bubbles so
          // the blurred background meets the status bar at the page colour.
          ...(overlay
            ? {
                '--h-pad-top': `max(0px, ${bar.height}px - min(10px, var(--safe-area-inset-top, 0px)))`,
              }
            : {}),
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {view.error !== undefined && (
          <div
            data-id="session-load-error"
            style={{
              padding: '16px 32px',
              color: v('del'),
              fontSize: 14,
              fontFamily: MONO,
            }}
          >
            {view.error}
            <Button data-id="session-retry" variant="ghost" onClick={onReopen}>
              Try again
            </Button>
          </div>
        )}
        {snap === null &&
          view.error === undefined &&
          (view.upgrade || view.notice !== undefined ? (
            <div
              data-id="session-notice"
              style={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                display: 'flex',
                padding: '16px 32px',
                color: v('muted'),
                textAlign: 'center',
              }}
            >
              {view.upgrade ? (
                <UpgradeNotice state={view.upgrade} />
              ) : (
                <div style={{ margin: 'auto' }}>{view.notice}</div>
              )}
            </div>
          ) : (
            <SessionLoading />
          ))}
        {snap !== null && tab === 'chat' && agent !== undefined && (
          <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
            <div
              style={{
                flex: 1,
                minWidth: 0,
                maxWidth: compact ? undefined : 760,
                margin: '0 auto',
                padding: compact ? '0 16px' : '0 32px',
                boxSizing: 'border-box',
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              <SubagentView
                key={agent}
                sessionId={sessionId}
                cwd={cwd}
                harness={harness}
                toolUseId={agent}
                card={agentCard}
                handle={handle}
                parentTitle={title}
                onBack={() => {
                  // Opened from this page: go back, so Back does not land on the agent again.
                  if (returnToParent) returnToParent();
                  else if (takeAgentPushed(agent)) router.back();
                  else router.replace('s/:sessionId', { sessionId, cwd, ...h });
                }}
                onOpen={openAgent}
              />
            </div>
          </div>
        )}
        {snap !== null && tab === 'chat' && agent === undefined && (
          <PresentationHost snap={snap} key={snap.sessionId}>
            <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
              <div
                style={{
                  flex: 1,
                  minWidth: 0,
                  maxWidth: compact ? undefined : 760,
                  margin: '0 auto',
                  padding: '0 ' + CHAT_INSET,
                  boxSizing: 'border-box',
                }}
              >
                <PagedChat
                  hasComposer={handle !== null}
                  handle={handle}
                  outgoing={view.outgoing}
                  snap={snap}
                  onAnswer={async (id, d) => {
                    if (handle === null) return { ok: false };
                    return handle.answer(id, d);
                  }}
                  onReview={(turn) => {
                    setScopeTurn(turn);
                    setTab('changes');
                  }}
                  {...(forkable ? { onFork: openFork } : {})}
                  onOpenSubagent={openAgent}
                  ai={{
                    scan: aiComments.scan,
                    onOpenFile: (path, line) => {
                      setOpenAt((o) => ({
                        path,
                        line,
                        nonce: (o?.nonce ?? 0) + 1,
                      }));
                      setTab('code');
                    },
                    onOpenTurn: (turn) => {
                      setScopeTurn(turn);
                      setTab('changes');
                    },
                  }}
                />
              </div>
            </div>
            <ChatDock>
              <RunningAgentsStrip agents={agents} onOpen={openAgent} />
              {handle !== null && (
                <Composer
                  inset={CHAT_INSET}
                  onStopped={() => {
                    setStopped(true);
                  }}
                  listedAgents={listedAgents}
                  onOpenAgent={openAgent}
                  key={snap.sessionId || sessionId}
                  sessionId={sessionId}
                  snap={snap}
                  handle={handle}
                  updates={
                    <LocalSessionUpdates
                      sessionId={snap.sessionId || sessionId}
                    />
                  }
                  canPickModel
                />
              )}
            </ChatDock>
          </PresentationHost>
        )}
        {/* Mounted from the first visit and hidden after, so a file, an unsaved buffer and the
            scroll survive switching tabs (Explain and Ask switch to Chat). */}
        {(codeOpened || tab === 'code') && (
          <div
            data-id="code-tab"
            style={{
              display: tab === 'code' ? 'flex' : 'none',
              flex: 1,
              minHeight: 0,
              flexDirection: 'column',
            }}
          >
            <SessionCode
              sessionId={sessionId}
              repos={repos}
              written={written}
              refresh={turnEnds * 1000 + reposTick}
              running={running}
              onRefresh={() => {
                setReposTick((n) => n + 1);
              }}
              cwd={cwd}
              assets={assets}
              work={work}
              compact={compact}
              active={tab === 'code'}
              {...(openAt !== undefined ? { openAt } : {})}
              ai={{
                api: aiApi,
                scan: aiComments.scan,
                refresh: () => {
                  aiComments.refresh();
                },
                noteInserted,
              }}
              onAsk={(prompt) => {
                setPendingPrefill(prompt);
                setTab('chat');
              }}
            />
          </div>
        )}
        {tab === 'changes' && (
          <>
            <div style={{ padding: '4px 24px' }}>
              <Button
                data-id="back-to-code"
                variant="ghost"
                onClick={() => {
                  setTab('code');
                }}
              >
                ← Back to Code
              </Button>{' '}
              Turn {scopeTurn} review
            </div>
            <ChangesView
              sessionId={sessionId}
              cwd={cwd}
              repos={repos}
              running={running}
              ai={{
                api: aiApi,
                scan: aiComments.scan,
                refresh: () => {
                  aiComments.refresh();
                },
              }}
              onPrefill={(text) => {
                setPendingPrefill(text);
                setTab('chat');
              }}
              {...(scopeTurn !== undefined ? { scopeTurn } : {})}
              agent={harnessLabel(harness)}
              written={written}
              work={work}
              onAskClaudeToCommit={(text) => {
                setPendingPrefill(text);
                setScopeTurn(undefined);
                setTab('chat');
              }}
            />
          </>
        )}
      </div>
    </Shell>
  );
}

function Resolving({
  fromUpdate,
  sessionId,
  cwd,
  harness,
  isNew,
  tab,
  agent,
}: {
  sessionId: string;
  cwd: string;
  harness: HarnessKind;
  isNew: boolean;
  tab: SessionTab;
  fromUpdate: string | undefined;
  agent?: string;
}): React.ReactElement {
  // A live view handed over by the page that opened this session under another id
  // (a new Codex session): it already runs, so there is nothing to resolve.
  const { selectSession } = useFrame();
  const handedOver = React.useRef(hasHandoff(harness, sessionId, cwd));
  const [resolved, setResolved] = React.useState<
    (ResolvedSession & { resume: boolean }) | null
  >(() => (handedOver.current ? { exists: true, resume: true } : null));
  // Read at resolve time only: dropping ?new=1 after the first send must not restart the view.
  const isNewRef = React.useRef(isNew);
  isNewRef.current = isNew;
  const [error, setError] = React.useState<string | null>(null);
  // Bumped by "Open again" / "Open here again": re-resolve and start the proxy again.
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    if (handedOver.current) {
      handedOver.current = false;
      return;
    }
    let alive = true;
    setResolved(null);
    setError(null);
    // Always resolve, even for ?new=1: a reload of a new session must re-attach
    // to its running proxy rather than start a second one, and a session that
    // already exists on disk must be resumed.
    resolveSession(sessionId, {
      resumeOnly: !isNewRef.current,
      cachedRow: sessionRowsSnapshot().find(
        (row) =>
          row.harness === harness &&
          (row.sessionId === sessionId || row.guardianIds?.includes(sessionId)),
      ),
      liveSessionIds: async () =>
        (await liveProxyStatuses()).map((s) => s.sessionId),
      listRows: listSessionRowsFromTask,
    })
      .then((r) => {
        if (!alive) return;
        if (harness === 'codex' && r.guardianOwner) {
          selectSession({ ...r.guardianOwner, h: 'codex', tab: 'chat' });
          return;
        }
        setResolved({ ...r, resume: shouldResume(isNewRef.current, r) });
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [sessionId, attempt, harness, selectSession]);

  if (error !== null) {
    return (
      <Notice
        id="session-resolve-error"
        text={`Could not open this session: ${error}`}
      >
        <Button
          data-id="session-resolve-retry"
          variant="primary"
          onClick={() => {
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </Button>
        <BackLink />
      </Notice>
    );
  }
  if (resolved === null) {
    return (
      <Shell>
        <SessionLoading />
      </Shell>
    );
  }
  return (
    <Loaded
      fromUpdate={fromUpdate}
      key={`${sessionId}:${attempt}`}
      sessionId={sessionId}
      cwd={resolved.cwd ?? cwd}
      harness={harness}
      resume={resolved.resume}
      isNew={isNew}
      initialTab={tab}
      {...(agent !== undefined ? { agent } : {})}
      {...(resolved.diskBytes !== undefined
        ? { diskBytes: resolved.diskBytes }
        : {})}
      onReopen={() => {
        setAttempt((n) => n + 1);
      }}
    />
  );
}

/**
 * Params come from the page's own props, not the router's current route: a
 * route change can mount a new page, and the old one, fading out,
 * must keep showing (and owning) its own session.
 */
export default function SessionPage(
  props: Record<string, unknown>,
): React.ReactElement {
  return <DesktopWorkspace initialSession={props} />;
}
interface RepoSelection {
  path: string;
  sha?: string;
}
export function DesktopWorkspace({
  initialSession,
  initialRepository,
}: {
  initialSession?: Record<string, unknown>;
  initialRepository?: RepoSelection;
}) {
  useMediaTools();
  const props = initialSession;
  const [repository, setRepository] = React.useState(initialRepository);
  const [inspected, setInspected] = React.useState<string>();
  const selectRepository = React.useCallback((path: string) => {
    window.history.replaceState(
      window.history.state,
      '',
      '/git?path=' + encodeURIComponent(path),
    );
    setRepository({ path });
    setInspected(path);
  }, []);
  // Sidebar selections replace the current history entry in place. Keep
  // the panel mounted while the keyed session releases its own listener.
  const [selection, setSelection] = React.useState<Selection | null>(null);
  const select = React.useCallback((next: Selection): void => {
    const path = sessionUrl(next.sessionId, next.cwd, harnessFromQuery(next.h));
    window.history.replaceState(
      window.history.state,
      '',
      path +
        (next.new === '1' ? '&new=1' : '') +
        '&tab=' +
        (next.tab ?? 'chat') +
        (next.agent ? '&agent=' + encodeURIComponent(next.agent) : ''),
    );
    setRepository(undefined);
    setSelection(next);
  }, []);
  const pendingRow = React.useMemo<SessionRow | undefined>(() => {
    const parsed = ParamsSchema.safeParse(selection ?? props);
    if (!parsed.success || parsed.data.new !== '1') return;
    const { sessionId, cwd, h } = parsed.data;
    const createdAt = Date.now();
    return {
      sessionId,
      cwd,
      harness: harnessFromQuery(h),
      title: 'New session',
      status: 'idle',
      lastActive: createdAt,
      createdAt,
      diskBytes: 0,
    };
  }, [props, selection]);
  const returnToParent = React.useMemo(() => {
    if (!selection?.agent) return undefined;
    return () => {
      select({ ...selection, agent: undefined, tab: 'chat' });
    };
  }, [selection, select]);
  const parsed = ParamsSchema.safeParse(selection ?? props);
  if (repository)
    return (
      <LocalFilesContext.Provider value>
        <Frame
          select={select}
          sessionId={null}
          selectRepository={selectRepository}
          {...(inspected === repository.path
            ? { repository: repository.path }
            : {})}
        >
          <RepositoryView {...repository} onInspected={setInspected} />
        </Frame>
      </LocalFilesContext.Provider>
    );
  if (!parsed.success) {
    return (
      <Frame select={select} sessionId={null}>
        <Notice
          id="session-bad-params"
          text="This session link is missing its project folder, so it cannot be opened. Go back and open it from the list."
        >
          <BackLink />
        </Notice>
      </Frame>
    );
  }
  const { sessionId, cwd, new: isNew, tab, agent, h } = parsed.data;
  return (
    <LocalFilesContext.Provider value>
      <Frame
        select={select}
        selectRepository={selectRepository}
        pendingRow={pendingRow}
        currentAgent={agent}
        returnToParent={returnToParent}
        sessionId={sessionId}
        at={{ cwd, harness: harnessFromQuery(h) }}
      >
        <Resolving
          fromUpdate={parsed.data.fromUpdate}
          key={sessionId}
          sessionId={sessionId}
          cwd={cwd}
          harness={harnessFromQuery(h)}
          isNew={isNew === '1'}
          tab={tab ?? 'chat'}
          {...(agent !== undefined ? { agent } : {})}
        />
      </Frame>
    </LocalFilesContext.Provider>
  );
}

function UpgradeNotice({ state }: { state: UpgradeWait }) {
  const [confirm, setConfirm] = React.useState(false);
  return (
    <div
      data-id="session-upgrade"
      style={{
        maxWidth: 480,
        margin: 'auto',
        lineHeight: 1.5,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 12,
      }}
    >
      <div
        role="status"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          color: v('text'),
        }}
      >
        <ActivitySpinner />
        {state.stopping
          ? 'Stopping the previous task…'
          : 'Waiting for the previous task to finish…'}
      </div>
      <p>
        This session will reopen automatically.
        {state.unsupported ? ' Update Ugly Studio to enable force stop.' : ''}
      </p>
      {state.force &&
        (confirm ? (
          <>
            <p role="alert">
              Force stopping interrupts the current turn. Unsaved progress may
              be lost.
            </p>
            <Button
              data-id="upgrade-cancel"
              variant="ghost"
              onClick={() => {
                setConfirm(false);
              }}
            >
              Keep waiting
            </Button>
            <Button
              data-id="upgrade-confirm"
              variant="primary"
              onClick={state.force}
            >
              Force stop and reopen
            </Button>
          </>
        ) : (
          <Button
            data-id="upgrade-force"
            variant="primary"
            onClick={() => {
              setConfirm(true);
            }}
          >
            Force stop…
          </Button>
        ))}
    </div>
  );
}
