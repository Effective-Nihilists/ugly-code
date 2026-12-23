// Framework-free core of useProxySession, so it can be unit tested without a DOM
// renderer. A controller owns one session view: it opens (or reuses) the session's
// proxy task, attaches and folds its events. It is created by the hook per
// (sessionId, cwd, resume, harness) and disposed on unmount or when any of them changes,
// unless it was handed to the page of the same session under its real id (a new Codex
// session: see adopt()).
import { PendingUpgrade, type UpgradeWait } from '../proxy/upgradeWait';
import type { LiveStatus } from './homeModel';
import {
  applyProxyEvent,
  proxyTaskId,
  type ProxyHandle,
} from '../proxy/proxyClient';
import type {
  ChatCursor,
  ChatItem,
  HarnessKind,
  ProxyEvent,
  ProxySnapshot,
} from '../../../shared/harness/types';
import {
  CLAUDE_INSTALLING,
  CLAUDE_NOT_FOUND,
} from '../../studio/agent/claudeCliCopy';
import {
  CODEX_INSTALLING,
  CODEX_NOT_FOUND,
} from '../../studio/agent/codexCliCopy';

export interface SessionView {
  snap: ProxySnapshot | null;
  handle: ProxyHandle | null;
  error?: string;
  /** A neutral status line shown while the session cannot open yet (installing its CLI). */
  notice?: string;
  upgrade?: UpgradeWait;
}

export interface SessionDeps {
  openProxy: (o: {
    sessionId: string;
    cwd: string;
    resume: boolean;
    harness: HarnessKind;
    cliPath: string;
  }) => Promise<ProxyHandle>;
  /** The harness's CLI to run; `onInstalling` fires when Studio is asked to install it. */
  cliPath: (
    harness: HarnessKind,
    cwd: string,
    onInstalling: () => void,
  ) => Promise<{ path: string | null; failure?: string }>;
  /** Is this view visible and focused right now, and tell me when that changes.
   *  Defaults to the document (visibilityState + hasFocus). */
  looking?: LookingSource;
}

export interface LookingSource {
  now(): boolean;
  subscribe(cb: () => void): () => void;
}

/** The page is visible and its window focused (a hidden Studio tab can still say "visible"). */
export const documentLooking: LookingSource = {
  now: () =>
    typeof document !== 'undefined' &&
    document.visibilityState === 'visible' &&
    document.hasFocus(),
  subscribe(cb) {
    if (typeof window === 'undefined') return () => undefined;
    document.addEventListener('visibilitychange', cb);
    window.addEventListener('focus', cb);
    window.addEventListener('blur', cb);
    return () => {
      document.removeEventListener('visibilitychange', cb);
      window.removeEventListener('focus', cb);
      window.removeEventListener('blur', cb);
    };
  },
};

export interface SessionArgs {
  sessionId: string;
  cwd: string;
  resume: boolean;
  /** Absent: Claude. */
  harness?: HarnessKind;
}

export interface SessionController {
  start: () => void;
  refresh: () => void;
  check: (status: LiveStatus) => void;
  dispose: () => void;
  /** Hand the live controller to another view: it publishes there from now on, and
   *  this returns what it shows now. */
  adopt: (onChange: (v: SessionView) => void) => SessionView;
}

const COPY: Record<HarnessKind, { installing: string; notFound: string }> = {
  claude: { installing: CLAUDE_INSTALLING, notFound: CLAUDE_NOT_FOUND },
  codex: { installing: CODEX_INSTALLING, notFound: CODEX_NOT_FOUND },
};

/** Live viewers ping the proxy this often, so it knows someone is watching and
 *  whether they are looking (the proxy treats a report as fresh for 40 s). */
