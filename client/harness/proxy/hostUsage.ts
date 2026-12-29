import { cpus } from 'node:os';
import { statfs } from 'node:fs/promises';
import type { UsageInfo } from '../../../shared/harness/types';

type HostUsage = NonNullable<UsageInfo['host']>;
function cpuTimes() {
  const cores = cpus();
  let idle = 0,
    total = 0;
  for (const { times } of cores) {
    idle += times.idle;
    total += times.idle + times.user + times.nice + times.sys + times.irq;
  }
  return { idle, total, cores: cores.length };
}

// CPU counters are cumulative across all logical cores. Compare two samples
// over a short interval, including on the very first attach.
export function busyPercent(
  start: ReturnType<typeof cpuTimes>,
  end: ReturnType<typeof cpuTimes>,
) {
  const total = end.total - start.total;
  const idle = end.idle - start.idle;
  if (
    !start.cores ||
    start.cores !== end.cores ||
    total <= 0 ||
    idle < 0 ||
    idle > total
  )
    return undefined;
  return Math.round(100 * (1 - idle / total));
}

async function sample(cwd: string): Promise<HostUsage> {
  const [cpuPct, freeBytes] = await Promise.all([
    (async () => {
      const start = cpuTimes();
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return busyPercent(start, cpuTimes());
    })().catch(() => undefined),
    statfs(cwd)
      .then(({ bavail, bsize }) => Math.max(0, bavail * bsize))
      .catch(() => undefined),
  ]);
  return { cpuPct, freeBytes };
}

// Driven by visible viewer pings. Never delay attach, poll dormant sessions,
// or send a separate event to every viewer for the same sample.
export function hostUsage(
  cwd: string,
  publish: (value: HostUsage) => void,
  read = sample,
) {
  let current: HostUsage | undefined;
  let last = -Infinity;
  let pending = false;
  return {
    current: () => current,
    refresh() {
      const now = Date.now();
      if (pending || now - last < 12000) return;
      last = now;
      pending = true;
      void read(cwd)
        .then((value) => {
          if (
            current &&
            current.cpuPct === value.cpuPct &&
            current.freeBytes === value.freeBytes
          )
            return;
          current = value;
          publish(value);
        })
        .catch((error: unknown) => {
          console.warn('Host usage unavailable', error);
        })
        .finally(() => {
          pending = false;
        });
    },
  };
}
