import { describe, expect, it } from 'vitest';
import {
  FORBIDDEN_COMPUTER,
  makeRemoteRelayHandlers,
  type ComputerRow,
  type PushText,
} from '../../server/remoteRelay';
import type { RelayFrame } from '../../shared/harness/remote';

class Forbidden extends Error {}

function setup() {
  const clock = { now: 1000 };
  const rows = new Map<string, ComputerRow>();
  const delivered: { userId: string; frame: RelayFrame }[] = [];
  const pushes: { userId: string; text: PushText }[] = [];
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
    forbidden: (m) => new Forbidden(m),
    now: () => clock.now,
  });
  return { h, rows, delivered, pushes, clock };
}

const CALL = {
  computerId: 'mbp-abcd1234',
  callId: 'call-1234-abcd',
  viewerId: 'view-1234-abcd',
};

describe('remote relay', () => {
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
        { computerId: 'mbp-abcd1234', name: 'Work Mac', lastSeen: 1000 },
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

  it('notify pushes to the caller with no session content', async () => {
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
          body: 'A session on MacBook needs your answer.',
          computerId: 'mbp-abcd1234',
          sessionId: 's1',
        },
      },
    ]);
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

  it('whoami names the caller (the computer link checks its token with it)', async () => {
    const { h } = setup();
    expect(await h.remoteWhoAmI('alice')).toEqual({ userId: 'alice' });
  });

  it('a pairing request pushes a generic prompt to the caller', async () => {
    const { h, pushes } = setup();
    await h.remoteRegisterComputer('alice', {
      computerId: 'mbp-abcd1234',
      name: 'MacBook',
    });
    await h.remoteNotify('alice', { computerId: 'mbp-abcd1234', kind: 'pair' });
    expect(pushes).toEqual([
      {
        userId: 'alice',
        text: {
          title: 'A phone wants to connect',
          body: 'Allow or deny it on MacBook.',
          computerId: 'mbp-abcd1234',
        },
      },
    ]);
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
