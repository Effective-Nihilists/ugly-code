import { describe, expect, it, vi } from 'vitest';
import { makeRemoteNotice } from '../../server/remoteNotice';
import {
  FORBIDDEN_COMPUTER,
  makeRemoteRelayHandlers,
  type ComputerRow,
  type PushText,
} from '../../server/remoteRelay';
import taskBuilds from '../../shared/TaskBuilds.json';
import type { ComputerHealth, RelayFrame } from '../../shared/harness/remote';

const buildId = taskBuilds['harness-index'].id;

class Forbidden extends Error {}

function setup() {
  const clock = { now: 1000 };
  const rows = new Map<string, ComputerRow>();
  const delivered: { userId: string; frame: RelayFrame }[] = [];
  const pushes: { userId: string; text: PushText }[] = [];
  const notices: { userId: string; title: string; body: string }[] = [];
  const h = makeRemoteRelayHandlers({
    getComputer: (id) => Promise.resolve(rows.get(id) ?? null),
    putComputer: (r) => {
      rows.set(r._id, r);
      return Promise.resolve();
    },
    deleteComputer: (id) => {
      rows.delete(id);
      return Promise.resolve();
    },
    listComputers: (userId) =>
      Promise.resolve([...rows.values()].filter((r) => r.userId === userId)),
    deliver: (userId, frame) => {
      delivered.push({ userId, frame });
      return Promise.resolve(1);
    },
    push: (userId, text) => {
      pushes.push({ userId, text });
      return Promise.resolve(true);
    },
    notify: (userId, t) => {
      notices.push({ userId, ...t });
      return Promise.resolve(true);
    },
    forbidden: (m) => new Forbidden(m),
    now: () => clock.now,
  });
  return { h, rows, delivered, pushes, notices, clock };
}

const CALL = {
  uiBuildId: buildId,
  computerId: 'mbp-abcd1234',
  callId: 'call-1234-abcd',
  viewerId: 'view-1234-abcd',
};

