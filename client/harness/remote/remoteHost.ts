// The computer link's brain (runs in the harness-index task). It answers phone
// calls for this computer, forwards session calls to the session's own proxy task
// (the same task the desktop page talks to), streams that proxy's events to the
// relay while a phone holds a lease, and pushes a notification when a session has
// waited with nobody looking. All I/O is injected so it is tested with fakes.
import {
  AnswerPayloadSchema,
  MAX_FRAME_BYTES,
  PAIR_NEEDED,
  PingPayloadSchema,
  SendPayloadSchema,
  StartPayloadSchema,
  jsonBytes,
  trimItem,
  trimPending,
  trimSnapshot,
  type Device,
  type RelayFrame,
  type RemoteSessionRow,
  type RemoteSnapshot,
} from '../../../shared/harness/remote';
import {
  ProxySnapshotSchema,
  StatusSchema,
} from '../../../shared/harness/schemas';
import type {
  PendingApproval,
  ProxyEvent,
} from '../../../shared/harness/types';
import { createNotifyPolicy, type LivePresence } from './notifyPolicy';
import type { LinkTransport } from './relayLink';
import type { Computer } from './computerIdentity';

export interface HostTasks {
  /** Session ids with a running proxy task on this computer. */
  liveSessions(): Promise<string[]>;
  call(sessionId: string, method: string, payload?: unknown): Promise<unknown>;
  /** Proxy events of one session (task event `proxy`). */
  listen(sessionId: string, cb: (e: ProxyEvent) => void): () => void;
  /** Start (or reuse) the session's proxy, resuming its transcript. */
  start(sessionId: string): Promise<void>;
}

/** Decides whether a phone (browser) may use this computer. Only allowed phones are
 *  served; any other call records a request the desktop user allows or denies. */
export interface PairingGate {
  /** 'new': first time asked (the desktop gets a push); 'waiting': already asked. */
  check(device: Device, now: number): 'allowed' | 'new' | 'waiting' | 'denied';
}

export { PAIR_NEEDED };
export const TOO_LARGE =
  'This is too large to show on the phone. Open it on the computer.';

/** A phone that stops pinging for this long stops getting events. */
export const LEASE_MS = 45_000;
/** Streaming text goes out at most this often (two a second per session keeps a few
 *  streaming sessions well under the relay's per-user event rate limit). */
export const STREAM_EVERY_MS = 500;
/** Re-register (updates lastSeen) this often while connected. */
const REGISTER_EVERY_MS = 30 * 60_000;

interface Lease {
  viewers: Map<string, number>;
  unlisten: () => void;
  streamText: string | null;
  streamTimer: ReturnType<typeof setTimeout> | null;
}

