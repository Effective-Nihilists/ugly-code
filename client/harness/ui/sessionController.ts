// Framework-free core of useProxySession, so it can be unit tested without a DOM
// renderer. A controller owns one session view: live (attach to the proxy task and
// fold its events) or watch (poll the transcript read-only). It is created by the
// hook per (sessionId, mode) and disposed on unmount or when either changes.
import { applyProxyEvent, type ProxyHandle } from '../proxy/proxyClient';
import type { ChatItem, ProxyEvent, ProxySnapshot } from '../../../shared/harness/types';

export interface HistoryStamp {
  size: number;
  mtimeMs: number;
}
export type HistoryRead = { items: ChatItem[]; turn: number; stamp?: HistoryStamp } | 'unchanged';

export interface SessionView {
  snap: ProxySnapshot | null;
  handle: ProxyHandle | null;
  readOnly: boolean;
  error?: string;
}

export interface SessionDeps {
  openProxy: (o: { sessionId: string; cwd: string; resume: boolean; claudePath: string }) => Promise<ProxyHandle>;
  /** With `since`, returns 'unchanged' when the transcript's size and mtime are the same. */
  readHistory: (sessionId: string, cwd: string, since?: HistoryStamp) => Promise<HistoryRead>;
  claudePath: (cwd: string) => Promise<string | null>;
  isVisible: () => boolean;
}

export interface SessionArgs {
  sessionId: string;
  cwd: string;
  mode: 'live' | 'watch';
  resume: boolean;
}

export const WATCH_POLL_MS = 2000;
/** Live viewers ping the proxy this often, so it knows someone is watching. */
export const PING_MS = 60_000;
/** Re-attach at most this many times when events race the snapshot. */
const MAX_ATTACH_TRIES = 3;

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function watchSnapshot(a: SessionArgs, r: { items: ChatItem[]; turn: number }): ProxySnapshot {
  return {
    sessionId: a.sessionId, cwd: a.cwd, harness: 'claude', state: 'idle', items: r.items, pending: [],
    streamingText: '', usage: {}, slashCommands: [], model: '', turn: r.turn, queued: [],
  };
}

export function createSessionController(
  a: SessionArgs,
  deps: SessionDeps,
  onChange: (v: SessionView) => void,
): { start: () => void; dispose: () => void } {
  let disposed = false;
  // A function, so control-flow analysis does not freeze the flag across awaits.
  const dead = (): boolean => disposed;
  let view: SessionView = { snap: null, handle: null, readOnly: a.mode === 'watch' };
  let unsubscribe: (() => void) | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const publish = (next: SessionView): void => {
    if (dead()) return;
    view = next;
    onChange(view);
  };

  async function startLive(): Promise<void> {
    const claude = await deps.claudePath(a.cwd);
    if (dead()) return;
    if (claude === null) {
      publish({ ...view, error: 'Claude Code was not found on this computer. Install it from claude.com/claude-code, then reopen this session.' });
      return;
    }
    const handle = await deps.openProxy({ sessionId: a.sessionId, cwd: a.cwd, resume: a.resume, claudePath: claude });
    if (dead()) return;

    // Events can arrive while attach() is in flight, and we cannot tell whether
    // each is already inside the snapshot. Applying them on top of the snapshot
    // could regress state (an old 'running' over a newer 'idle'), so instead we
    // note that something arrived and RE-ATTACH: the new snapshot is at least as
    // new as every event seen. After the snapshot is installed, events are folded
    // in live. Only if events keep racing past MAX_ATTACH_TRIES do we fall back to
    // folding the buffered ones over the last snapshot (upserts are idempotent).
    const st: { current: ProxySnapshot | null; buffer: ProxyEvent[] } = { current: null, buffer: [] };
    unsubscribe = handle.onEvent((e) => {
      if (dead()) return;
      if (st.current === null) {
        st.buffer.push(e);
        return;
      }
      st.current = applyProxyEvent(st.current, e);
      publish({ snap: st.current, handle, readOnly: false });
    });

    timer = setInterval(() => {
      handle.ping().catch((e: unknown) => {
        console.warn('harness: ping failed', e);
      });
    }, PING_MS);

    let snap = await handle.attach();
    for (let i = 1; !dead() && st.buffer.length > 0; i++) {
      if (i >= MAX_ATTACH_TRIES) {
        // 'state' and 'pending' are full replacements, not idempotent: an old one
        // could regress the newest snapshot, so only fold the mergeable kinds.
        for (const e of st.buffer) {
          if (e.type !== 'state' && e.type !== 'pending') snap = applyProxyEvent(snap, e);
        }
        st.buffer = [];
        break;
      }
      st.buffer = [];
      snap = await handle.attach();
    }
    if (dead()) return;
    st.current = snap;
    publish({ snap, handle, readOnly: false });
  }

  function startWatch(): void {
    let inFlight = false;
    let stamp: HistoryStamp | undefined;
    const read = async (): Promise<void> => {
      if (inFlight) return;
      inFlight = true;
      try {
        const r = await deps.readHistory(a.sessionId, a.cwd, stamp);
        if (r === 'unchanged') return;
        stamp = r.stamp;
        publish({ snap: watchSnapshot(a, r), handle: null, readOnly: true });
      } catch (e) {
        publish({ ...view, error: errText(e) });
      } finally {
        inFlight = false;
      }
    };
    void read();
    timer = setInterval(() => {
      if (deps.isVisible()) void read();
    }, WATCH_POLL_MS);
  }

  return {
    start() {
      if (a.mode === 'watch') {
        startWatch();
        return;
      }
      startLive().catch((e: unknown) => {
        publish({ ...view, error: errText(e) });
      });
    },
    dispose() {
      disposed = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
      unsubscribe?.();
      unsubscribe = null;
    },
  };
}

// ---- composer prefill bus (module level; keyed by session id) ----
const prefillListeners = new Map<string, Set<(text: string) => void>>();

export function subscribePrefill(sessionId: string, cb: (text: string) => void): () => void {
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

/** Put text into that session's composer (no-op when no composer is mounted). */
export function prefillComposer(sessionId: string, text: string): void {
  for (const cb of prefillListeners.get(sessionId) ?? []) cb(text);
}