describe('remote relay', () => {
  it.each([undefined, 'old'])(
    'refuses a missing or malformed UI build %s before dispatch',
    async (uiBuildId) => {
      const { h, delivered } = setup();
      await h.remoteRegisterComputer('alice', {
        computerId: CALL.computerId,
        name: 'MacBook',
      });
      await expect(
        h.remoteCall('alice', { ...CALL, uiBuildId, method: 'list' }),
      ).rejects.toThrow('CLIENT_UPGRADE_REQUIRED');
      expect(delivered).toEqual([]);
    },
  );
  it('registers, renames and lists only the caller’s computers', async () => {
    const { h } = setup();
    await h.remoteRegisterComputer('alice', {
      computerId: 'mbp-abcd1234',
      name: 'MacBook',
    });
    await h.remoteRegisterComputer('alice', {
      computerId: 'mbp-abcd1234',
      name: 'Work Mac',
    });
    await h.remoteRegisterComputer('bob', {
      computerId: 'bob-pc-12345678',
      name: 'Bob PC',
    });
    expect(await h.remoteComputers('alice')).toEqual({
      computers: [
        {
          computerId: 'mbp-abcd1234',
          name: 'Work Mac',
          lastSeen: 1000,
          status: 'online',
        },
      ],
    });
  });

  it('refuses to register an id owned by another user', async () => {
    const { h, rows } = setup();
    await h.remoteRegisterComputer('alice', {
      computerId: 'mbp-abcd1234',
      name: 'MacBook',
    });
    await expect(
      h.remoteRegisterComputer('bob', {
        computerId: 'mbp-abcd1234',
        name: 'Mine now',
      }),
    ).rejects.toBeInstanceOf(Forbidden);
    expect(rows.get('mbp-abcd1234')?.userId).toBe('alice');
  });

  it('delivers a call only to the caller, tagged, with the same ids', async () => {
    const { h, delivered } = setup();
    await h.remoteRegisterComputer('alice', {
      computerId: 'mbp-abcd1234',
      name: 'MacBook',
    });
    await h.remoteCall('alice', {
      ...CALL,
      sessionId: 's1',
      method: 'send',
      payload: { text: 'hi' },
    });
    expect(delivered).toEqual([
      {
        userId: 'alice',
        frame: {
          r: 'ugly-code/1',
          kind: 'call',
          ...CALL,
          sessionId: 's1',
          method: 'send',
          payload: { text: 'hi' },
        },
      },
    ]);
  });

  it('keeps targeted sends invisible to legacy desktop listeners', async () => {
    const { h, delivered } = setup();
    await h.remoteRegisterComputer('alice', {
      computerId: CALL.computerId,
      name: 'Mac',
    });
    const input = {
      ...CALL,
      method: 'send' as const,
      sessionId: 's1',
      payload: { text: 'hi' },
      direct: true,
    };
    await expect(h.remoteCall('alice', input)).rejects.toThrow(
      'Missing desktop link',
    );
    await h.remoteCall('alice', { ...input, targetRun: 'run-0002' });
    expect(delivered).toEqual([
      {
        userId: 'alice',
        frame: {
          ...input,
          r: 'ugly-code/direct/1',
          kind: 'call',
          targetRun: 'run-0002',
        },
      },
    ]);
  });

  it('reports the socket fanout for a relayed session event', async () => {
    const { h } = setup();
    await h.remoteRegisterComputer('alice', {
      computerId: CALL.computerId,
      name: 'Mac',
    });
    await expect(
      h.remoteEvent('alice', {
        computerId: CALL.computerId,
        sessionId: 's1',
        seq: 1,
        event: { type: 'state', state: 'idle' },
      }),
    ).resolves.toEqual({ ok: true, delivered: 1 });
  });

  it('another user is refused for every endpoint and nothing is delivered or pushed', async () => {
    const { h, delivered, pushes } = setup();
    await h.remoteRegisterComputer('alice', {
      computerId: 'mbp-abcd1234',
      name: 'MacBook',
    });
    const attempts = [
      h.remoteCall('bob', { ...CALL, method: 'list' }),
      h.remoteCall('bob', { ...CALL, sessionId: 's1', method: 'attach' }),
      h.remoteCall('bob', {
        ...CALL,
        sessionId: 's1',
        method: 'send',
        payload: { text: 'rm -rf' },
      }),
      h.remoteCall('bob', {
        ...CALL,
        sessionId: 's1',
        method: 'answer',
        payload: { approvalId: 'a', decision: { behavior: 'allow' } },
      }),
      h.remoteReply('bob', { ...CALL, ok: true }),
      h.remoteEvent('bob', {
        computerId: CALL.computerId,
        sessionId: 's1',
        seq: 1,
        event: { type: 'streaming', text: '' },
      }),
      h.remoteNotify('bob', { computerId: CALL.computerId, sessionId: 's1' }),
      h.remoteForgetComputer('bob', { computerId: CALL.computerId }),
    ];
    for (const a of attempts)
      await expect(a).rejects.toThrow(FORBIDDEN_COMPUTER);
    expect(delivered).toEqual([]);
    expect(pushes).toEqual([]);
    expect((await h.remoteComputers('bob')).computers).toEqual([]);
  });

  it('an unknown computer is refused like another user’s', async () => {
    const { h } = setup();
    await expect(
      h.remoteCall('alice', { ...CALL, method: 'list' }),
    ).rejects.toBeInstanceOf(Forbidden);
  });

  it('refuses oversized payloads', async () => {
    const { h, delivered } = setup();
    await h.remoteRegisterComputer('alice', {
      computerId: 'mbp-abcd1234',
      name: 'MacBook',
    });
    await expect(
      h.remoteCall('alice', {
        ...CALL,
        sessionId: 's1',
        method: 'send',
        payload: { text: 'x'.repeat(60_000) },
      }),
    ).rejects.toThrow(/too large/);
    await expect(
      h.remoteReply('alice', {
        ...CALL,
        ok: true,
        result: 'x'.repeat(100_000),
      }),
    ).rejects.toThrow(/too large/);
    expect(delivered).toEqual([]);
  });

  it('notify falls back to generic copy for older desktops', async () => {
    const { h, pushes } = setup();
    await h.remoteRegisterComputer('alice', {
      computerId: 'mbp-abcd1234',
      name: 'MacBook',
    });
    expect(
      await h.remoteNotify('alice', {
        computerId: 'mbp-abcd1234',
        sessionId: 's1',
      }),
    ).toEqual({ sent: true });
    expect(pushes).toEqual([
      {
        userId: 'alice',
        text: {
          title: 'Claude is waiting for you',
          body: 'A session needs your answer.',
          computerId: 'mbp-abcd1234',
          sessionId: 's1',
        },
      },
    ]);
  });

  it('notify names Codex for a Codex session', async () => {
    const { h, pushes } = setup();
    await h.remoteRegisterComputer('alice', {
      computerId: 'mbp-abcd1234',
      name: 'MacBook',
    });
    await h.remoteNotify('alice', {
      computerId: 'mbp-abcd1234',
      sessionId: 's1',
      harness: 'codex',
    });
    expect(pushes[0]?.text.title).toBe('Code is waiting for you');
  });

  it('links completion pushes to the session without including transcript text', async () => {
    const { h, pushes } = setup();
    const computerId = 'mbp-abcd1234';
    await h.remoteRegisterComputer('alice', { computerId, name: 'MacBook' });
    await h.remoteNotify('alice', {
      computerId,
      sessionId: 's1',
      sessionTitle: 'Fix leads',
      harness: 'codex',
      kind: 'turn_done',
    });
    expect(pushes).toEqual([
      {
        userId: 'alice',
        text: {
          computerId,
          sessionId: 's1',
          title: 'Code finished',
          body: 'Fix leads finished. Open it to see the result.',
        },
      },
    ]);
  });

  it('fork_done uses generic copy when the title is unavailable', async () => {
    const { h, pushes } = setup();
    await h.remoteRegisterComputer('alice', {
      computerId: 'mbp-abcd1234',
      name: 'MacBook',
    });
    expect(
      await h.remoteNotify('alice', {
        computerId: 'mbp-abcd1234',
        sessionId: 's1',
        harness: 'codex',
        kind: 'fork_done',
      }),
    ).toEqual({ sent: true });
    expect(pushes).toEqual([
      {
        userId: 'alice',
        text: {
          title: 'A fork finished',
          body: 'Open it to compare.',
          computerId: 'mbp-abcd1234',
          sessionId: 's1',
        },
      },
    ]);
  });

  it('notify with kind needs_you is the same push as without a kind', async () => {
    const { h, pushes } = setup();
    await h.remoteRegisterComputer('alice', {
      computerId: 'mbp-abcd1234',
      name: 'MacBook',
    });
    await h.remoteNotify('alice', {
      computerId: 'mbp-abcd1234',
      sessionId: 's1',
      kind: 'needs_you',
    });
    expect(pushes[0]?.text).toEqual({
      title: 'Claude is waiting for you',
      body: 'A session needs your answer.',
      computerId: 'mbp-abcd1234',
      sessionId: 's1',
    });
  });

  it('forget deletes the caller’s computer', async () => {
    const { h, rows } = setup();
    await h.remoteRegisterComputer('alice', {
      computerId: 'mbp-abcd1234',
      name: 'MacBook',
    });
    await h.remoteForgetComputer('alice', { computerId: 'mbp-abcd1234' });
    expect(rows.size).toBe(0);
  });

  it('whoami names the caller and the server build (the computer link checks its token and its bundle with it)', async () => {
    const { h } = setup();
    expect(await h.remoteWhoAmI('alice')).toEqual({
      userId: 'alice',
      buildId,
    });
  });

  it('computers not seen for 30 days expire', async () => {
    const { h, rows, clock } = setup();
    await h.remoteRegisterComputer('alice', {
      computerId: 'old-mac-abcd1234',
      name: 'Old',
    });
    clock.now += 31 * 24 * 3600_000;
    await h.remoteRegisterComputer('alice', {
      computerId: 'new-mac-abcd1234',
      name: 'New',
    });
    expect(
      (await h.remoteComputers('alice')).computers.map((c) => c.computerId),
    ).toEqual(['new-mac-abcd1234']);
    expect(rows.has('old-mac-abcd1234')).toBe(false);
  });

  it('a user keeps at most 20 computers: a new one replaces the least recently seen', async () => {
    const { h, rows, clock } = setup();
    for (let i = 0; i < 20; i++) {
      clock.now += 1000;
      await h.remoteRegisterComputer('alice', {
        computerId: `mac-${String(i).padStart(2, '0')}-abcd1234`,
        name: `Mac ${i}`,
      });
    }
    clock.now += 1000;
    await h.remoteRegisterComputer('alice', {
      computerId: 'mac-new-abcd1234',
      name: 'New',
    });
    const ids = (await h.remoteComputers('alice')).computers.map(
      (c) => c.computerId,
    );
    expect(ids).toHaveLength(20);
    expect(ids).toContain('mac-new-abcd1234');
    expect(rows.has('mac-00-abcd1234')).toBe(false);
    // Re-registering an existing computer never evicts another.
    await h.remoteRegisterComputer('alice', {
      computerId: 'mac-05-abcd1234',
      name: 'Renamed',
    });
    expect((await h.remoteComputers('alice')).computers).toHaveLength(20);
  });
});

