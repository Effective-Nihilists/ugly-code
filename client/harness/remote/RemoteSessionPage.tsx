// A session on one of the user's computers, from the phone: chat, approvals,
// questions, composer, undo and status over the relay, plus Changes (diffs and
// commit) and a read-only Code view read from that computer. The session runs on
// the desktop. Opened inside Studio on that same computer, the link goes to the
// local session page instead.
import React from 'react';
import { Button, Modal } from 'ugly-app/client';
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
import type { ProxySnapshot } from '../../../shared/harness/types';
import { collectAssetsFrom } from '../assets/sessionAssets';
import type { SessionReposInfo } from '../index/indexClient';
import type { ProxyHandle } from '../proxy/proxyClient';
import { useRouter } from '../../router';
import { forkableHarness } from '../forks/forkers';
import {
  listSessionRowsFromTask,
  thisComputerIfRunning,
} from '../index/indexClient';
import { AiSendSheet } from '../ui/AiSendSheet';
import { AiTray } from '../ui/AiTray';
import { ChangesView } from '../ui/ChangesView';
import { ChatList } from '../ui/ChatList';
import { CodeView } from '../ui/CodeView';
import { Composer } from '../ui/Composer';
import { GlassTabs } from '../ui/GlassTabs';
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
import { openUndoConfirm, prefillRestored, RecoveryList } from '../ui/undoFlow';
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
  openRemoteProxy,
  startRemoteSession,
} from './remoteProxy';
import { remoteChangesSource, remoteFileSource } from './remoteSources';
import { Note, PhoneShell, StatusPill } from './phoneUi';

const ParamsSchema = z.object({
  computerId: ComputerIdSchema,
  sessionId: SessionIdSchema,
});
/** Back after this long hidden: the lease may have lapsed and events were not sent. */
const REATTACH_AFTER_HIDDEN_MS = 20_000;

type Info =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'missing'; computerName: string }
  | { kind: 'ready'; computerName: string; row: RemoteSessionRow };

function statusOf(
  snap: ProxySnapshot | null,
  row: RemoteSessionRow,
): RemoteSessionRow['status'] {
  if (snap === null) return row.status;
  if (snap.state === 'needs_you') return 'needs_you';
  if (snap.state === 'running') return 'working';
  return 'idle';
}

function Header({
  title,
  sub,
  status,
  children,
}: {
  title: string;
  sub: string;
  status?: RemoteSessionRow['status'];
  /** The forks pill. */
  children?: React.ReactNode;
}): React.ReactElement {
  const router = useRouter();
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '8px 12px',
        borderBottom: `1px solid ${v('line')}`,
      }}
    >
      <Button
        data-id="remote-back"
        aria-label="Back to your computers"
        variant="ghost"
        style={{ minHeight: 44, minWidth: 44, fontSize: 20 }}
        onClick={() => {
          router.push('remote', {});
        }}
      >
        ‹
      </Button>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          data-id="remote-session-title"
          style={{
            fontSize: 16,
            fontWeight: 650,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {title}
        </div>
        <div
          data-id="remote-session-sub"
          style={{
            fontSize: 13,
            color: v('muted'),
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {sub}
        </div>
      </div>
      {/* The pill shows its mark and count here; the words need a wider header. */}
      <style>{`[data-id="remote-session"] .h-wide { display: none; }`}</style>
      {children}
      {status !== undefined && (
        <StatusPill status={status} id="remote-session-status" />
      )}
    </div>
  );
}

/** Re-attach (a fresh controller) on a sequence gap or after the page was hidden a while. */
function useLiveSession(
  computerId: string,
  sessionId: string,
  enabled: boolean,
): SessionView {
  const [view, setView] = React.useState<SessionView>({
    snap: null,
    handle: null,
  });
  const [epoch, setEpoch] = React.useState(0);

  React.useEffect(() => {
    let hiddenAt: number | null = null;
    const on = (): void => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
      } else if (hiddenAt !== null) {
        if (Date.now() - hiddenAt >= REATTACH_AFTER_HIDDEN_MS)
          setEpoch((n) => n + 1);
        hiddenAt = null;
      }
    };
    document.addEventListener('visibilitychange', on);
    return () => {
      document.removeEventListener('visibilitychange', on);
    };
  }, []);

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
              onGap: () => {
                setEpoch((n) => n + 1);
              },
            }),
          ),
      },
      setView,
    );
    c.start();
    return () => {
      c.dispose();
    };
  }, [computerId, sessionId, enabled, epoch]);
  return view;
}

type PhoneTab = 'chat' | 'changes' | 'code';

