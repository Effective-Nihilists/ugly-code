// Text for the header usage badge and its details popover.
import type { UsageInfo } from '../../../shared/harness/types';
import { formatBytes } from './homeModel';
import { assetBadgeLine } from './assetSpendModel';

const pct = (n: number): string => `${Math.round(n)}%`;

/** The SDK reports reset times in epoch seconds; accept milliseconds too. */
function resetText(at: number | undefined): string {
  if (at === undefined) return '';
  const ms = at < 1e12 ? at * 1000 : at;
  return ` (resets ${new Date(ms).toLocaleString()})`;
}

/** One compact badge: "78% of week · 42% context · 212 MB"; null when nothing is known. */
export function usageBadgeText(
  u: UsageInfo,
  diskBytes?: number,
): string | null {
  const parts: string[] = [];
  if (u.weekPct !== undefined) parts.push(`${pct(u.weekPct)} of week`);
  if (u.contextPct !== undefined) parts.push(`${pct(u.contextPct)} context`);
  if (diskBytes !== undefined) parts.push(formatBytes(diskBytes));
  const assets = assetBadgeLine(u.assets);
  if (assets !== null) parts.push(assets);
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function usageDetailRows(
  u: UsageInfo,
  diskBytes?: number,
): { label: string; value: string }[] {
  const rows: { label: string; value: string }[] = [];
  if (u.contextPct !== undefined)
    rows.push({ label: 'Context', value: pct(u.contextPct) });
  if (u.fiveHourPct !== undefined)
    rows.push({
      label: '5-hour',
      value: `${pct(u.fiveHourPct)}${resetText(u.fiveHourResetsAt)}`,
    });
  if (u.weekPct !== undefined)
    rows.push({
      label: 'Week',
      value: `${pct(u.weekPct)}${resetText(u.weekResetsAt)}`,
    });
  if (diskBytes !== undefined)
    rows.push({ label: 'Session disk', value: formatBytes(diskBytes) });
  return rows;
}
