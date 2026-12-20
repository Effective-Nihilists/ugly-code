// What the phone reads about a computer (online or not, and why), and the sweep
// that tells the user once when a computer has been unreachable for 10 minutes.
import { REGISTER_EVERY_MS } from '../shared/harness/remote';
import type { ComputerRow } from './remoteRelay';

/** A heartbeat this recent means online (the desktop beats every 60 s). */
export const ONLINE_WITHIN_MS = 180_000;
/** Silent this long and the user is told (the sweep runs every 5 minutes). */
export const OFFLINE_NOTICE_AFTER_MS = 600_000;
/**
 * A row that never sent a heartbeat (an index task on a build from before the
 * heartbeat) only re-registers: it is online while its registration is this fresh.
 */
export const LEGACY_ONLINE_WITHIN_MS = REGISTER_EVERY_MS + 5 * 60_000;

export type ComputerReason =
  'asleep' | 'signed_out' | 'claude_signin' | 'restarting' | 'quit' | 'off';

/**
 * Order: a going-away reason the computer sent wins (it is offline from then
 * on, even within 180 s), except that "Restarting" older than 10 minutes means
 * the restart never came back and reads as plain offline; else a row without
 * health (a pre-heartbeat build) is judged by its registration; else silence
 * past 180 s is offline with no reason; else online, with `claude_signin` when
 * Claude is signed out.
 */
export function computerStatus(
  row: ComputerRow,
  now: number,
): { status: 'online' | 'offline'; reason?: ComputerReason } {
  switch (row.away?.reason) {
    case 'sleep':
      return { status: 'offline', reason: 'asleep' };
    case 'signed-out':
      return { status: 'offline', reason: 'signed_out' };
    case 'update':
    case 'shutdown':
      if (now - row.away.at > OFFLINE_NOTICE_AFTER_MS)
        return { status: 'offline' };
      return { status: 'offline', reason: 'restarting' };
    case 'quit':
      return { status: 'offline', reason: 'quit' };
    case 'off':
      return { status: 'offline', reason: 'off' };
    case undefined:
      break;
  }
  if (row.health === undefined)
    return {
      status:
        now - row.lastSeen > LEGACY_ONLINE_WITHIN_MS ? 'offline' : 'online',
    };
  if (now - row.lastSeen > ONLINE_WITHIN_MS) return { status: 'offline' };
  if (row.health.claude === 'signed_out')
    return { status: 'online', reason: 'claude_signin' };
  return { status: 'online' };
}

function clock(at: number, tz: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}

/** "<name> has been unreachable since 03:12." in the heartbeat's tz, else UTC. */
export function offlineText(
  name: string,
  lastSeen: number,
  tz: string | undefined,
): { title: string; body: string } {
  let when: string;
  try {
    if (tz === undefined || tz === '') throw new RangeError('no tz');
    when = clock(lastSeen, tz);
  } catch {
    when = `${clock(lastSeen, 'UTC')} UTC`;
  }
  return {
    title: 'Phone access is down',
    body: `${name} has been unreachable since ${when}.`,
  };
}

export interface SweepDeps {
  /** Computers whose last heartbeat is before `cutoff`. */
  listSilentSince(cutoff: number): Promise<ComputerRow[]>;
  getComputer(id: string): Promise<ComputerRow | null>;
  putComputer(row: ComputerRow): Promise<void>;
  notify(
    userId: string,
    t: { title: string; body: string },
  ): Promise<'push' | 'email' | 'none'>;
}

/**
 * Tells each user once about each computer silent for 10 minutes; resolves to
 * how many notices went out. The row is marked before sending, so an
 * overlapping run that reads it afterwards skips it. The mark stays even when
 * nothing could be sent, so a failing channel is not retried every 5 minutes.
 * Rows that never sent a heartbeat, and computers whose Phone access was
 * switched off, are skipped. Each row is read again right before the mark, so
 * a heartbeat that landed after the list is never overwritten.
 */
export async function sweepOffline(d: SweepDeps, now: number): Promise<number> {
  const cutoff = now - OFFLINE_NOTICE_AFTER_MS;
  const due = (r: ComputerRow): boolean =>
    // Only a heartbeat writes `health`: a row without it never ran the
    // heartbeat sender, so its `lastSeen` is just the registration time.
    r.health !== undefined &&
    r.offlineNotifiedAt === undefined &&
    r.away?.reason !== 'off' &&
    r.lastSeen < cutoff;
  let sent = 0;
  for (const listed of await d.listSilentSince(cutoff)) {
    if (!due(listed)) continue;
    const row = await d.getComputer(listed._id);
    if (row === null || !due(row)) continue;
    await d.putComputer({ ...row, offlineNotifiedAt: now });
    const how = await d.notify(
      row.userId,
      offlineText(row.name, row.lastSeen, row.health?.tz),
    );
    if (how !== 'none') sent += 1;
  }
  return sent;
}
