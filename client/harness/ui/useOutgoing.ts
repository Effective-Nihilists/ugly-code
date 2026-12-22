import React from 'react';
import type { SessionView } from './sessionController';
import type { ProxyHandle } from '../proxy/proxyClient';
import type { ProxySnapshot } from '../../../shared/harness/types';
export interface Outgoing {
  id: string;
  text: string;
  previous: Set<string>;
  queuedBefore: number;
  accepted: boolean;
}

/** Do not mistake an older copy of the same prompt for this send. */
function echoed(snap: ProxySnapshot, message: Outgoing): boolean {
  return (
    snap.items.some(
      (i) =>
        i.kind === 'user' &&
        (i.text === message.text ||
          (i.text.endsWith('...') &&
            i.text.length >= 503 &&
            message.text.startsWith(i.text.slice(0, -3)))) &&
        !message.previous.has(i.id),
    ) ||
    snap.queued.filter((q) => q === message.text).length > message.queuedBefore
  );
}

export function useOutgoing(view: SessionView, refresh: () => void) {
  // Keep the local bubble across reconnects. Only the desktop can confirm
  // delivery, and a lost event should trigger a read, never another send.
  const [outgoing, setOutgoing] = React.useState<Outgoing[]>([]);
  const { snap, handle } = view;
  React.useEffect(() => {
    if (!snap || !outgoing.length) return;
    const left = outgoing.filter((m) => !echoed(snap, m));
    if (left.length !== outgoing.length) setOutgoing(left);
  }, [snap, outgoing]);
  const missing = outgoing.find((m) => m.accepted)?.id;
  React.useEffect(() => {
    if (!missing) return undefined;
    const timeout = window.setTimeout(() => {
      refresh();
    }, 2000);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [missing, refresh]);
  const track = React.useCallback(
    async <T>(text: string, transmit: () => Promise<T>) => {
      if (!snap) return transmit();
      const id = crypto.randomUUID();
      const previous = new Set(
        snap.items.filter((i) => i.kind === 'user').map((i) => i.id),
      );
      const queuedBefore = snap.queued.filter((q) => q === text).length;
      setOutgoing((prev) => [
        ...prev,
        { id, text, previous, queuedBefore, accepted: false },
      ]);
      try {
        const reply = await transmit();
        // Slash commands may produce no user row at all.
        setOutgoing((prev) =>
          text.startsWith('/')
            ? prev.filter((m) => m.id !== id)
            : prev.map((m) => (m.id === id ? { ...m, accepted: true } : m)),
        );
        return reply;
      } catch (e) {
        setOutgoing((prev) => prev.filter((m) => m.id !== id));
        throw e;
      }
    },
    [snap],
  );
  const tracked = React.useMemo(() => {
    if (!handle || !snap) return handle;
    const send: ProxyHandle['send'] = (text) =>
      track(text, () => handle.send(text));
    const steer = handle.steerQueued?.bind(handle);
    if (!steer) return { ...handle, send };
    const steerQueued: NonNullable<ProxyHandle['steerQueued']> = async (
      index,
      token,
    ) => {
      const text = snap.queued[index];
      if (!text || snap.steerToken !== token)
        throw new Error('The queue changed. Check it and try again.');
      try {
        // Composer keeps the pending message visible in its queue row.
        await steer(index, token);
      } finally {
        // Acknowledgement and queue events travel separately. Reconcile a
        // stale queue even when the user message already appeared.
        refresh();
      }
    };
    return { ...handle, send, steerQueued };
  }, [handle, snap, refresh, track]);
  return {
    ...view,
    handle: tracked,
    track,
    outgoing: snap ? outgoing.filter((m) => !echoed(snap, m)) : [],
  };
}