export const PING_MS = 15_000;
/** Re-attach at most this many times when events race the snapshot. */
const MAX_ATTACH_TRIES = 3;

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function createSessionController(
  a: SessionArgs,
  deps: SessionDeps,
  onChange: (v: SessionView) => void,
): SessionController {
  const harness = a.harness ?? 'claude';
  const copy = COPY[harness];
  let notify = onChange;
  let disposed = false;
  let readingHistory = false;
  // A function, so control-flow analysis does not freeze the flag across awaits.
  const dead = (): boolean => disposed;
  let view: SessionView = { snap: null, handle: null };
  let unsubscribe: (() => void) | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  type Reason =
    | 'status'
    | 'heartbeat'
    | 'ping-failed'
    | 'event-gap'
    | 'probe-timeout'
    | 'legacy-status'
    | 'focus'
    | 'send';
  let refreshLive:
    ((reason: Reason, reported?: ChatCursor) => void) | undefined;
  let previousEnd: number | undefined;
  const checkCursor = (
    cursor: ChatCursor,
    reason: 'status' | 'heartbeat',
  ): void => {
    const local = view.snap?.cursor;
    if (view.snap && (local?.run !== cursor.run || local.seq < cursor.seq))
      refreshLive?.(reason, cursor);
  };
  let stopLooking: (() => void) | null = null;

  const publish = (next: SessionView): void => {
    if (dead()) return;
    view = next;
    notify(view);
  };

  /** An error replaces any notice: the session is not opening any more. */
  const publishError = (error: string): void => {
    publish({ snap: view.snap, handle: view.handle, error });
  };

  async function startLive(): Promise<void> {
    const found = await deps.cliPath(harness, a.cwd, () => {
      publish({ ...view, notice: copy.installing });
    });
    if (dead()) return;
    const cli = found.path;
    if (cli === null) {
      publishError(found.failure ?? copy.notFound);
      return;
    }
    // Found: the installing notice is over, back to "Opening session...".
    if (view.notice !== undefined)
      publish({ snap: view.snap, handle: view.handle });
    let handle: ProxyHandle;
    for (;;) {
      try {
        handle = await deps.openProxy({
          sessionId: a.sessionId,
          cwd: a.cwd,
          resume: a.resume,
          harness,
          cliPath: cli,
        });
        break;
      } catch (error) {
        if (!(error instanceof PendingUpgrade)) throw error;
        await error.wait(
          (id, alias) =>
            id === proxyTaskId(harness, a.sessionId) ||
            (harness === 'codex' && alias === a.sessionId),
          (upgrade) => {
            publish({
              snap: null,
              handle: null,
              upgrade,
              notice: upgrade.stopping
                ? 'Stopping the previous task…'
                : 'Waiting for the previous task to finish…',
            });
          },
          dead,
        );
        if (dead()) return;
        publish({ snap: null, handle: null, notice: 'Reconnecting…' });
      }
    }
    if (dead()) return;

    // Legacy tasks can emit while attach() is in flight, and we cannot tell whether
    // each is already inside the snapshot. Applying them on top of the snapshot
    // could regress state (an old 'running' over a newer 'idle'), so instead we
    // note that something arrived and RE-ATTACH: the new snapshot is at least as
    // new as every event seen. After the snapshot is installed, events are folded
    // in live. Only if events keep racing past MAX_ATTACH_TRIES do we fall back to
    // folding the buffered ones over the last snapshot (upserts are idempotent).
    const st: { current: ProxySnapshot | null; buffer: ProxyEvent[] } = {
      current: null,
      buffer: [],
    };
    const remote = handle.id.startsWith('remote:');
    // Tasks survive page upgrades. An older Codex task may have routed
    // parent replies to a synthetic child whose thread is the session itself.
    // Keep its raw cursor intact and repair only the view, without interrupting
    // a real turn or starting another proxy.
    let rootId: string | undefined;
    let recovered: ChatItem[] = [];
    let fromDisk = false;
    let readingRoot = false;
    let reread = false;
    function show(snap: ProxySnapshot, refresh = false): void {
      const root =
        snap.harness === 'codex'
          ? (snap.nestedAgents?.find(isRoot) ?? snap.items.find(isRoot))
          : undefined;
      function isRoot(item: ChatItem) {
        return item.kind === 'subagent' && item.agentId === snap.sessionId;
      }
      if (rootId !== root?.id) {
        rootId = root?.id;
        recovered = [];
        fromDisk = false;
        refresh = true;
      }
      if (!root) {
        publish({ snap, handle });
        return;
      }
      const items = snap.items.filter((item) => !isRoot(item));
      const ids = new Set(items.map((item) => item.id));
      // Rollout ids differ from live item ids. Only fill gaps in the
      // affected turns, keeping tools, queue and controls from the live task.
      const missing = recovered.filter(
        (item) =>
          !ids.has(item.id) &&
          !isRoot(item) &&
          (!fromDisk ||
            !items.some(
              (live) =>
                live.turn === item.turn &&
                (live.kind === 'user' || live.kind === 'assistant') &&
                live.kind === item.kind &&
                live.text === item.text,
            )),
      );
      const end = items.findIndex(
        (item) => item.kind === 'turnEnd' && item.turn === snap.turn,
      );
      if (fromDisk) {
        for (const row of missing) {
          const at = items.findIndex(
            (i) =>
              i.turn > row.turn ||
              (i.turn === row.turn &&
                (i.kind === 'turnEnd' ||
                  (row.kind === 'user' && i.kind !== 'user'))),
          );
          items.splice(at < 0 ? items.length : at, 0, row);
        }
      } else items.splice(end < 0 ? items.length : end, 0, ...missing);
      publish({
        snap: {
          ...snap,
          items,
          nestedAgents: (snap.nestedAgents ?? []).filter(
            (item) => !isRoot(item),
          ),
        },
        handle,
      });
      if (!refresh || dead()) return;
      if (readingRoot) {
        reread = true;
        return;
      }
      readingRoot = true;
      const before = recovered;
      const readRoot = async () => {
        try {
          const rows = await handle.subagent(root.id);
          if (rows.length || !handle.savedTranscript)
            return { rows, disk: false };
        } catch (error) {
          if (!handle.savedTranscript) throw error;
          console.warn(
            '[chat-sync] Codex child read failed, checking saved conversation',
            {
              task: handle.id,
              error: error instanceof Error ? error.name : 'unknown',
            },
          );
        }
        const saved = await handle.savedTranscript();
        if (saved.sessionId !== snap.sessionId || saved.harness !== 'codex')
          throw new Error('Unexpected saved conversation');
        const rows = saved.items.filter(
          (item) =>
            (item.kind === 'user' || item.kind === 'assistant') &&
            item.turn >= root.turn &&
            item.turn <= snap.turn,
        );
        return { rows, disk: true };
      };
      void readRoot()
        .then(({ rows, disk }) => {
          if (!rows.length && recovered.length) return;
          if (!dead() && rootId === root.id && st.current) {
            // A native event can overtake the transcript read.
            const merged = new Map(rows.map((item) => [item.id, item]));
            if (before !== recovered) {
              const old = new Set(before);
              for (const item of recovered)
                if (!old.has(item)) merged.set(item.id, item);
            }
            fromDisk = disk;
            recovered = [...merged.values()];
            show(st.current);
          }
        })
        .catch(() => {
          console.warn('[chat-sync] could not recover misrouted Codex replies');
        })
        .finally(() => {
          readingRoot = false;
          if (reread && !dead() && st.current) {
            reread = false;
            show(st.current, true);
          }
        });
    }
    // Keep the last contiguous position. A later state update must never mask
    // a dropped message, even when both the task and the view now say idle.
    function fold(snap: ProxySnapshot, e: ProxyEvent): ProxySnapshot | null {
      if (!e.cursor) return applyProxyEvent(snap, e);
      const prev = snap.cursor;
      if (e.cursor.run !== prev?.run) return null;
      if (e.cursor.seq <= prev.seq) return snap;
      if (e.cursor.seq !== prev.seq + 1) return null;
      return { ...applyProxyEvent(snap, e), cursor: e.cursor };
    }
    const looking = deps.looking ?? documentLooking;
    let lastAt = Date.now();
    let lastType: ProxyEvent['type'] | undefined;
    let generation = 0;
    let received: ChatCursor | undefined;
    let visibilityChanges = 0;
    const diagnostic = () => ({
      visibility:
        typeof document === 'undefined' ? undefined : document.visibilityState,
      focused:
        typeof document === 'undefined' ? undefined : document.hasFocus(),
      visibilityChanges,
      received,
      relay: handle.diagnostics?.(),
      task: handle.id,
      generation,
      looking: looking.now(),
      lastType,
      quietMs: Date.now() - lastAt,
      cursor: st.current?.cursor,
      state: st.current?.state,
    });
    let duringRead: ProxyEvent[] | null = null;
    const receive = (e: ProxyEvent): void => {
      if (dead()) return;
      if (e.cursor) received = e.cursor;
      if (e.type === 'subItems' && e.toolUseId === rootId && st.current) {
        const merged = new Map(recovered.map((item) => [item.id, item]));
        for (const item of e.items) merged.set(item.id, item);
        recovered = [...merged.values()];
        show(st.current);
        return;
      }
      if (e.type === 'subItems' && !e.items.some((i) => i.kind === 'subagent'))
        return;
      if (!st.current) {
        st.buffer.push(e);
        return;
      }
      duringRead?.push(e);
      const next = fold(st.current, e);
      if (!next) {
        refreshLive?.('event-gap', e.cursor);
        return;
      }
      if (next === st.current) return;
      lastAt = Date.now();
      lastType = e.type;
      st.current = next;
      show(next, e.type === 'state' && e.state === 'idle');
    };
    const listen = () => {
      generation++;
      unsubscribe = handle.onEvent(receive, () => {
        if (!dead() && looking.now()) refreshLive?.('probe-timeout');
      });
    };
    listen();
    const viewerId = globalThis.crypto.randomUUID();
    let failedPing = false;
    const ping = (): void => {
      const before = st.current;
      handle
        .ping({ viewerId, visible: looking.now() })
        .then((cursor) => {
          if (dead()) return;
          if (failedPing) refreshLive?.('ping-failed');
          failedPing = false;
          if (cursor) checkCursor(cursor, 'heartbeat');
        })
        .catch((e: unknown) => {
          if (dead() || !before || before !== st.current) return;
          failedPing = true;
          refreshLive?.('ping-failed');
          console.warn(
            '[chat-sync] ping failed',
            diagnostic(),
            e instanceof Error ? e.name : 'unknown',
          );
        });
    };
    // A lost completion event otherwise leaves a phone waiting for the
    // entire presence interval. Check sooner only during a visible remote turn.
    let ticks = 0;
    timer = setInterval(
      () => {
        ticks++;
        if (
          !remote ||
          ticks >= 5 ||
          (looking.now() && st.current?.state === 'running')
        ) {
          ticks = 0;
          ping();
        }
      },
      remote ? PING_MS / 5 : PING_MS,
    );
    refreshLive = (reason, reported) => {
      const repair = reason !== 'focus' && reason !== 'send';
      const before = st.current;
      if (!before || dead() || duringRead) return;
      const events: ProxyEvent[] = [];
      duringRead = events;
      // Renew a silent native listener before reading. The phone's listener
      // belongs to the relay and has its own lease and sequence checks.
      const began = Date.now();
      if (repair)
        console.warn('[chat-sync] mismatch', {
          ...diagnostic(),
          reason,
          reported,
        });
      // Never mutate native listener sets inside their delivery loop.
      const read = async () => {
        if (repair && !remote) {
          await Promise.resolve();
          if (dead()) return;
          unsubscribe?.();
          listen();
        }
        return handle.attach();
      };
      read()
        .then((snap) => {
          if (dead() || !snap) return;
          if (!snap.cursor) {
            if (st.current !== before) return;
          } else {
            // A reply can cross subsequent events. Replay only events beyond
            // the snapshot, never an earlier state over a newer one.
            for (const event of events) {
              const next = fold(snap, event);
              if (next === null) break;
              snap = next;
            }
            const current = st.current?.cursor;
            if (
              current &&
              current.run === snap.cursor?.run &&
              current.seq > snap.cursor.seq
            )
              return;
          }
          st.current = snap;
          show(snap, true);
          if (repair || reason === 'send')
            console.info('[chat-sync] snapshot applied', {
              ...diagnostic(),
              reason,
              elapsedMs: Date.now() - began,
              itemsBefore: before.items.length,
              itemsAfter: snap.items.length,
            });
        })
        .catch((e: unknown) => {
          if (dead()) return;
          if (reason === 'ping-failed' && st.current === before)
            publishError('Connection lost. Retrying…');
          console.warn('[chat-sync] refresh failed', {
            ...diagnostic(),
            reason,
            error: e instanceof Error ? e.name : 'unknown',
          });
        })
        .finally(() => {
          duringRead = null;
        });
    };
    let visible = looking.now();
    stopLooking = looking.subscribe(() => {
      visibilityChanges++;
      const next = looking.now();
      if (!visible && next && !remote) refreshLive?.('focus');
      visible = next;
      ping();
    });
    ping();

    let initialGap: ChatCursor | undefined;
    readingHistory = a.resume;
    let snap = await handle.attach();
    for (let i = 1; !dead() && st.buffer.length > 0; i++) {
      if (snap.cursor) {
        // Task positions disambiguate events that crossed the first attach.
        for (const event of st.buffer) {
          const next = fold(snap, event);
          if (next === null) {
            initialGap = event.cursor;
            break;
          }
          snap = next;
        }
        st.buffer = [];
        break;
      }
      if (i >= MAX_ATTACH_TRIES) {
        // 'state' and 'pending' are full replacements, not idempotent: an old one
        // could regress the newest snapshot, so only fold the mergeable kinds.
        for (const e of st.buffer) {
          if (e.type !== 'state' && e.type !== 'pending')
            snap = applyProxyEvent(snap, e);
        }
        st.buffer = [];
        break;
      }
      st.buffer = [];
      snap = await handle.attach();
    }
    if (dead()) return;
    st.current = snap;
    console.info('[chat-sync] attached', diagnostic());
    show(snap, true);
    if (initialGap) refreshLive('event-gap', initialGap);
  }

  // A real protocol mismatch is terminal for this page. Keep the transcript
  // visible behind the platform reload notice and stop retrying the dead link.
  function dispose() {
    if (typeof window !== 'undefined')
      window.removeEventListener('task-upgrade-required', dispose);

    disposed = true;
    if (timer !== null) clearInterval(timer);
    timer = null;
    stopLooking?.();
    stopLooking = null;
    unsubscribe?.();
    unsubscribe = null;
  }

  return {
    check(status) {
      if (dead()) return;
      const ended = status.lastTurnEndedAt;
      const changed = ended !== undefined && ended !== previousEnd;
      previousEnd = ended;
      if (status.cursor) checkCursor(status.cursor, 'status');
      else if (
        view.snap &&
        !view.snap.cursor &&
        (changed ||
          status.state !== view.snap.state ||
          status.pending !== view.snap.pending.length)
      ) {
        // Already-running tasks from older builds have no event numbers.
        refreshLive?.('legacy-status');
      }
    },
    refresh() {
      refreshLive?.('send');
    },
    adopt(cb) {
      notify = cb;
      return view;
    },
    start() {
      if (typeof window !== 'undefined')
        window.addEventListener('task-upgrade-required', dispose, {
          once: true,
        });
      // A native bridge can hang without rejecting. Keep the original
      // in-flight open eligible to succeed until the user explicitly retries.
      const watchdog = setTimeout(() => {
        if (dead() || view.snap || view.notice) return;
        if (readingHistory) {
          publish({ ...view, notice: 'Still loading conversation history…' });
          return;
        }
        console.warn('[chat-sync] opening timed out', {
          harness,
          sessionId: a.sessionId,
        });
        publishError('The agent is taking too long to connect.');
      }, 20000);
      startLive()
        .catch((e: unknown) => {
          publishError(errText(e));
        })
        .finally(() => {
          clearTimeout(watchdog);
        });
    },
    dispose,
  };
}

