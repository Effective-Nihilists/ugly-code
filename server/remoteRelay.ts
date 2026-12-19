// Phone access relay (shared by the Node and Workers entries). The server stores
// only which computers belong to which user, and passes frames between a user's
// own sockets: a phone's call to the computer link, its reply, and session events.
// Every endpoint that names a computer first checks it belongs to the caller, and
// a frame is only ever delivered to the caller's own sockets. Frames are never
// logged or stored.
import {
  MAX_CALL_BYTES,
  MAX_FRAME_BYTES,
  RELAY_TAG,
  jsonBytes,
  type RelayFrame,
  type RemoteCallInput,
  type RemoteComputer,
  type RemoteEventInput,
  type RemoteReplyInput,
} from '../shared/harness/remote';

export interface ComputerRow {
  _id: string;
  userId: string;
  name: string;
  lastSeen: number;
}

export interface PushText {
  title: string;
  body: string;
  computerId: string;
  sessionId: string;
}

export interface RelayDeps {
  getComputer(id: string): Promise<ComputerRow | null>;
  putComputer(row: ComputerRow): Promise<void>;
  deleteComputer(id: string): Promise<void>;
  listComputers(userId: string): Promise<ComputerRow[]>;
  /** Push one frame to every open socket of this user. Resolves to the count, or null when unknown. */
  deliver(userId: string, frame: RelayFrame): Promise<number | null>;
  /** Out-of-band push to this user's devices. */
  push(userId: string, text: PushText): Promise<boolean>;
  /** The error a refused caller gets (401 on Node via RouterAuthError). */
  forbidden(message: string): Error;
  now(): number;
}

export const FORBIDDEN_COMPUTER = 'Forbidden: this computer is not linked to your account';

export function makeRemoteRelayHandlers(d: RelayDeps) {
  /** The caller's own computer, or the forbidden error (also for an unknown id). */
  const owned = async (userId: string, computerId: string): Promise<ComputerRow> => {
    const row = await d.getComputer(computerId);
    if (row?.userId !== userId) throw d.forbidden(FORBIDDEN_COMPUTER);
    return row;
  };

  const sizeCheck = (v: unknown, max: number, what: string): void => {
    if (jsonBytes(v) > max) throw new Error(`The ${what} is too large to relay`);
  };

  return {
    async remoteRegisterComputer(userId: string, input: { computerId: string; name: string }): Promise<{ ok: boolean }> {
      const row = await d.getComputer(input.computerId);
      if (row !== null && row.userId !== userId) throw d.forbidden('Forbidden: this computer id belongs to another account');
      await d.putComputer({ _id: input.computerId, userId, name: input.name, lastSeen: d.now() });
      return { ok: true };
    },

    async remoteForgetComputer(userId: string, input: { computerId: string }): Promise<{ ok: boolean }> {
      await owned(userId, input.computerId);
      await d.deleteComputer(input.computerId);
      return { ok: true };
    },

    async remoteComputers(userId: string): Promise<{ computers: RemoteComputer[] }> {
      const rows = await d.listComputers(userId);
      return {
        computers: rows
          .filter((r) => r.userId === userId)
          .map((r) => ({ computerId: r._id, name: r.name, lastSeen: r.lastSeen }))
          .sort((a, b) => b.lastSeen - a.lastSeen),
      };
    },

    async remoteCall(userId: string, input: RemoteCallInput): Promise<{ delivered: number | null }> {
      sizeCheck(input, MAX_CALL_BYTES, 'request');
      await owned(userId, input.computerId);
      const delivered = await d.deliver(userId, { r: RELAY_TAG, kind: 'call', ...input });
      return { delivered };
    },

    async remoteReply(userId: string, input: RemoteReplyInput): Promise<{ ok: boolean }> {
      sizeCheck(input, MAX_FRAME_BYTES, 'reply');
      await owned(userId, input.computerId);
      await d.deliver(userId, { r: RELAY_TAG, kind: 'reply', ...input });
      return { ok: true };
    },

    async remoteEvent(userId: string, input: RemoteEventInput): Promise<{ ok: boolean }> {
      sizeCheck(input, MAX_FRAME_BYTES, 'event');
      await owned(userId, input.computerId);
      await d.deliver(userId, { r: RELAY_TAG, kind: 'event', ...input });
      return { ok: true };
    },

    async remoteNotify(userId: string, input: { computerId: string; sessionId: string }): Promise<{ sent: boolean }> {
      const row = await owned(userId, input.computerId);
      // No session content: the push provider and the short link keep what they are given.
      const sent = await d.push(userId, {
        title: 'Claude is waiting for you',
        body: `A session on ${row.name} needs your answer.`,
        computerId: input.computerId,
        sessionId: input.sessionId,
      });
      return { sent };
    },
  };
}
