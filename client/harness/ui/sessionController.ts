// Framework-free core of useProxySession, so it can be unit tested without a DOM
// renderer. A controller owns one session view: it opens (or reuses) the session's
// proxy task, attaches and folds its events. It is created by the hook per
// (sessionId, cwd, resume, harness) and disposed on unmount or when any of them changes,
// unless it was handed to the page of the same session under its real id (a new Codex
// session: see adopt()).
import { applyProxyEvent, type ProxyHandle } from '../proxy/proxyClient';
import type {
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
  // A function, so control-flow analysis does not freeze the flag across awaits.
  const dead = (): boolean => disposed;
  let view: SessionView = { snap: null, handle: null };
  let unsubscribe: (() => void) | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let refreshLive: (() => void) | undefined;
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
    const handle = await deps.openProxy({
      sessionId: a.sessionId,
      cwd: a.cwd,
      resume: a.resume,
      harness,
      cliPath: cli,
    });
    if (dead()) return;

    // Events can arrive while attach() is in flight, and we cannot tell whether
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
    unsubscribe = handle.onEvent((e) => {
      if (dead()) return;
      // A sub-agent's own messages are for its view; only cards of agents it started matter here.
      if (e.type === 'subItems' && !e.items.some((i) => i.kind === 'subagent'))
        return;
      if (st.current === null) {
        st.buffer.push(e);
        return;
      }
      st.current = applyProxyEvent(st.current, e);
      publish({ snap: st.current, handle });
    });

    const looking = deps.looking ?? documentLooking;
    const viewerId = globalThis.crypto.randomUUID();
    const ping = (): void => {
      handle.ping({ viewerId, visible: looking.now() }).catch((e: unknown) => {
        console.warn('harness: ping failed', e);
      });
    };
    timer = setInterval(ping, PING_MS);
    // A backgrounded desktop can miss the last task event. Keep the current
    // controller and never overwrite events that arrive during a refresh.
    refreshLive = () => {
      const before = st.current;
      if (!before || dead()) return;
      handle
        .attach()
        .then((snap) => {
          if (dead() || st.current !== before) return;
          st.current = snap;
          publish({ snap, handle });
        })
        .catch((e: unknown) => {
          console.warn('harness: refresh failed', e);
        });
    };
    let visible = looking.now();
    stopLooking = looking.subscribe(() => {
      const next = looking.now();
      if (!visible && next && !handle.id.startsWith('remote:')) refreshLive?.();
      visible = next;
      ping();
    });
    ping();

    let snap = await handle.attach();
    for (let i = 1; !dead() && st.buffer.length > 0; i++) {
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
    publish({ snap, handle });
  }

  return {
    refresh() {
      refreshLive?.();
    },
    adopt(cb) {
      notify = cb;
      return view;
    },
    start() {
      startLive().catch((e: unknown) => {
        publishError(errText(e));
      });
    },
    dispose() {
      disposed = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
      stopLooking?.();
      stopLooking = null;
      unsubscribe?.();
      unsubscribe = null;
    },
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
