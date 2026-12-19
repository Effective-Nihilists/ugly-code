// The phone's side of the relay (runs in a page). Calls go out as
// `POST /api/remoteCall` with the page's session cookie; replies and session
// events arrive on the page's own app socket as `pushNotification` frames (the
// framework re-dispatches them as the window event `push-notification-received`).
import { z } from 'zod';
import {
  RELAY_TAG,
  RelayFrameSchema,
  type Device,
  type RelayFrame,
} from '../../../shared/harness/remote';
import type { ProxyEvent } from '../../../shared/harness/types';

export const CALL_TIMEOUT_MS = 12_000;
export const NOT_CONNECTED =
  'Your computer is not connected. Open ugly-code in Ugly Studio on it.';
export const NO_ANSWER =
  'Your computer did not answer. Check that it is awake and Ugly Studio is running.';

export interface RelayIo {
  post(name: string, input: unknown): Promise<unknown>;
  /** Raw pushNotification payloads for this user. */
  subscribe(cb: (data: unknown) => void): () => void;
  newId(): string;
  /** This phone (browser): sent with every call so the computer can pair it. */
  device: Device;
}

export interface PageRelay {
  readonly viewerId: string;
  call<S extends z.ZodType>(
    computerId: string,
    method: string,
    o: { sessionId?: string; payload?: unknown; timeoutMs?: number },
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
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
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
          reject(new Error(NO_ANSWER));
        }, o.timeoutMs ?? CALL_TIMEOUT_MS);
        pending.set(callId, {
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
      try {
        const sent = DeliveredSchema.safeParse(
          await io.post('remoteCall', {
            computerId,
            callId,
            viewerId,
            device: io.device,
            method,
            ...(o.sessionId !== undefined ? { sessionId: o.sessionId } : {}),
            ...(o.payload !== undefined ? { payload: o.payload } : {}),
          }),
        );
        // Workers says how many sockets got it (null on Node): none means nobody is listening.
        if (sent.success && sent.data.delivered === 0)
          throw new Error(NOT_CONNECTED);
      } catch (e) {
        pending
          .get(callId)
          ?.reject(e instanceof Error ? e : new Error(String(e)));
        pending.delete(callId);
      }
      const raw = await answer;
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
      const res = await fetch(`/api/${name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ input }),
      });
      const parsed = ApiReplySchema.safeParse(
        await res.json().catch(() => ({})),
      );
      const body = parsed.success ? parsed.data : {};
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
    device: thisDevice(),
  };
}

const DEVICE_KEY = 'ugly-code.phone-device';
const DeviceIdSchema = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);

/** A short "<browser> on <device>" for the computer's "Allow this phone?" card. */
export function deviceLabel(ua: string): string {
  const has = (...words: string[]): boolean =>
    words.some((w) => ua.includes(w));
  const os = has('iPhone')
    ? 'iPhone'
    : has('iPad')
      ? 'iPad'
      : has('Android')
        ? 'Android'
        : has('Macintosh', 'Mac OS X')
          ? 'Mac'
          : has('Windows')
            ? 'Windows'
            : has('Linux')
              ? 'Linux'
              : null;
  const browser = has('Edg/')
    ? 'Edge'
    : has('Firefox/', 'FxiOS')
      ? 'Firefox'
      : has('Chrome/', 'CriOS')
        ? 'Chrome'
        : has('Safari/')
          ? 'Safari'
          : null;
  if (os === null && browser === null) return 'A browser';
  return `${browser ?? 'A browser'} on ${os ?? 'an unknown device'}`;
}

/** This browser's random id, kept in localStorage (never sent anywhere but the relay). */
function thisDevice(): Device {
  let id: string | null = null;
  try {
    const stored = DeviceIdSchema.safeParse(localStorage.getItem(DEVICE_KEY));
    id = stored.success ? stored.data : null;
    if (id === null) {
      id = globalThis.crypto.randomUUID();
      localStorage.setItem(DEVICE_KEY, id);
    }
  } catch {
    id ??= globalThis.crypto.randomUUID(); // storage blocked: a new phone each visit
  }
  return { id, label: deviceLabel(navigator.userAgent) };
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