const HEALTH: ComputerHealth = {
  checks: {
    loginItem: 'ok',
    background: 'ok',
    noSleep: 'ok',
    autoRestart: 'unknown',
    wakeOnNetwork: 'ok',
    autoLogin: 'off',
    fileVault: 'on',
  },
  claude: 'signed_in',
  tz: 'America/New_York',
};

describe('remote relay: heartbeat', () => {
  const ID = 'mbp-abcd1234';
  async function linked() {
    const s = setup();
    await s.h.remoteRegisterComputer('alice', {
      computerId: ID,
      name: 'Work Mac',
    });
    return s;
  }

  it('refuses another user’s heartbeat and writes nothing', async () => {
    const { h, rows, clock } = await linked();
    clock.now = 5000;
    await expect(
      h.remoteHeartbeat('bob', { computerId: ID, health: HEALTH }),
    ).rejects.toBeInstanceOf(Forbidden);
    await expect(
      h.remoteHeartbeat('bob', { computerId: 'nope-12345678', health: HEALTH }),
    ).rejects.toBeInstanceOf(Forbidden);
    expect(rows.get(ID)?.lastSeen).toBe(1000);
    expect(rows.get(ID)?.health).toBeUndefined();
  });

  it('writes lastSeen and health', async () => {
    const { h, rows, clock } = await linked();
    clock.now = 61_000;
    expect(
      await h.remoteHeartbeat('alice', { computerId: ID, health: HEALTH }),
    ).toEqual({ ok: true });
    expect(rows.get(ID)).toMatchObject({
      userId: 'alice',
      name: 'Work Mac',
      lastSeen: 61_000,
      health: HEALTH,
    });
    expect(rows.get(ID)?.away).toBeUndefined();
  });

  it('stores away with the time and clears it on the next plain heartbeat', async () => {
    const { h, rows, clock } = await linked();
    clock.now = 2000;
    await h.remoteHeartbeat('alice', {
      computerId: ID,
      health: HEALTH,
      away: 'sleep',
    });
    expect(rows.get(ID)?.away).toEqual({ reason: 'sleep', at: 2000 });
    clock.now = 3000;
    await h.remoteHeartbeat('alice', { computerId: ID, health: HEALTH });
    expect(rows.get(ID)?.away).toBeUndefined();
    expect(rows.get(ID)?.lastSeen).toBe(3000);
  });

  it('an off heartbeat is stored and lists the computer as off', async () => {
    const { h, rows, clock } = await linked();
    clock.now = 2000;
    await h.remoteHeartbeat('alice', {
      computerId: ID,
      health: HEALTH,
      away: 'off',
    });
    expect(rows.get(ID)?.away).toEqual({ reason: 'off', at: 2000 });
    expect((await h.remoteComputers('alice')).computers[0]).toMatchObject({
      status: 'offline',
      reason: 'off',
    });
  });

  it('register keeps the stored health and away', async () => {
    const { h, rows } = await linked();
    await h.remoteHeartbeat('alice', {
      computerId: ID,
      health: HEALTH,
      away: 'quit',
    });
    await h.remoteRegisterComputer('alice', {
      computerId: ID,
      name: 'Renamed',
    });
    expect(rows.get(ID)).toMatchObject({
      name: 'Renamed',
      health: HEALTH,
      away: { reason: 'quit', at: 1000 },
    });
  });

  it('sends the back-online notice once, then clears offlineNotifiedAt', async () => {
    const { h, rows, notices } = await linked();
    const row = rows.get(ID);
    if (!row) throw new Error('no row');
    rows.set(ID, { ...row, offlineNotifiedAt: 500 });
    // An away heartbeat is not "back".
    await h.remoteHeartbeat('alice', {
      computerId: ID,
      health: HEALTH,
      away: 'update',
    });
    expect(notices).toEqual([]);
    expect(rows.get(ID)?.offlineNotifiedAt).toBe(500);
    await h.remoteHeartbeat('alice', { computerId: ID, health: HEALTH });
    await h.remoteHeartbeat('alice', { computerId: ID, health: HEALTH });
    expect(notices).toEqual([
      {
        userId: 'alice',
        title: 'Phone access is back',
        body: 'Work Mac is back online.',
      },
    ]);
    expect(rows.get(ID)?.offlineNotifiedAt).toBeUndefined();
  });

  it('no notice when the computer was never reported offline', async () => {
    const { h, notices } = await linked();
    await h.remoteHeartbeat('alice', { computerId: ID, health: HEALTH });
    expect(notices).toEqual([]);
  });
});

