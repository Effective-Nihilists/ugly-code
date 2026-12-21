// The account's rate-limit windows (5-hour and weekly) as a live proxy last
// reported them, for the Home budget line. Claude reports them from its
// rate-limit events, Codex from account/rateLimits/updated; each proxy task keeps
// the latest and answers it in `status`.
import { z } from 'zod';
import type { HarnessKind, UsageInfo } from './types';

export const UsageLimitsSchema = z.object({
  fiveHourPct: z.number().optional(),
  weekPct: z.number().optional(),
  /** Epoch seconds (or ms) when the window resets. */
  fiveHourResetsAt: z.number().optional(),
  weekResetsAt: z.number().optional(),
  /** Epoch ms of the report. */
  at: z.number(),
});
export type UsageLimits = z.infer<typeof UsageLimitsSchema>;

const KEYS = [
  'fiveHourPct',
  'weekPct',
  'fiveHourResetsAt',
  'weekResetsAt',
] as const;

/** Fold a usage update into the last known windows; unchanged when it names none. */
export function noteLimits(
  prev: UsageLimits | undefined,
  u: UsageInfo,
  now: number,
): UsageLimits | undefined {
  if (!KEYS.some((k) => u[k] !== undefined)) return prev;
  const next: UsageLimits = { ...(prev ?? {}), at: now };
  for (const k of KEYS) {
    const val = u[k];
    if (val !== undefined) next[k] = val;
  }
  return next;
}

/** Per harness, the newest windows any live proxy reported. */
export function latestLimits(
  live: { harness?: HarnessKind; limits?: UsageLimits }[],
): Partial<Record<HarnessKind, UsageLimits>> {
  const out: Partial<Record<HarnessKind, UsageLimits>> = {};
  for (const l of live) {
    if (l.limits === undefined) continue;
    const h = l.harness ?? 'claude';
    const cur = out[h];
    if (cur === undefined || l.limits.at > cur.at) out[h] = l.limits;
  }
  return out;
}
