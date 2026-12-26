// Phone access relay (shared by the Node and Workers entries). The server stores
// only which computers belong to which user, and passes frames between a user's
// own sockets: a phone's call to the computer link, its reply, and session events.
// Every endpoint that names a computer first checks it belongs to the caller, and
// a frame is only ever delivered to the caller's own sockets. Frames are never
// logged or stored.
import taskBuilds from '../shared/TaskBuilds.json';
import { computerStatus } from './remoteOffline';
import {
  MAX_CALL_BYTES,
  MAX_FRAME_BYTES,
  DIRECT_TAG,
  RELAY_TAG,
  jsonBytes,
  type AwayReason,
  type ComputerHealth,
  type RelayFrame,
  type RemoteCallInput,
  type RemoteComputer,
  type RemoteEventInput,
  type RemoteHeartbeatInput,
  type RemoteReplyInput,
} from '../shared/harness/remote';

const buildId = taskBuilds['harness-index'].id;

export interface ComputerRow {
  _id: string;
  userId: string;
  name: string;
  lastSeen: number;
  /** The last heartbeat's checks (states only). */
  health?: ComputerHealth;
  /** The computer said why it left; cleared by its next plain heartbeat. */
  away?: { reason: AwayReason; at: number };
  /** When the user was told it went offline; the next plain heartbeat says it is back. */
  offlineNotifiedAt?: number;
}

export interface NoticeText {
  title: string;
  body: string;
}

export interface PushText {
  title: string;
  body: string;
  computerId: string;
  /** The session to open. */
  sessionId: string;
}

/** A computer not seen for this long is dropped. */
export const COMPUTER_TTL_MS = 30 * 24 * 3600_000;
/** At most this many computers per user; a new one replaces the least recently seen. */
export const MAX_COMPUTERS = 20;

/** Fallback copy when the desktop has no title for the fork. */
export const FORK_DONE_TITLE = 'A fork finished';
export const FORK_DONE_BODY = 'Open it to compare.';

export interface RelayDeps {
  grant?: () => Promise<{ id: string; ticket: string; hostKey: string }>;
  getComputer(id: string): Promise<ComputerRow | null>;
  putComputer(row: ComputerRow): Promise<void>;
  deleteComputer(id: string): Promise<void>;
  listComputers(userId: string): Promise<ComputerRow[]>;
  /** Push one frame to every open socket of this user. Resolves to the count, or null when unknown. */
  deliver(userId: string, frame: RelayFrame): Promise<number | null>;
  /** Out-of-band push to this user's devices. */
  push(userId: string, text: PushText): Promise<boolean>;
  /** A notice about phone access itself (push, else email). Resolves to whether it went out. */
  notify(userId: string, text: NoticeText): Promise<boolean>;
  /** The error a refused caller gets (its message reaches the client). */
  forbidden(message: string): Error;
  now(): number;
}

export const FORBIDDEN_COMPUTER =
  'Forbidden: this computer is not linked to your account';
/** Register refused: the computer link makes itself a new id when it sees this. */
export const FORBIDDEN_TAKEN =
  'Forbidden: this computer id belongs to another account';

