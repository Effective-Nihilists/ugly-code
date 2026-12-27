import { it, expect, vi, beforeEach } from 'vitest';
import { native } from 'ugly-app/native';
import {
  liveProxyStatuses,
  reservedProxySessions,
  versionedProxyTasks,
} from '../../../client/harness/proxy/proxyClient';
vi.mock('ugly-app/native', () => ({
  native: { task: { enum: vi.fn(), ensure: vi.fn(), call: vi.fn() } },
  taskEntryUrl: (name: string, id: string, origin: string) =>
    origin + '/' + id + '/tasks/' + name + '.js',
}));
vi.mock('../../../shared/Build', () => ({ buildId: '1900000000000' }));
vi.mock('../../../shared/TaskBuilds.json', () => ({
  default: { 'harness-proxy': { id: '1797980099639' } },
}));
const origin = 'https://code.ugly.bot';
const row = {
  origin,
  id: 'harness:codex:page',
  kind: 'harness-proxy',
  label: '',
  startedAt: 1,
  buildId: '1797980099638',
  status: 'running',
  upgrade: 'graceful',
  params: {
    origin,
    harness: 'codex',
    sessionId: 'page',
    resume: false,
    cwd: '/repo',
    cliPath: '/bin/codex',
  },
} as const;
beforeEach(() => vi.resetAllMocks());
it('reuses the session owner after a UI-only release', async () => {
  const running = { ...row, buildId: '1797980099639' };
  vi.mocked(native.task.enum).mockResolvedValue([running]);
  expect(await versionedProxyTasks(origin, { threadId: 'thread' })).toEqual([
    running,
  ]);
  expect(native.task.ensure).not.toHaveBeenCalled();
});
it('hands over a new Codex thread using its original checkpoint key', async () => {
  const current = { ...row, buildId: '1797980099639' };
  vi.mocked(native.task.enum)
    .mockResolvedValueOnce([row])
    .mockResolvedValue([current]);
  expect(await versionedProxyTasks(origin, { threadId: 'thread' })).toEqual([
    current,
  ]);
  expect(native.task.ensure).toHaveBeenCalledWith({
    id: row.id,
    kind: row.kind,
    entry: origin + '/1797980099639/tasks/harness-proxy.js',
    params: { ...row.params, upgrading: true },
  });
});
it('skips foreign, legacy, newer and current proxies', async () => {
  vi.mocked(native.task.enum).mockResolvedValue([
    { ...row, origin: 'https://other' },
    { ...row, upgrade: undefined },
    { ...row, buildId: '1797980099640' },
    { ...row, buildId: '1797980099639' },
  ]);
  await versionedProxyTasks(origin);
  expect(native.task.ensure).not.toHaveBeenCalled();
});
it('rejects mismatched session keys before replacing a running proxy', async () => {
  vi.mocked(native.task.enum).mockResolvedValue([{ ...row, id: row.id + '2' }]);
  await expect(
    versionedProxyTasks(origin, { threadId: 'thread' }),
  ).rejects.toThrow(/verify/);
  expect(native.task.ensure).not.toHaveBeenCalled();
});

import { restartTarget } from '../../../client/harness/proxy/proxyRestart';
it('resumes the agent thread under a stable page key after restart or upgrade', () => {
  expect(restartTarget(row.params)).toEqual({
    sessionId: 'page',
    resume: false,
  });
  for (const upgrading of [true, false])
    expect(restartTarget({ ...row.params, upgrading }, 'thread')).toEqual({
      sessionId: 'thread',
      resume: true,
    });
  expect(row.params.sessionId).toBe('page');
});
it('does not start a second Codex thread on upgrade if the checkpoint was rejected', () => {
  expect(() => restartTarget({ ...row.params, upgrading: true })).toThrow(
    'Reopen',
  );
});
it('keeps the canonical id of a resumed thread and of a Claude session', () => {
  expect(restartTarget({ ...row.params, resume: true }, 'other')).toEqual({
    sessionId: 'page',
    resume: true,
  });
  expect(
    restartTarget(
      { ...row.params, harness: 'claude', upgrading: true },
      'other',
    ),
  ).toEqual({ sessionId: 'page', resume: true });
});
it('waits for an in-progress replacement before probing the thread', async () => {
  const current = { ...row, buildId: '1797980099639' };
  vi.mocked(native.task.enum)
    .mockResolvedValueOnce([{ ...current, status: 'starting' }])
    .mockResolvedValue([current]);
  expect(await versionedProxyTasks(origin, { threadId: 'thread' })).toEqual([
    current,
  ]);
  expect(native.task.ensure).not.toHaveBeenCalled();
});