// ---- composer prefill bus (module level; keyed by session id) ----
export type PrefillMode = 'replace' | 'append';
const prefillListeners = new Map<
  string,
  Set<(text: string, mode: PrefillMode) => void>
>();

export function subscribePrefill(
  sessionId: string,
  cb: (text: string, mode: PrefillMode) => void,
): () => void {
  let set = prefillListeners.get(sessionId);
  if (!set) {
    set = new Set();
    prefillListeners.set(sessionId, set);
  }
  set.add(cb);
  return () => {
    set.delete(cb);
    if (set.size === 0) prefillListeners.delete(sessionId);
  };
}

/** Put text into that session's composer, replacing what is there (no-op when no composer is mounted). */
export function prefillComposer(sessionId: string, text: string): void {
  for (const cb of prefillListeners.get(sessionId) ?? []) cb(text, 'replace');
}

/** Add text to that session's composer after a blank line (or alone when it is empty). */
export function appendComposer(sessionId: string, text: string): void {
  for (const cb of prefillListeners.get(sessionId) ?? []) cb(text, 'append');
}

/** What the composer holds after an append: the current text, a blank line, the new text. */
export function joinAppend(cur: string, text: string): string {
  const base = cur.replace(/\n+$/, '');
  return base.trim() === '' ? text : `${base}\n\n${text}`;
}

