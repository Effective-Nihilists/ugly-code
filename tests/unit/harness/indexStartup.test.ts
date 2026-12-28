// @vitest-environment jsdom
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import builds from '../../../shared/TaskBuilds.json';
const { ensure, enumerate } = vi.hoisted(() => ({
  ensure: vi.fn(),
  enumerate: vi.fn(),
}));
vi.mock('ugly-app/native', () => ({
  native: { task: { ensure, enum: enumerate } },
  taskEntryUrl: (id: string, build: string) =>
    location.origin + '/' + build + '/tasks/' + id + '.js',
}));
const buildId = builds['harness-index'].id;
const task = {
  id: 'harness-index',
  kind: 'harness-index',
  status: 'running',
  origin: location.origin,
  entry: location.origin + '/' + buildId + '/tasks/harness-index.js',
  buildId,
};
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  ensure.mockReset().mockReturnValue(new Promise(() => {}));
  enumerate.mockReset().mockResolvedValue([task]);
});
afterEach(() => vi.useRealTimers());
it('shares a slow start and recovers a lost acknowledgement for the exact running index', async () => {
  const { ensureIndexTask } =
    await import('../../../client/harness/index/indexClient');
  const a = ensureIndexTask();
  expect(ensureIndexTask()).toBe(a);
  await vi.advanceTimersByTimeAsync(8100);
  await expect(a).resolves.toBeUndefined();
  expect(ensure).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
it.each([
  { buildId: 'old' },
  { origin: 'https://other.example' },
  { entry: 'old' },
  { status: 'starting' },
  { kind: 'other' },
])(
  'does not reuse %o while an upgrade takes longer than 15s',
  async (patch) => {
    const { ensureIndexTask } =
      await import('../../../client/harness/index/indexClient');
    enumerate.mockResolvedValue([{ ...task, ...patch }]);
    let done = false;
    const a = ensureIndexTask().then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(18000);
    expect(done).toBe(false);
    enumerate.mockResolvedValue([task]);
    await vi.advanceTimersByTimeAsync(2000);
    await a;
    expect(ensure).toHaveBeenCalledTimes(1);
  },
);
it('bounds a hung start and releases the singleton for a retry', async () => {
  const { ensureIndexTask } =
    await import('../../../client/harness/index/indexClient');
  enumerate.mockResolvedValue([]);
  const rejected = expect(ensureIndexTask()).rejects.toThrow('timed out');
  await vi.advanceTimersByTimeAsync(45001);
  await rejected;
  ensure.mockResolvedValue({});
  enumerate.mockResolvedValue([task]);
  await ensureIndexTask();
  expect(ensure).toHaveBeenCalledTimes(2);
});
