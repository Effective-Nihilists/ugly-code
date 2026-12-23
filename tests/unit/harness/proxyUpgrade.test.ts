import { it, expect, vi, beforeEach } from 'vitest';
import { native } from 'ugly-app/native';
import { versionedProxyTasks } from '../../../client/harness/proxy/proxyClient';
vi.mock('ugly-app/native', () => ({
  native: { task: { enum: vi.fn(), ensure: vi.fn() } },
  taskEntryUrl: (name: string, id: string, origin: string) =>
    origin + '/' + id + '/tasks/' + name + '.js',
}));
vi.mock('../../../shared/Build', () => ({ buildId: '1797980099639' }));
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
it('hands over a new Codex thread using its original checkpoint key', async () => {
  const current = { ...row, buildId: '1797980099639' };
  vi.mocked(native.task.enum)
    .mockResolvedValueOnce([row])
    .mockResolvedValue([current]);
  expect(await versionedProxyTasks(origin)).toEqual([current]);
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
  await expect(versionedProxyTasks(origin)).rejects.toThrow(/verify/);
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
  expect(await versionedProxyTasks(origin)).toEqual([current]);
  expect(native.task.ensure).not.toHaveBeenCalled();
});