const DRAFT_PREFIX = 'ugly-code:draft:';

/** Park a message for another session; its page appends it to the composer when it opens. */
export function stashDraft(sessionId: string, text: string): void {
  try {
    sessionStorage.setItem(`${DRAFT_PREFIX}${sessionId}`, text);
  } catch {
    // storage unavailable or full: the draft is lost, nothing was sent either way
  }
}

/** Read and remove the parked draft. */
export function takeDraft(sessionId: string): string | null {
  try {
    const key = `${DRAFT_PREFIX}${sessionId}`;
    const v = sessionStorage.getItem(key);
    if (v !== null) sessionStorage.removeItem(key);
    return v;
  } catch {
    return null;
  }
}

const SEND_PREFIX = 'ugly-code:send:';

/** Park a first message for another session; its page sends it once its proxy attaches
 *  (a fork's "What should the fork try?"). Kept in sessionStorage so it survives the
 *  navigation; taken before sending, so a reload never sends it twice. */
export function stashSend(sessionId: string, text: string): void {
  try {
    sessionStorage.setItem(`${SEND_PREFIX}${sessionId}`, text);
  } catch {
    // storage unavailable: the fork opens idle and nothing is sent
  }
}

/** Read and remove the parked first message. */
export function takeSend(sessionId: string): string | null {
  try {
    const key = `${SEND_PREFIX}${sessionId}`;
    const v = sessionStorage.getItem(key);
    if (v !== null) sessionStorage.removeItem(key);
    return v;
  } catch {
    return null;
  }
}