export interface RemoteHost {
  tick(): Promise<void>;
  /** Register (again) with the server, e.g. after a rename. */
  register(): Promise<void>;
  stop(): void;
  status(): {
    connected: boolean;
    registered: boolean;
    error?: string;
    watching: number;
  };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Events for the phone: long tool output and inputs cut, like a snapshot. */
function trimEvent(e: ProxyEvent): ProxyEvent {
  if (e.type === 'items')
    return { ...e, items: e.items.map((it) => trimItem(it).item) };
  if (e.type === 'pending')
    return { ...e, pending: oneTimeOnly(trimPending(e.pending).pending) };
  return e;
}

/** A phone can allow once, never "always": permanent rules are set at the desk. */
function oneTimeOnly(p: PendingApproval[]): PendingApproval[] {
  return p.map((a) => (a.canAlwaysAllow ? { ...a, canAlwaysAllow: false } : a));
}

export function createRemoteHost(o: {
  link: LinkTransport;
  computer: () => Computer;
  tasks: HostTasks;
  listRows(): Promise<RemoteSessionRow[]>;
  pairing: PairingGate;
  /** This run's id (sequence numbers restart with each run). */
  run?: string;
  now(): number;
  log?: (m: string) => void;
}): RemoteHost {
  const log =
    o.log ??
    ((m: string): void => {
      console.warn(m);
    });
  const leases = new Map<string, Lease>();
  const seqs = new Map<string, number>();
  /** Events of one session leave in order. */
  const chains = new Map<string, Promise<void>>();
  const policy = createNotifyPolicy();
  const run = o.run ?? globalThis.crypto.randomUUID();
  let registered = false;
  let lastRegister = 0;
  let error: string | undefined;
  let stopped = false;

  const register = async (): Promise<void> => {
    const c = o.computer();
    try {
      await o.link.post('remoteRegisterComputer', {
        computerId: c.id,
        name: c.name,
      });
      registered = true;
      lastRegister = o.now();
      error = undefined;
    } catch (e) {
      registered = false;
      error = errText(e);
      log(`remote: registering this computer failed: ${error}`);
    }
  };

  const reply = async (
    f: Extract<RelayFrame, { kind: 'call' }>,
    r: { ok: true; result: unknown } | { ok: false; error: string },
  ): Promise<void> => {
    const base = {
      computerId: f.computerId,
      callId: f.callId,
      viewerId: f.viewerId,
    };
    let input: Record<string, unknown> = r.ok
      ? { ...base, ok: true, result: r.result }
      : { ...base, ok: false, error: r.error.slice(0, 2000) };
    if (jsonBytes(input) > MAX_FRAME_BYTES) {
      log(`remote: the ${f.method} reply was too large to relay`);
      input = { ...base, ok: false, error: TOO_LARGE };
    }
    try {
      await o.link.post('remoteReply', input);
    } catch (e) {
      log(`remote: reply to ${f.method} failed: ${errText(e)}`);
    }
  };

  const sendEvent = (sessionId: string, event: ProxyEvent): void => {
    const seq = (seqs.get(sessionId) ?? 0) + 1;
    seqs.set(sessionId, seq);
    const input = {
      computerId: o.computer().id,
      sessionId,
      run,
      seq,
      event: trimEvent(event),
    };
    const prev = chains.get(sessionId) ?? Promise.resolve();
    const next = prev.then(async () => {
      if (jsonBytes(input) > MAX_FRAME_BYTES) {
        // Skipped: the phone sees the gap in seq and attaches again.
        log(`remote: an event for ${sessionId} was too large to relay`);
        return;
      }
      try {
        await o.link.post('remoteEvent', input);
      } catch (e) {
        log(`remote: event for ${sessionId} not relayed: ${errText(e)}`);
      }
    });
    chains.set(sessionId, next);
  };

  const flushStream = (sessionId: string, l: Lease): void => {
    if (l.streamText === null) return;
    const text = l.streamText;
    l.streamText = null;
    sendEvent(sessionId, { type: 'streaming', text });
  };

  const onProxyEvent = (sessionId: string, e: ProxyEvent): void => {
    const l = leases.get(sessionId);
    if (!l || e.type === 'subItems') return; // sub-agent messages stay on this computer
    if (e.type === 'streaming') {
      l.streamText = e.text;
      if (l.streamTimer !== null) return;
      flushStream(sessionId, l);
      l.streamTimer = setTimeout(function again() {
        l.streamTimer = null;
        if (l.streamText !== null) {
          flushStream(sessionId, l);
          l.streamTimer = setTimeout(again, STREAM_EVERY_MS);
        }
      }, STREAM_EVERY_MS);
      return;
    }
    flushStream(sessionId, l); // keep order: the text before what follows it
    sendEvent(sessionId, e);
  };

  const holdLease = (sessionId: string, viewerId: string): void => {
    let l = leases.get(sessionId);
    if (!l) {
      const lease: Lease = {
        viewers: new Map(),
        unlisten: () => undefined,
        streamText: null,
        streamTimer: null,
      };
      leases.set(sessionId, lease);
      lease.unlisten = o.tasks.listen(sessionId, (e) => {
        onProxyEvent(sessionId, e);
      });
      l = lease;
    }
    l.viewers.set(viewerId, o.now() + LEASE_MS);
  };

  const dropLease = (sessionId: string, l: Lease): void => {
    l.unlisten();
    if (l.streamTimer !== null) clearTimeout(l.streamTimer);
    leases.delete(sessionId);
  };

  const notRunning = (): string =>
    `This session is not running on ${o.computer().name}.`;

  const handleSession = async (
    f: Extract<RelayFrame, { kind: 'call' }>,
    sessionId: string,
  ): Promise<unknown> => {
    const live = await o.tasks.liveSessions();
    if (!live.includes(sessionId)) throw new Error(notRunning());
    switch (f.method) {
      case 'attach': {
        holdLease(sessionId, f.viewerId);
        const r = ProxySnapshotSchema.safeParse(
          await o.tasks.call(sessionId, 'attach'),
        );
        if (!r.success)
          throw new Error('The session sent a malformed snapshot.');
        let max = 150;
        let t = trimSnapshot(r.data, max);
        while (jsonBytes(t.snap) > MAX_FRAME_BYTES - 2048 && max > 5) {
          max = Math.floor(max / 2);
          t = trimSnapshot(r.data, max, 500);
        }
        const out: RemoteSnapshot = {
          snap: { ...t.snap, pending: oneTimeOnly(t.snap.pending) },
          seq: seqs.get(sessionId) ?? 0,
          run,
          trimmed: t.trimmed,
        };
        return out;
      }
      case 'send': {
        const p = SendPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad send request');
        return o.tasks.call(sessionId, 'send', { text: p.data.text });
      }
      case 'answer': {
        const p = AnswerPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad answer request');
        const d = p.data.decision;
        // One-time only from a phone: an "always" is dropped, never forwarded.
        const decision =
          d.behavior === 'allow'
            ? {
                behavior: 'allow' as const,
                ...(d.answers !== undefined ? { answers: d.answers } : {}),
              }
            : d;
        return o.tasks.call(sessionId, 'answer', {
          approvalId: p.data.approvalId,
          decision,
        });
      }
      case 'interrupt':
        return o.tasks.call(sessionId, 'interrupt');
      case 'ping': {
        const p = PingPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad ping request');
        holdLease(sessionId, f.viewerId);
        await o.tasks.call(sessionId, 'ping', {
          viewerId: f.viewerId,
          visible: p.data.visible,
          remote: true,
        });
        return { ok: true };
      }
      default:
        throw new Error(`Unknown session method: ${f.method}`);
    }
  };

  const handleCall = async (
    f: Extract<RelayFrame, { kind: 'call' }>,
  ): Promise<void> => {
    const gate = o.pairing.check(f.device, o.now());
    if (gate !== 'allowed') {
      if (gate === 'new') {
        // Ask on the desktop (a needs-you card there, and a push like any needs-you).
        void o.link
          .post('remoteNotify', { computerId: o.computer().id, kind: 'pair' })
          .catch((e: unknown) => {
            log(`remote: pairing push failed: ${errText(e)}`);
          });
      }
      await reply(f, { ok: false, error: PAIR_NEEDED });
      return;
    }
    try {
      let result: unknown;
      if (f.method === 'list') {
        const c = o.computer();
        result = {
          computer: { id: c.id, name: c.name },
          sessions: await o.listRows(),
        };
      } else if (f.method === 'start') {
        const p = StartPayloadSchema.safeParse(f.payload);
        if (!p.success) throw new Error('Bad start request');
        await o.tasks.start(p.data.sessionId);
        result = { ok: true };
      } else {
        if (f.sessionId === undefined)
          throw new Error(`${f.method} needs a session`);
        result = await handleSession(f, f.sessionId);
      }
      await reply(f, { ok: true, result });
    } catch (e) {
      await reply(f, { ok: false, error: errText(e) });
    }
  };

  const offFrame = o.link.onFrame((f) => {
    // Only calls for this computer. The frame came through our own user's socket,
    // and the server already checked the computer is that user's.
    if (stopped || f.kind !== 'call' || f.computerId !== o.computer().id)
      return;
    void handleCall(f);
  });
  const offOpen = o.link.onOpen(() => {
    void register();
  });

  return {
    async tick() {
      if (stopped) return;
      const now = o.now();
      for (const [sid, l] of leases) {
        for (const [vid, until] of l.viewers)
          if (until <= now) l.viewers.delete(vid);
        if (l.viewers.size === 0) dropLease(sid, l);
      }
      if (
        o.link.state() === 'open' &&
        (!registered || now - lastRegister > REGISTER_EVERY_MS)
      )
        await register();
      // Push decisions from every live proxy's presence.
      let live: string[];
      try {
        live = await o.tasks.liveSessions();
      } catch (e) {
        log(`remote: listing live sessions failed: ${errText(e)}`);
        return;
      }
      const presence: LivePresence[] = [];
      for (const sessionId of live) {
        try {
          const r = StatusSchema.safeParse(
            await o.tasks.call(sessionId, 'status'),
          );
          if (!r.success) continue;
          const s = r.data;
          presence.push({
            sessionId,
            pending: s.pending,
            ...(s.needsYouSince !== undefined
              ? { needsYouSince: s.needsYouSince }
              : {}),
            ...(s.lastLookedAt !== undefined
              ? { lastLookedAt: s.lastLookedAt }
              : {}),
            ...(s.lookingNow !== undefined ? { lookingNow: s.lookingNow } : {}),
          });
        } catch {
          /* a busy proxy answers next tick */
        }
      }
      for (const sessionId of policy.decide(now, presence)) {
        try {
          await o.link.post('remoteNotify', {
            computerId: o.computer().id,
            sessionId,
          });
        } catch (e) {
          log(`remote: push for ${sessionId} failed: ${errText(e)}`);
        }
      }
    },
    register,
    stop() {
      stopped = true;
      offFrame();
      offOpen();
      for (const [sid, l] of leases) dropLease(sid, l);
    },
    status() {
      return {
        connected: o.link.state() === 'open',
        registered,
        ...(error !== undefined ? { error } : {}),
        watching: [...leases.values()].reduce((n, l) => n + l.viewers.size, 0),
      };
    },
  };
}
