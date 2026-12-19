// Text for the header usage badge and its details popover.
import type { UsageInfo } from '../../../shared/harness/types';
import { formatBytes } from './homeModel';

const pct = (n: number): string => `${Math.round(n)}%`;

/** One compact badge: "78% of week · 42% context · 212 MB"; null when nothing is known. */
export function usageBadgeText(u: UsageInfo, diskBytes?: number): string | null {
  const parts: string[] = [];
  if (u.weekPct !== undefined) parts.push(`${pct(u.weekPct)} of week`);
  if (u.contextPct !== undefined) parts.push(`${pct(u.contextPct)} context`);
  if (diskBytes !== undefined) parts.push(formatBytes(diskBytes));
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function usageDetailRows(u: UsageInfo, diskBytes?: number): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  if (u.contextPct !== undefined) rows.push({ label: 'Context', value: pct(u.contextPct) });
  if (u.fiveHourPct !== undefined) rows.push({ label: '5-hour', value: pct(u.fiveHourPct) });
  if (u.weekPct !== undefined) {
    const reset = u.resetsAt !== undefined ? ` (resets ${new Date(u.resetsAt).toLocaleString()})` : '';
    rows.push({ label: 'Week', value: `${pct(u.weekPct)}${reset}` });
  }
  if (diskBytes !== undefined) rows.push({ label: 'Session disk', value: formatBytes(diskBytes) });
  return rows;
}