/** The repos the session works in, asked of the computer once Changes is opened. */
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

/** The phone's session menu: restore what an undo replaced (the desktop's list). */
function PhoneSessionMenu({
  handle,
  running,
  onClose,
  onRestored,
}: {
  handle: ProxyHandle;
  running: boolean;
  onClose: () => void;
  onRestored: (paths: string[]) => void;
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
        {note !== null && (
          <Note id="phone-menu-note" tone="del">
            {note}
          </Note>
        )}
      </div>
    </Modal>
  );
}

/** Chat, Changes and Code of a live session (the session runs on the computer). */
function LiveTabs({
  computerId,
  sessionId,
  snap,
  handle,
  onFork,
}: {
  computerId: string;
  sessionId: string;
  snap: ProxySnapshot;
  handle: ProxyHandle | null;
  /** Absent when this session, or its computer, cannot fork. */
  onFork?: (turn: number, defaultText?: string) => void;
}): React.ReactElement {
  const router = useRouter();
  const [tab, setTab] = React.useState<PhoneTab>('chat');
  const [codeOpened, setCodeOpened] = React.useState(false);
  const [changesTick, setChangesTick] = React.useState(0);
  const [scopeTurn, setScopeTurn] = React.useState<number | undefined>(
    undefined,
  );
  const [pendingPrefill, setPendingPrefill] = React.useState<string | null>(
    null,
  );
  const [pendingRestored, setPendingRestored] = React.useState<string[] | null>(
    null,
  );
  const changesSource = React.useMemo(
    () => remoteChangesSource(pageRelay(), computerId, sessionId),
    [computerId, sessionId],
  );
  const fileSource = React.useMemo(
    () => remoteFileSource(pageRelay(), computerId, sessionId),
    [computerId, sessionId],
  );
  const cwd = snap.cwd;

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
  const assets = React.useMemo(
    () => collectAssetsFrom(absolute, [], cwd),
    [absolute, cwd],
  );
  const turnEnds = snap.items.reduce(
    (n, i) => (i.kind === 'turnEnd' ? n + 1 : n),
    0,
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
    tab === 'changes',
  );
  const running =
    snap.state === 'running' ||
    snap.state === 'needs_you' ||
    snap.queued.length > 0;

  // @ai comments: the host scans the session's folder; the phone lists, adds and sends them.
  const aiApi = React.useMemo(
    () => phoneAiApi(pageRelay(), computerId, sessionId),
    [computerId, sessionId],
  );
  const [trayOpen, setTrayOpen] = React.useState(false);
  const [file, setFile] = React.useState<{
    path: string;
    line: number;
  } | null>(null);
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
    if (handle === null) return;
    const popup = router.openPopup(
      <PhoneSessionMenu
        handle={handle}
        running={running}
        onClose={() => {
          popup.hide();
        }}
        onRestored={(paths) => {
          popup.hide();
          setTab('chat');
          setPendingRestored(paths);
        }}
      />,
      { mode: 'transient' },
    );
  };

  return (
    <>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          padding: '8px 8px 4px 12px',
        }}
      >
        <div style={{ flex: 1, minWidth: 0 }}>
          <GlassTabs
            data-id="phone-tabs"
            ariaLabel="Session views"
            idPrefix="phone-tab-"
            height={44}
            tabs={[
              { key: 'chat', label: 'Chat' },
              { key: 'changes', label: 'Changes' },
              { key: 'code', label: 'Code' },
            ]}
            selected={tab}
            onSelect={select}
          />
        </div>
        <Button
          data-id="phone-session-menu"
          aria-label="Session menu"
          variant="ghost"
          disabled={handle === null}
          style={{ minHeight: 44, minWidth: 44, fontSize: 20 }}
          onClick={openMenu}
        >
          ⋯
        </Button>
      </div>
      {tab === 'chat' && (
        <>
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              padding: '0 14px',
            }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <ChatList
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
                onUndo={askUndo}
                {...(onFork !== undefined ? { onFork } : {})}
              />
            </div>
          </div>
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
          {sendNote !== null && (
            <div style={{ padding: '0 14px 8px' }}>
              <Note id="phone-send-note" tone="del">
                {sendNote}
              </Note>
            </div>
          )}
          {handle !== null && (
            <Composer
              sessionId={sessionId}
              snap={snap}
              handle={handle}
              inset={14}
              onSent={() => {
                setSendNote(null);
              }}
            />
          )}
        </>
      )}
      {file !== null && (
        // The Code tab is read-only; this view is where an @ai comment is added.
        <PhoneFileView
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
          onAskInChat={(text) => {
            setFile(null);
            setPendingPrefill(text);
            setTab('chat');
          }}
        />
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
          <CodeView
            cwd={cwd}
            assets={assets}
            compact
            active={tab === 'code'}
            files={fileSource}
            readOnly
            // Like the desktop: the question goes into the composer for the user to
            // review and send. Nothing reaches Claude unseen.
            onAsk={toChat}
          />
        </div>
      )}
    </>
  );
}

