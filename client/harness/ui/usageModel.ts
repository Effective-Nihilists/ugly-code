// Text for the header usage badge and its details popover.
import { harnessLabel } from '../../../shared/harness/harnessRoute';
import type { HarnessKind, UsageInfo } from '../../../shared/harness/types';
import {
  latestLimits,
  type UsageLimits,
} from '../../../shared/harness/usageLimits';
import { formatBytes } from './homeModel';
import { assetBadgeLine } from './assetSpendModel';

const pct = (n: number): string => `${Math.round(n)}%`;

/** The SDK reports reset times in epoch seconds; accept milliseconds too. */
function resetText(at: number | undefined): string {
  if (at === undefined) return '';
  const ms = at < 1e12 ? at * 1000 : at;
  return ` (resets ${new Date(ms).toLocaleString()})`;
}

function remaining(at: number | undefined): string {
  if (!at) return '';
  const ms = (at < 1e12 ? at * 1000 : at) - Date.now();
  if (ms <= 0) return '';
  const hours = ms / 3600000;
  const [n, unit] =
    hours >= 24
      ? [Math.round(hours / 2.4) / 10, 'day']
      : hours >= 1
        ? [Math.floor(hours), 'hour']
        : [Math.ceil(hours * 60), 'minute'];
  return ' · ' + String(n) + ' ' + unit + (n === 1 ? '' : 's') + ' left';
}

function hostStats(host: UsageInfo['host']) {
  const cpu = host?.cpuPct;
  const free = host?.freeBytes;
  return [
    ...(cpu === undefined ? [] : [{ label: 'CPU', value: pct(cpu) }]),
    ...(free === undefined
      ? []
      : [{ label: 'Free disk', value: formatBytes(free) }]),
  ];
}

export function hostBadgeText(host: UsageInfo['host']) {
  return (
    hostStats(host)
      .map((r) => (r.label === 'CPU' ? 'CPU ' + r.value : r.value + ' free'))
      .join(' · ') || null
  );
}

export function usageBadgeText(
  u: UsageInfo,
  diskBytes?: number,
): string | null {
  const parts: string[] = [];
  if (u.weekPct !== undefined)
    parts.push(`${pct(u.weekPct)} of week used${remaining(u.weekResetsAt)}`);
  else if (u.fiveHourPct !== undefined)
    parts.push(
      `${pct(u.fiveHourPct)} of 5-hour limit used${remaining(u.fiveHourResetsAt)}`,
    );
  else if (u.costUsd !== undefined)
    parts.push(`$${u.costUsd.toFixed(2)} session cost`);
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
  for (const category of u.categories ?? [])
    rows.push({
      label: category.name,
      value: category.tokens.toLocaleString() + ' tokens',
    });
  if (u.lastCostUsd !== undefined)
    rows.push({ label: 'Last turn', value: '$' + u.lastCostUsd.toFixed(4) });
  if (u.costUsd !== undefined)
    rows.push({ label: 'Session cost', value: '$' + u.costUsd.toFixed(4) });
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
  rows.push(...hostStats(u.host));
  return rows;
}

export interface BudgetLine {
  harness: HarnessKind;
  /** "Codex: 42% of 5-hour · 61% of week". */
  text: string;
  compact: string;
  /** When each window resets, for the line's tooltip; '' when unknown. */
  title: string;
}

function windowsText(l: UsageLimits): string | null {
  const parts: string[] = [];
  if (l.fiveHourPct !== undefined)
    parts.push(`${pct(l.fiveHourPct)} of 5-hour`);
  if (l.weekPct !== undefined) parts.push(`${pct(l.weekPct)} of week`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * Home's budget lines: per harness, the newest 5-hour and weekly windows a live
 * proxy reported, Claude first. Empty when no live proxy has reported any.
 */
export function budgetLines(
  live: { harness?: HarnessKind; limits?: UsageLimits }[],
  session?: { harness: HarnessKind; usage: UsageInfo } | null,
): BudgetLine[] {
  const latest = latestLimits(live);
  // The active session can report a window missing from the session list.
  if (session) {
    latest[session.harness] = {
      at: 0,
      ...session.usage,
      ...latest[session.harness],
    };
  }
  const out: BudgetLine[] = [];
  for (const h of ['claude', 'codex'] as const) {
    const l = latest[h];
    const text = l === undefined ? null : windowsText(l);
    if (l === undefined || text === null) continue;
    out.push({
      harness: h,
      text: `${harnessLabel(h)}: ${text}`,
      compact: [
        l.fiveHourPct !== undefined ? `5h ${pct(l.fiveHourPct)}` : '',
        l.weekPct !== undefined ? `Week ${pct(l.weekPct)}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
      title: [
        l.fiveHourResetsAt !== undefined
          ? `5-hour${resetText(l.fiveHourResetsAt)}`
          : '',
        l.weekResetsAt !== undefined ? `Week${resetText(l.weekResetsAt)}` : '',
      ]
        .filter((x) => x !== '')
        .join('\n'),
    });
  }
  return out;
}
