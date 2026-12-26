import { requireTaskReload, taskBuild } from 'ugly-app/native';
import taskBuilds from '../../../shared/TaskBuilds.json';
// The phone's side of the relay (runs in a page). Calls go out as
// `POST /api/remoteCall` with the page's session cookie; replies and session
// events arrive on the page's own app socket as `pushNotification` frames (the
// framework re-dispatches them as the window event `push-notification-received`).
import { z } from 'zod';
import {
  RELAY_TAG,
  RelayFrameSchema,
  type RelayFrame,
} from '../../../shared/harness/remote';
import type { ProxyEvent } from '../../../shared/harness/types';

const buildId = taskBuilds['harness-index'].id;

export const CALL_TIMEOUT_MS = 12_000;
export const NOT_CONNECTED =
  'Your computer is not connected. Open ugly-code in Ugly Studio on it.';
export const NO_ANSWER =
  'Your computer did not answer. Check that it is awake and Ugly Studio is running.';

/** The call may have run: it was sent, and no reply came back. */
export class LostReply extends Error {}

export interface RelayIo {
  post(name: string, input: unknown): Promise<unknown>;
  /** Raw pushNotification payloads for this user. */
  subscribe(cb: (data: unknown) => void): () => void;
  newId(): string;
}

export interface PageRelay {
  readonly viewerId: string;
  call<S extends z.ZodType>(
    computerId: string,
    method: string,
    o: {
      direct?: boolean;
      targetRun?: string;
      sessionId?: string;
      payload?: unknown;
      timeoutMs?: number;
    },
    schema: S,
  ): Promise<z.infer<S>>;
  onEvent(
    computerId: string,
    sessionId: string,
    cb: (seq: number, e: ProxyEvent, run: string) => void,
  ): () => void;
}

const DeliveredSchema = z.object({ delivered: z.number().nullable() });

export function createPageRelay(io: RelayIo): PageRelay {
  const viewerId = io.newId();
  const pending = new Map<
    string,
    {
      resolve: (v: unknown) => void;
      reject: (e: Error) => void;
      attach: boolean;
      fallback?: ReturnType<typeof setTimeout>;
      legacy?: unknown;
    }
  >();
  const eventCbs = new Set<
    (f: Extract<RelayFrame, { kind: 'event' }>) => void
  >();

  io.subscribe((data) => {
    if (
      typeof data !== 'object' ||
      data === null ||
      !('r' in data) ||
      data.r !== RELAY_TAG
    )
      return;
    const r = RelayFrameSchema.safeParse(data);
    if (!r.success) {
      console.error('remote: dropped a malformed relay frame', r.error.message);
      return;
    }
    const f = r.data;
    if (f.kind === 'reply') {
      if (f.viewerId !== viewerId) return;
      const p = pending.get(f.callId);
      if (!p) return;
      // Several links may answer discovery. Prefer a link that can receive
      // private calls even when an older responder or an error wins the race.
      if (
        p.attach &&
        !(
          f.ok &&
          z.object({ direct: z.literal(true) }).safeParse(f.result).success
        )
      ) {
        if (f.ok) p.legacy ??= f.result;
        p.fallback ??= setTimeout(() => {
          if (!pending.delete(f.callId)) return;
          if (p.legacy !== undefined) p.resolve(p.legacy);
          else
            p.reject(new Error(f.error ?? 'The session could not be opened.'));
        }, 500);
        return;
      }
      clearTimeout(p.fallback);
      pending.delete(f.callId);
      if (f.ok) p.resolve(f.result);
      else p.reject(new Error(f.error ?? 'The call failed on your computer.'));
    } else if (f.kind === 'event') {
      for (const cb of eventCbs) cb(f);
    }
  });

  return {
    viewerId,
    async call(computerId, method, o, schema) {
      const callId = io.newId();
      const answer = new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(callId);
          reject(new LostReply(NO_ANSWER));
        }, o.timeoutMs ?? CALL_TIMEOUT_MS);
        pending.set(callId, {
          attach: method === 'attach',
          resolve: (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        });
      });
      // Listen for the reply immediately. A stalled HTTP acknowledgement must
      // neither hide a socket reply nor prevent the call deadline from firing.
      const dispatch = async () => {
        const sent = DeliveredSchema.safeParse(
          await io.post('remoteCall', {
            uiBuildId: buildId,
            computerId,
            callId,
            viewerId,
            method,
            ...(o.direct ? { direct: true } : {}),
            ...(o.targetRun ? { targetRun: o.targetRun } : {}),
            ...(o.sessionId !== undefined ? { sessionId: o.sessionId } : {}),
            ...(o.payload !== undefined ? { payload: o.payload } : {}),
          }),
        );
        // Workers says how many sockets got it (null on Node): none means nobody is listening.
        if (sent.success && sent.data.delivered === 0)
          throw new Error(NOT_CONNECTED);
      };
      void dispatch().catch((e: unknown) => {
        pending
          .get(callId)
          ?.reject(e instanceof Error ? e : new Error(String(e)));
        pending.delete(callId);
      });
      const raw = await answer.catch((error: unknown) => {
        if (
          error instanceof Error &&
          error.message.includes('CLIENT_UPGRADE_REQUIRED')
        )
          throw requireTaskReload();
        throw error;
      });
      const r = schema.safeParse(raw);
      if (!r.success) {
        console.error(`remote: malformed ${method} reply`, r.error.message);
        throw new Error(`Your computer sent a malformed ${method} reply.`);
      }
      return r.data;
    },
    onEvent(computerId, sessionId, cb) {
      const fn = (f: Extract<RelayFrame, { kind: 'event' }>): void => {
        if (f.computerId === computerId && f.sessionId === sessionId)
          cb(f.seq, f.event, f.run);
      };
      eventCbs.add(fn);
      return () => eventCbs.delete(fn);
    },
  };
}

