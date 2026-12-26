import { z } from 'zod';
import type { UsageInfo } from '../../../shared/harness/types';

// Structured /usage reports percentages, unlike fractional rate_limit_event values.
const percent = z.number().min(0).max(100).nullish().catch(undefined);
const windowSchema = z
  .object({
    utilization: percent,
    utilization_precise: percent,
    resets_at: z.string().nullish().catch(undefined),
  })
  .nullish()
  .catch(undefined);
const response = z.object({
  rate_limits: z
    .object({
      five_hour: windowSchema,
      seven_day: windowSchema,
    })
    .nullish(),
});

export function planUsage(
  raw: unknown,
  before: UsageInfo,
  current: UsageInfo,
): UsageInfo {
  const limits = response.safeParse(raw).data?.rate_limits;
  const usage: UsageInfo = {};
  for (const key of ['fiveHour', 'week'] as const) {
    // A live event that arrived during the read wins for its own window.
    if (
      before[`${key}Pct`] !== current[`${key}Pct`] ||
      before[`${key}ResetsAt`] !== current[`${key}ResetsAt`]
    )
      continue;
    const window = key === 'fiveHour' ? limits?.five_hour : limits?.seven_day;
    const value = window?.utilization_precise ?? window?.utilization;
    if (value == null) continue;
    usage[`${key}Pct`] = value;
    const reset = Date.parse(window?.resets_at ?? '');
    if (Number.isFinite(reset)) usage[`${key}ResetsAt`] = reset / 1000;
  }
  return usage;
}