describe('remote notice (push, else email)', () => {
  const T = { title: 'Phone access is back', body: 'Work Mac is back online.' };

  it('a push that went out sends no email', async () => {
    const mails: unknown[] = [];
    const notify = makeRemoteNotice({
      push: () => Promise.resolve({ sent: true }),
      email: (_u, m) => {
        mails.push(m);
        return Promise.resolve({ accepted: true });
      },
    });
    expect(await notify('alice', T)).toBe(true);
    expect(mails).toEqual([]);
  });

  it('no push (or a failed one) falls back to email with the same text', async () => {
    const mails: { userId: string; subject: string; text: string }[] = [];
    const email = (userId: string, m: { subject: string; text: string }) => {
      mails.push({ userId, subject: m.subject, text: m.text });
      return Promise.resolve({ accepted: true });
    };
    expect(
      await makeRemoteNotice({
        push: () => Promise.resolve({ sent: false }),
        email,
      })('alice', T),
    ).toBe(true);
    const errSpy = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    expect(
      await makeRemoteNotice({
        push: () => Promise.reject(new Error('no devices')),
        email: () => Promise.resolve({ accepted: false }),
      })('alice', T),
    ).toBe(false);
    errSpy.mockRestore();
    expect(mails).toEqual([
      { userId: 'alice', subject: T.title, text: T.body },
    ]);
  });
});

it('relays a valid older UI build unchanged to its matching desktop', async () => {
  const { h, delivered } = setup();
  await h.remoteRegisterComputer('alice', {
    computerId: CALL.computerId,
    name: 'MacBook',
  });
  const uiBuildId = '1700000000000';
  await h.remoteCall('alice', { ...CALL, uiBuildId, method: 'list' });
  expect(JSON.stringify(delivered)).toContain(uiBuildId);
});