const ApiReplySchema = z.object({
  result: z.unknown().optional(),
  error: z.string().optional(),
});

/** The browser's relay: same-origin POSTs with the session cookie, frames from the app socket. */
export function browserRelayIo(): RelayIo {
  return {
    async post(name, input) {
      if (name === 'remoteCall') taskBuild();
      const res = await fetch(`/api/${name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        signal: AbortSignal.timeout(30_000),
        body: JSON.stringify({ input }),
      }).catch((e: unknown) => {
        // The connection dropped, before or after the server had it.
        throw new LostReply(e instanceof Error ? e.message : String(e));
      });
      const parsed = ApiReplySchema.safeParse(
        await res.json().catch(() => ({})),
      );
      const body = parsed.success ? parsed.data : {};
      if (body.error?.includes('CLIENT_UPGRADE_REQUIRED'))
        throw requireTaskReload();
      if (!res.ok || body.error !== undefined)
        throw new Error(
          friendlyError(body.error ?? `Request failed (${res.status})`),
        );
      return body.result;
    },
    subscribe(cb) {
      const on = (e: Event): void => {
        if (e instanceof CustomEvent) cb(e.detail);
      };
      window.addEventListener('push-notification-received', on);
      return () => {
        window.removeEventListener('push-notification-received', on);
      };
    },
    newId: () => globalThis.crypto.randomUUID(),
  };
}

export const NOT_YOURS = 'This computer is not linked to your account.';
export const SIGN_IN_AGAIN = 'You are signed out. Sign in again.';

/** Server refusals and auth errors in words a person can act on. */
export function friendlyError(raw: string): string {
  if (/requires authentication|unauthorized/i.test(raw)) return SIGN_IN_AGAIN;
  if (/forbidden|not linked to your account/i.test(raw)) return NOT_YOURS;
  if (/rate limit/i.test(raw))
    return 'Too many requests. Wait a moment and try again.';
  return raw;
}

let shared: PageRelay | null = null;
/** One relay per page (one viewer id, one frame listener). */
export function pageRelay(): PageRelay {
  shared ??= createPageRelay(browserRelayIo());
  return shared;
}
