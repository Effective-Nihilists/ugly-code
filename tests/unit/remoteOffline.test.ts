import { describe, expect, it } from 'vitest';
import {
  computerStatus,
  offlineText,
  sweepOffline,
  type SweepDeps,
} from '../../server/remoteOffline';
import { OFFLINE_MAIL, sendRemoteNotice } from '../../server/remoteNotice';
import type { ComputerRow } from '../../server/remoteRelay';
import type { ComputerHealth } from '../../shared/harness/remote';

const NOW = 10_000_000;
const HEALTH: ComputerHealth = {
  checks: {
    loginItem: 'ok',
    background: 'ok',
    noSleep: 'ok',
    autoRestart: 'ok',
    wakeOnNetwork: 'ok',
    autoLogin: 'ok',
    fileVault: 'on',
  },
  claude: 'signed_in',
  tz: 'UTC',
};
const row = (over: Partial<ComputerRow> = {}): ComputerRow => ({
  _id: 'mac-12345678',
  userId: 'u1',
  name: 'Studio Mac',
  lastSeen: NOW - 60_000,
  health: HEALTH,
  ...over,
});

describe('computerStatus', () => {
  it('is online within 180 s of the last heartbeat', () => {
    expect(computerStatus(row({ lastSeen: NOW - 180_000 }), NOW)).toEqual({
      status: 'online',
    });
  });
  it('is offline after 180 s, with no reason', () => {
    expect(computerStatus(row({ lastSeen: NOW - 181_000 }), NOW)).toEqual({
      status: 'offline',
    });
  });
  it('sleep is offline asleep even within 180 s', () => {
    expect(
      computerStatus(row({ away: { reason: 'sleep', at: NOW - 1000 } }), NOW),
    ).toEqual({ status: 'offline', reason: 'asleep' });
  });
  it('maps the other away reasons', () => {
    const at = (reason: 'update' | 'shutdown' | 'quit' | 'signed-out') =>
      computerStatus(row({ away: { reason, at: NOW } }), NOW).reason;
    expect(at('update')).toBe('restarting');
    expect(at('shutdown')).toBe('restarting');
    expect(at('quit')).toBe('quit');
    expect(at('signed-out')).toBe('signed_out');
  });
  it('online with Claude signed out needs a Claude sign-in', () => {
    expect(
      computerStatus(row({ health: { ...HEALTH, claude: 'signed_out' } }), NOW),
    ).toEqual({ status: 'online', reason: 'claude_signin' });
  });
  it('offline wins over a Claude sign-in hint', () => {
    expect(
      computerStatus(
        row({
          lastSeen: NOW - 400_000,
          health: { ...HEALTH, claude: 'signed_out' },
        }),
        NOW,
      ),
    ).toEqual({ status: 'offline' });
  });
});

describe('offlineText', () => {
  const t = Date.UTC(2026, 11, 19, 3, 12);
  it('formats 24-hour time in the heartbeat tz', () => {
    expect(offlineText('Studio Mac', t, 'America/New_York')).toEqual({
      title: 'Phone access is down',
      body: 'Studio Mac has been unreachable since 22:12.',
    });
  });
  it('falls back to UTC for an invalid or missing tz', () => {
    const want = 'Studio Mac has been unreachable since 03:12 UTC.';
    expect(offlineText('Studio Mac', t, 'Not/AZone').body).toBe(want);
    expect(offlineText('Studio Mac', t, undefined).body).toBe(want);
  });
});

function sweepSetup(rows: ComputerRow[], channel: 'push' | 'email' | 'none') {
  const store = new Map(rows.map((r) => [r._id, r]));
  const sent: { userId: string; title: string; body: string }[] = [];
  const d: SweepDeps = {
    listSilentSince: (cutoff) =>
      Promise.resolve([...store.values()].filter((r) => r.lastSeen < cutoff)),
    putComputer: (r) => {
      store.set(r._id, r);
      return Promise.resolve();
    },
    notify: (userId, t) => {
      sent.push({ userId, ...t });
      return Promise.resolve(channel);
    },
  };
  return { d, store, sent };
}

describe('sweepOffline', () => {
  const silent = row({ lastSeen: NOW - 11 * 60_000 });
  it('notifies a computer silent 11 minutes once', async () => {
    const { d, store, sent } = sweepSetup([silent], 'push');
    expect(await sweepOffline(d, NOW)).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.title).toBe('Phone access is down');
    expect(store.get(silent._id)?.offlineNotifiedAt).toBe(NOW);
    expect(await sweepOffline(d, NOW + 300_000)).toBe(0);
    expect(sent).toHaveLength(1);
  });
  it('leaves a computer silent for only 9 minutes alone', async () => {
    const { d, sent } = sweepSetup(
      [row({ lastSeen: NOW - 9 * 60_000 })],
      'push',
    );
    expect(await sweepOffline(d, NOW)).toBe(0);
    expect(sent).toHaveLength(0);
  });
  it('counts an email fallback as notified', async () => {
    const { d, store } = sweepSetup([silent], 'email');
    expect(await sweepOffline(d, NOW)).toBe(1);
    expect(store.get(silent._id)?.offlineNotifiedAt).toBe(NOW);
  });
  it('keeps the mark and does not retry when nothing could be sent', async () => {
    const { d, store, sent } = sweepSetup([silent], 'none');
    expect(await sweepOffline(d, NOW)).toBe(0);
    expect(store.get(silent._id)?.offlineNotifiedAt).toBe(NOW);
    await sweepOffline(d, NOW + 300_000);
    expect(sent).toHaveLength(1);
  });
  it('skips a computer that never sent a heartbeat', async () => {
    const never = row({ lastSeen: NOW - 11 * 60_000, health: undefined });
    const { d, store, sent } = sweepSetup([never], 'push');
    expect(await sweepOffline(d, NOW)).toBe(0);
    expect(sent).toHaveLength(0);
    expect(store.get(never._id)?.offlineNotifiedAt).toBeUndefined();
  });
});

describe('the offline notice over the shared helper', () => {
  it('falls back to a transactional email with one link when push is not sent', async () => {
    const mails: unknown[] = [];
    const deps = {
      push: () => Promise.resolve({ sent: false }),
      email: (_u: string, mail: unknown) => {
        mails.push(mail);
        return Promise.resolve({ accepted: true });
      },
    };
    const t = offlineText('Studio Mac', NOW, 'UTC');
    expect(await sendRemoteNotice(deps, 'u1', t, OFFLINE_MAIL)).toBe('email');
    expect(mails).toEqual([
      {
        subject: t.title,
        text: t.body,
        category: 'code-offline',
        transactional: true,
        links: [
          { label: 'Open phone access', url: 'https://code.ugly.bot/remote' },
        ],
      },
    ]);
  });
});
