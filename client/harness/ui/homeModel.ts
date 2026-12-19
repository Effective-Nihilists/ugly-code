// Pure model for the Home page: merges the on-disk session rows with the live
// status of our own proxies, and derives the inbox and footer figures.
import type { ProxyState, SessionRow } from '../../../shared/harness/types';

export interface LiveStatus {
  sessionId: string;
  state: ProxyState;
  pending: number;
}

export interface HomeModel {
  inbox: SessionRow[];
  rows: SessionRow[];
  totalBytes: number;
  over50MB: number;
}

export const MB = 1024 * 1024;
export const GB = 1024 * MB;

function applyLive(row: SessionRow, live: LiveStatus | undefined): SessionRow {
  if (!live) return row;
  if (live.pending > 0 || live.state === 'needs_you') return { ...row, status: 'needs_you' };
  if (live.state === 'running') return { ...row, status: 'working' };
  // Our own proxy owns this session, so it is never watch only.
  if (row.status === 'watch_only') return { ...row, status: 'idle' };
  return row;
}

export function buildHomeModel(rows: SessionRow[], live: LiveStatus[]): HomeModel {
  const byId = new Map(live.map((l) => [l.sessionId, l]));
  const merged = rows
    .map((r) => applyLive(r, byId.get(r.sessionId)))
    .sort((a, b) => b.lastActive - a.lastActive);
  return {
    inbox: merged.filter((r) => r.status === 'needs_you'),
    rows: merged,
    totalBytes: merged.reduce((n, r) => n + r.diskBytes, 0),
    over50MB: merged.filter((r) => r.diskBytes > 50 * MB).length,
  };
}

export function formatBytes(n: number): string {
  if (n >= GB) return `${(n / GB).toFixed(1)} GB`;
  if (n >= MB) return `${Math.round(n / MB)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export function formatActive(ts: number, now: number = Date.now()): string {
  const s = Math.max(0, Math.floor((now - ts) / 1000));
  if (s < 60) return 'now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h`;
  const d = Math.floor(h / 24);
  if (d === 1) return 'Yesterday';
  if (d < 7) return `${d} days`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
