import { afterEach, expect, it, vi, beforeEach } from 'vitest';
import { native } from 'ugly-app/native';
import { recoverLegacyIndex } from '../../../client/harness/index/legacyBoot';
vi.mock('ugly-app/native', () => ({
  native: { task: { enum: vi.fn(), updateBoot: vi.fn() } },
  taskEntryUrl: (name: string, build: string, origin: string) =>
    origin + '/' + build + '/tasks/' + name + '.js',
}));
const origin = 'https://code.ugly.bot';
const build = '1798003755414';
const record = {
  id: 'harness-index',
  kind: 'harness-index',
  label: 'Phone link',
  origin: '',
  boot: true,
  params: { origin },
  startedAt: 10,
  status: 'running',
  buildId: build,
  entry: origin + '/' + build + '/tasks/harness-index.js',
} as const;
const error = new Error(
  "Error invoking remote method 'uglyNative:invoke': Error: Task belongs to another origin",
);
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('window', { location: { origin } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it('attaches to an exact same-build legacy login task without a restart', async () => {
  vi.mocked(native.task.enum).mockResolvedValue([record]);
  await recoverLegacyIndex(error, build);
  expect(native.task.updateBoot).not.toHaveBeenCalled();
});
it('waits for the boot replacement before returning to the caller', async () => {
  vi.useFakeTimers();
  const next = '1798003755415';
  const entry = record.entry.replace(build, next);
  vi.mocked(native.task.enum)
    .mockResolvedValueOnce([record])
    .mockResolvedValueOnce([record])
    .mockResolvedValueOnce([])
    .mockResolvedValue([{ ...record, entry, buildId: next }]);
  vi.mocked(native.task.updateBoot).mockResolvedValue({ ok: true });
  const p = recoverLegacyIndex(error, next);
  await vi.advanceTimersByTimeAsync(500);
  await p;
  expect(native.task.updateBoot).toHaveBeenCalledWith(record.id, entry);
});
it.each([
  { origin: 'https://other.example' },
  { boot: false },
  { params: { origin: 'https://other.example' } },
  { entry: 'https://other.example/' + build + '/tasks/harness-index.js' },
  { kind: 'other' },
  {
    buildId: '1798003755416',
    entry: record.entry.replace(build, '1798003755416'),
  },
])('preserves ownership and version checks %o', async (change) => {
  vi.mocked(native.task.enum).mockResolvedValue([{ ...record, ...change }]);
  await expect(recoverLegacyIndex(error, build)).rejects.toBe(error);
  expect(native.task.updateBoot).not.toHaveBeenCalled();
});
it('does not intercept an unrelated failure', async () => {
  await expect(recoverLegacyIndex(new Error('offline'), build)).rejects.toThrow(
    'offline',
  );
  expect(native.task.enum).not.toHaveBeenCalled();
});