function Session({
  computerId,
  sessionId,
}: {
  computerId: string;
  sessionId: string;
}): React.ReactElement {
  const router = useRouter();
  const routerRef = useRouterRef();
  const [info, setInfo] = React.useState<Info>({ kind: 'loading' });
  const [starting, setStarting] = React.useState(false);
  const [startError, setStartError] = React.useState<string | null>(null);

  const load = React.useCallback(() => {
    listRemoteSessions(pageRelay(), computerId, { include: sessionId })
      .then((r) => {
        const row = r.sessions.find((s) => s.sessionId === sessionId);
        setInfo(
          row === undefined
            ? { kind: 'missing', computerName: r.computer.name }
            : { kind: 'ready', computerName: r.computer.name, row },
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

  const live = info.kind === 'ready' && info.row.status !== 'not_running';
  const view = useLiveSession(computerId, sessionId, live);
  const { snap, handle } = view;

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

  if (info.kind === 'loading') {
    return (
      <>
        <Header title="Opening session" sub="Asking your computer..." />
        <div style={{ padding: 16 }}>
          <Note id="remote-session-loading">
            Asking your computer for this session...
          </Note>
        </div>
      </>
    );
  }
  if (info.kind === 'error') {
    return (
      <>
        <Header title="Session" sub={computerId} />
        <div
          style={{
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <Note id="remote-session-error" tone="del">
            {info.message}
          </Note>
          <Button
            data-id="remote-session-retry"
            variant="secondary"
            style={{ minHeight: 44, borderRadius: 22, alignSelf: 'flex-start' }}
            onClick={load}
          >
            Try again
          </Button>
        </div>
      </>
    );
  }
  if (info.kind === 'missing') {
    return (
      <>
        <Header title="Session not found" sub={info.computerName} />
        <div style={{ padding: 16 }}>
          <Note id="remote-session-missing">
            This session is not on {info.computerName}. It may have been
            deleted.
          </Note>
        </div>
      </>
    );
  }

  const { row, computerName } = info;
  const agent = harnessLabel(snap?.harness ?? row.harness ?? 'claude');
  // Codex is named on the phone; Claude, the default, is not.
  const sub =
    agent === 'Codex'
      ? `${row.repo} · Codex · ${computerName}`
      : `${row.repo} · ${computerName}`;
  if (!live) {
    return (
      <>
        <Header title={row.title} sub={sub} status="not_running">
          {forksPill}
        </Header>
        <div
          style={{
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <Note id="remote-session-stopped">
            {agent} is not running this session right now. Resume it to chat; it
            runs on {computerName}.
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
              startRemoteSession(pageRelay(), computerId, sessionId)
                .then(() => {
                  setInfo({
                    kind: 'ready',
                    computerName,
                    row: { ...row, status: 'idle' },
                  });
                })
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
          {startError !== null && (
            <Note id="remote-session-start-error" tone="del">
              {startError}
            </Note>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <Header title={row.title} sub={sub} status={statusOf(snap, row)}>
        {forksPill}
      </Header>
      {view.error !== undefined && (
        <div style={{ padding: '12px 16px' }}>
          <Note id="remote-session-error" tone="del">
            {view.error}
          </Note>
        </div>
      )}
      {snap === null && view.error === undefined && (
        <div style={{ padding: 16 }}>
          <Note id="remote-session-loading">
            {view.notice ?? 'Opening session...'}
          </Note>
        </div>
      )}
      {snap !== null && (
        <LiveTabs
          computerId={computerId}
          sessionId={sessionId}
          snap={snap}
          handle={handle}
          // A computer too old for forks never answers the list: no Fork there.
          {...(forksView.loaded ? { onFork: openFork } : {})}
        />
      )}
    </>
  );
}

export default function RemoteSessionPage(
  props: Record<string, unknown>,
): React.ReactElement {
  const parsed = ParamsSchema.safeParse(props);
  return (
    <PhoneShell id="remote-session">
      {parsed.success ? (
        <Session
          key={`${parsed.data.computerId}/${parsed.data.sessionId}`}
          computerId={parsed.data.computerId}
          sessionId={parsed.data.sessionId}
        />
      ) : (
        <>
          <Header title="Not a session link" sub="" />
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