export function makeRemoteRelayHandlers(d: RelayDeps) {
  /** The caller's own computer, or the forbidden error (also for an unknown id). */
  const owned = async (
    userId: string,
    computerId: string,
  ): Promise<ComputerRow> => {
    const row = await d.getComputer(computerId);
    if (row?.userId !== userId) throw d.forbidden(FORBIDDEN_COMPUTER);
    return row;
  };

  /** The caller's computers; expired ones are deleted on the way. */
  const live = async (userId: string): Promise<ComputerRow[]> => {
    const rows = (await d.listComputers(userId)).filter(
      (r) => r.userId === userId,
    );
    const cutoff = d.now() - COMPUTER_TTL_MS;
    const keep: ComputerRow[] = [];
    for (const r of rows) {
      if (r.lastSeen < cutoff) await d.deleteComputer(r._id);
      else keep.push(r);
    }
    return keep;
  };

  const sizeCheck = (v: unknown, max: number, what: string): void => {
    if (jsonBytes(v) > max)
      throw new Error(`The ${what} is too large to relay`);
  };

  return {
    async remoteRegisterComputer(
      userId: string,
      input: { computerId: string; name: string },
    ): Promise<{ ok: boolean }> {
      const row = await d.getComputer(input.computerId);
      if (row !== null && row.userId !== userId)
        throw d.forbidden(FORBIDDEN_TAKEN);
      if (row === null) {
        // A new computer: make room under the cap, least recently seen first.
        const mine = (await live(userId)).sort(
          (a, b) => a.lastSeen - b.lastSeen,
        );
        for (const old of mine.slice(
          0,
          Math.max(0, mine.length - (MAX_COMPUTERS - 1)),
        ))
          await d.deleteComputer(old._id);
      }
      // Keep the stored health, away and offline notice: only a heartbeat changes them.
      await d.putComputer({
        ...(row ?? {}),
        _id: input.computerId,
        userId,
        name: input.name,
        lastSeen: d.now(),
      });
      return { ok: true };
    },

    /**
     * Who the caller's token belongs to (the computer link checks its sign-in with
     * it) and the deployed index task build (the link moves itself to a newer bundle).
     */
    remoteWhoAmI(userId: string): Promise<{ userId: string; buildId: string }> {
      return Promise.resolve({ userId, buildId });
    },

    async remoteForgetComputer(
      userId: string,
      input: { computerId: string },
    ): Promise<{ ok: boolean }> {
      await owned(userId, input.computerId);
      await d.deleteComputer(input.computerId);
      return { ok: true };
    },

    async remoteComputers(
      userId: string,
    ): Promise<{ computers: RemoteComputer[] }> {
      const rows = await live(userId);
      return {
        computers: rows
          .map((r) => ({
            computerId: r._id,
            name: r.name,
            lastSeen: r.lastSeen,
            ...computerStatus(r, d.now()),
            ...(r.health ? { tz: r.health.tz } : {}),
          }))
          .sort((a, b) => b.lastSeen - a.lastSeen),
      };
    },

    async remoteHeartbeat(
      userId: string,
      input: RemoteHeartbeatInput,
    ): Promise<{ ok: boolean }> {
      const row = await owned(userId, input.computerId);
      const now = d.now();
      const back =
        input.away === undefined && row.offlineNotifiedAt !== undefined;
      const { away: _away, offlineNotifiedAt, ...rest } = row;
      await d.putComputer({
        ...rest,
        lastSeen: now,
        health: input.health,
        ...(input.away !== undefined
          ? { away: { reason: input.away, at: now } }
          : {}),
        ...(offlineNotifiedAt !== undefined && !back
          ? { offlineNotifiedAt }
          : {}),
      });
      if (back)
        await d.notify(userId, {
          title: 'Phone access is back',
          body: `${row.name} is back online.`,
        });
      return { ok: true };
    },

    async remotePreviewGrant(userId: string, input: { computerId: string }) {
      await owned(userId, input.computerId);
      if (!d.grant)
        throw new Error('The preview gateway is unavailable on this server.');
      return d.grant();
    },
    async remoteCall(
      userId: string,
      input: RemoteCallInput,
    ): Promise<{ delivered: number | null }> {
      sizeCheck(input, MAX_CALL_BYTES, 'request');
      await owned(userId, input.computerId);
      // The relay may have deployed after both peers connected. Their
      // protocol is checked by the desktop, not selected by this server.
      if (!input.uiBuildId || !/^\d{10,}$/.test(input.uiBuildId))
        throw new Error(
          'CLIENT_UPGRADE_REQUIRED: Reload this page to reconnect.',
        );
      if (input.direct && !input.targetRun)
        throw new Error('Missing desktop link');
      const delivered = await d.deliver(userId, {
        r: input.direct ? DIRECT_TAG : RELAY_TAG,
        kind: 'call',
        ...input,
      });
      return { delivered };
    },

    async remoteReply(
      userId: string,
      input: RemoteReplyInput,
    ): Promise<{ ok: boolean }> {
      sizeCheck(input, MAX_FRAME_BYTES, 'reply');
      await owned(userId, input.computerId);
      await d.deliver(userId, { r: RELAY_TAG, kind: 'reply', ...input });
      return { ok: true };
    },

    async remoteEvent(
      userId: string,
      input: RemoteEventInput,
    ): Promise<{ ok: boolean; delivered: number | null }> {
      sizeCheck(input, MAX_FRAME_BYTES, 'event');
      await owned(userId, input.computerId);
      const delivered = await d.deliver(userId, {
        r: RELAY_TAG,
        kind: 'event',
        ...input,
      });
      return { ok: true, delivered };
    },

    async remoteNotify(
      userId: string,
      input: {
        computerId: string;
        sessionId: string;
        sessionTitle?: string;
        harness?: 'claude' | 'codex';
        kind?: 'needs_you' | 'fork_done' | 'turn_done';
      },
    ): Promise<{ sent: boolean }> {
      await owned(userId, input.computerId);
      const name = input.sessionTitle ?? 'A session';
      if (input.kind === 'fork_done')
        return {
          sent: await d.push(userId, {
            title: FORK_DONE_TITLE,
            body: input.sessionTitle ?? FORK_DONE_BODY,
            computerId: input.computerId,
            sessionId: input.sessionId,
          }),
        };
      const agent = input.harness === 'codex' ? 'Code' : 'Claude';
      const done = input.kind === 'turn_done';
      const sent = await d.push(userId, {
        title: done ? `${agent} finished` : `${agent} is waiting for you`,
        body: done
          ? `${name} finished. Open it to see the result.`
          : `${name} needs your answer.`,
        computerId: input.computerId,
        sessionId: input.sessionId,
      });
      return { sent };
    },
  };
}