it('opens a direct writer without waiting for unrelated starting or older tasks', async () => {
  const direct = {
    ...row,
    id: 'harness:codex:thread',
    buildId: '1797980099639',
    params: { ...row.params, sessionId: 'thread', resume: true },
  };
  const tasks = [
    direct,
    row,
    { ...row, id: 'harness:codex:other', status: 'starting' as const },
  ];
  vi.mocked(native.task.enum).mockResolvedValue(tasks);
  expect(await versionedProxyTasks(origin, { threadId: 'thread' })).toEqual([
    direct,
  ]);
  expect(native.task.ensure).not.toHaveBeenCalled();
  expect(native.task.enum).toHaveBeenCalledTimes(1);
});
it('does not wait for an unrelated resumed task when looking for a page writer', async () => {
  const resumed = { ...row, params: { ...row.params, resume: true } };
  vi.mocked(native.task.enum).mockResolvedValue([
    resumed,
    { ...resumed, status: 'starting', id: 'harness:codex:other' },
  ]);
  await versionedProxyTasks(origin, { threadId: 'thread' });
  expect(native.task.ensure).not.toHaveBeenCalled();
  expect(native.task.enum).toHaveBeenCalledTimes(1);
});
it('lists healthy sessions during a slow upgrade and shares that upgrade with a possible owner', async () => {
  const current = { ...row, buildId: '1797980099639' };
  const healthy = { ...current, id: 'harness:codex:ready', taskAlias: 'other' };
  const tasks = [row, healthy];
  vi.mocked(native.task.enum).mockResolvedValue(tasks);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.mocked(native.task.ensure).mockImplementation(async () => {
    await gate;
    return { id: row.id };
  });
  expect(await versionedProxyTasks(origin)).toEqual([healthy]);
  expect(await versionedProxyTasks(origin)).toEqual([healthy]);
  expect(native.task.ensure).not.toHaveBeenCalled();
  let finished = false;
  const opening = versionedProxyTasks(origin, { threadId: 'thread' }).then(
    (list) => {
      finished = true;
      return list;
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(finished).toBe(false);
  expect(native.task.ensure).toHaveBeenCalledTimes(1);
  vi.mocked(native.task.enum).mockResolvedValue([current, healthy]);
  release();
  expect(await opening).toEqual([current]);
});
it('propagates a failed possible writer upgrade instead of starting a second writer', async () => {
  vi.mocked(native.task.enum).mockResolvedValue([row]);
  vi.mocked(native.task.ensure).mockRejectedValue(new Error('drain deferred'));
  await expect(
    versionedProxyTasks(origin, { threadId: 'thread' }),
  ).rejects.toThrow('drain deferred');
});

it('keeps old and new writers untouched across repeated sidebar and phone polls', async () => {
  const newer = {
    ...row,
    id: 'harness:codex:new',
    taskAlias: 'new-thread',
    buildId: '1797980099640',
  };
  vi.mocked(native.task.enum).mockResolvedValue([
    { ...row, taskAlias: 'old-thread' },
    newer,
  ]);
  for (let i = 0; i < 3; i++) {
    expect(await versionedProxyTasks(origin)).toEqual([]);
    expect((await liveProxyStatuses()).map((t) => t.sessionId)).toEqual([
      'old-thread',
      'new-thread',
    ]);
  }
  expect(native.task.ensure).not.toHaveBeenCalled();
  expect(native.task.call).not.toHaveBeenCalled();
});
it('uses the published alias to upgrade just the selected page writer', async () => {
  const selected = { ...row, taskAlias: 'thread' };
  const other = {
    ...row,
    id: 'harness:codex:other',
    taskAlias: 'different',
    params: { ...row.params, sessionId: 'other' },
  };
  const ready = { ...selected, buildId: '1797980099639' };
  vi.mocked(native.task.enum)
    .mockResolvedValueOnce([selected, other])
    .mockResolvedValue([ready, other]);
  expect(await versionedProxyTasks(origin, { threadId: 'thread' })).toEqual([
    ready,
  ]);
  expect(native.task.ensure).toHaveBeenCalledTimes(1);
  expect(native.task.ensure).toHaveBeenCalledWith(
    expect.objectContaining({ id: row.id }),
  );
  expect(
    await versionedProxyTasks(origin, { threadId: 'not-running' }),
  ).toEqual([]);
  expect(native.task.ensure).toHaveBeenCalledTimes(1);
});

it('protects incompatible writers against destructive changes without issuing RPCs', async () => {
  vi.mocked(native.task.enum).mockResolvedValue([
    { ...row, taskAlias: 'thread' },
  ]);
  expect(await reservedProxySessions()).toEqual(new Set(['thread']));
  vi.mocked(native.task.enum).mockResolvedValue([row]);
  await expect(reservedProxySessions()).rejects.toThrow('no thread ID');
  expect(native.task.ensure).not.toHaveBeenCalled();
  expect(native.task.call).not.toHaveBeenCalled();
});

import { PendingUpgrade } from '../../../client/harness/proxy/upgradeWait';

it.each(['old host', 'unknown owner', 'disposed', 'replacement', 'force'])(
  'guards a pending upgrade with %s',
  async (scenario) => {
    vi.useFakeTimers();
    try {
      const task = {
        ...row,
        instanceId: 'first',
        draining: true,
        canForceUpgrade: scenario !== 'old host',
      };
      vi.mocked(native.task.enum)
        .mockResolvedValueOnce([task])
        .mockResolvedValueOnce([
          {
            ...task,
            instanceId: scenario === 'replacement' ? 'second' : 'first',
          },
        ])
        .mockResolvedValue([]);
      let dead = false;
      const force = vi.fn();
      const pending = new PendingUpgrade({ id: row.id, entry: '/new.js' }).wait(
        () => scenario !== 'unknown owner',
        (state) => {
          if (state.force) {
            force();
            state.force();
            if (scenario === 'disposed') dead = true;
          }
        },
        () => dead,
      );
      await vi.advanceTimersByTimeAsync(1500);
      await pending;
      expect(force).toHaveBeenCalledTimes(
        ['old host', 'unknown owner'].includes(scenario) ? 0 : 1,
      );
      if (scenario === 'force')
        expect(native.task.ensure).toHaveBeenCalledWith({
          id: row.id,
          entry: '/new.js',
          forceUpgradeInstanceId: 'first',
        });
      else expect(native.task.ensure).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  },
);

import { remoteStarts } from '../../../client/harness/remote/remoteUpgrade';

it.each(['force', 'replacement', 'unsupported', 'different owner', 'natural'])(
  'phone upgrade waits for the exact session and instance: %s',
  async (scenario) => {
    vi.useFakeTimers();
    try {
      const task = {
        ...row,
        taskAlias: scenario === 'different owner' ? 'other' : 'thread',
        instanceId: 'first',
        draining: true,
        canForceUpgrade: scenario !== 'unsupported',
      };
      vi.mocked(native.task.enum).mockResolvedValue([task]);
      const start = vi
        .fn(async (_id: string) => {})
        .mockRejectedValueOnce(
          new PendingUpgrade({ id: row.id, entry: '/new.js' }),
        );
      const resume = remoteStarts('run-1', Date.now, () => false, start);
      const request = { sessionId: 'thread', waitForUpgrade: true };
      const wait = await resume('viewer', request);
      if (wait.ok) throw new Error('expected upgrade');
      const poll = { ...request, upgrade: { token: wait.token, force: false } };
      await vi.advanceTimersByTimeAsync(1);
      expect(await resume('viewer', poll, 'run-1')).toMatchObject({
        canForce: !['unsupported', 'different owner'].includes(scenario),
      });
      poll.upgrade.force = true;
      await expect(resume('other', poll, 'run-1')).rejects.toThrow('expired');
      await expect(resume('viewer', poll, 'run-2')).rejects.toThrow('expired');
      await expect(
        resume('viewer', { ...poll, sessionId: 'other' }, 'run-1'),
      ).rejects.toThrow('expired');
      expect(native.task.ensure).not.toHaveBeenCalled();
      if (scenario !== 'natural') await resume('viewer', poll, 'run-1');
      if (scenario === 'replacement')
        vi.mocked(native.task.enum).mockResolvedValue([
          { ...task, instanceId: 'second' },
        ]);
      if (scenario === 'natural')
        vi.mocked(native.task.enum).mockResolvedValue([]);
      await vi.advanceTimersByTimeAsync(550);
      if (scenario === 'force')
        expect(native.task.ensure).toHaveBeenCalledWith({
          id: row.id,
          entry: '/new.js',
          forceUpgradeInstanceId: 'first',
        });
      else expect(native.task.ensure).not.toHaveBeenCalled();
      vi.mocked(native.task.enum).mockResolvedValue([]);
      await vi.advanceTimersByTimeAsync(600);
      expect(await resume('viewer', poll, 'run-1')).toEqual({ ok: true });
      expect(start).toHaveBeenCalledTimes(2);
      await expect(resume('viewer', poll, 'run-1')).rejects.toThrow('expired');
    } finally {
      vi.useRealTimers();
    }
  },
);
