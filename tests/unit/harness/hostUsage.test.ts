import { expect, it, vi } from 'vitest';
import {
  busyPercent,
  hostUsage,
} from '../../../client/harness/proxy/hostUsage';
import { UsageInfoSchema } from '../../../shared/harness/schemas';
import {
  hostBadgeText,
  usageDetailRows,
} from '../../../client/harness/ui/usageModel';

it('measures CPU across cores and ignores missing or reset counters', () => {
  const start = { cores: 2, total: 1000, idle: 200 };
  expect(busyPercent(start, { cores: 2, total: 1200, idle: 250 })).toBe(75);
  expect(busyPercent(start, start)).toBeUndefined();
  expect(
    busyPercent(start, { cores: 1, total: 1200, idle: 250 }),
  ).toBeUndefined();
  expect(
    busyPercent(start, { cores: 2, total: 1200, idle: 0 }),
  ).toBeUndefined();
});

it('keeps free disk and session disk separate, including zero readings', () => {
  const usage = UsageInfoSchema.parse({ host: { cpuPct: 0, freeBytes: 0 } });
  expect(hostBadgeText(usage.host)).toBe('CPU 0% · 0 B free');
  expect(hostBadgeText({ freeBytes: 2 ** 30 })).toBe('1.0 GB free');
  expect(hostBadgeText(undefined)).toBeNull();
  expect(usageDetailRows(usage, 1024)).toEqual([
    { label: 'Session disk', value: '1 KB' },
    { label: 'CPU', value: '0%' },
    { label: 'Free disk', value: '0 B' },
  ]);
});

it('coalesces viewers and refreshes only on demand', async () => {
  vi.useFakeTimers();
  try {
    const read = vi.fn(async () => ({ cpuPct: 45, freeBytes: 100 }));
    const publish = vi.fn();
    const sampler = hostUsage('/work', publish, read);
    sampler.refresh();
    sampler.refresh();
    await vi.advanceTimersByTimeAsync(3000);
    sampler.refresh();
    expect(read).toHaveBeenCalledExactlyOnceWith('/work');
    expect(sampler.current()).toEqual({ cpuPct: 45, freeBytes: 100 });
    await vi.advanceTimersByTimeAsync(30000);
    expect(read).toHaveBeenCalledTimes(1);
    sampler.refresh();
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('reads host CPU and the project volume without a shell', async () => {
  const sampler = hostUsage(process.cwd(), () => {});
  sampler.refresh();
  await vi.waitFor(
    () =>
      expect(sampler.current()).toMatchObject({
        cpuPct: expect.any(Number),
        freeBytes: expect.any(Number),
      }),
    { timeout: 5000 },
  );
});
