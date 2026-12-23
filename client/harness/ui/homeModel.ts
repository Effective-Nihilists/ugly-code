// Pure model for the Home page: merges the on-disk session rows with the live
// status of our own proxies, and derives the inbox and footer figures.
import type {
  AgentRow,
  ChatCursor,
  HarnessKind,
  ProxyState,
  SessionRow,
} from '../../../shared/harness/types';
import type { ForkStatus } from '../../../shared/harness/forks';
import { harnessLabel } from '../../../shared/harness/harnessRoute';
import { repoName } from '../../../shared/harness/paths';
import type { UsageLimits } from '../../../shared/harness/usageLimits';
import { isNew, lastFinishedAt, type SeenState } from './sessionMarks';

export interface LiveStatus {
  draft?: { cwd: string; createdAt: number };
  updatePreview?: string;
  cursor?: ChatCursor;
  sessionId: string;
  state: ProxyState;
  pending: number;
  /** Epoch ms the proxy's last turn ended; absent until one does. */
  turnStartedAt?: number;
  lastTurnEndedAt?: number;
  /** Sub-agents running now: a background one keeps the session working after the turn. */
  agentNames?: string[];
  agentRows?: AgentRow[];
  agents?: number;
  /** Absent: Claude. */
  harness?: HarnessKind;
  /** The account's 5-hour and weekly windows as this proxy last heard them. */
  limits?: UsageLimits;
}

export interface HomeModel {
  inbox: SessionRow[];
  rows: SessionRow[];
  totalBytes: number;
  over50MB: number;
}

export const MB = 1024 * 1024;
export const GB = 1024 * MB;

/** Status comes only from our own proxy tasks: no proxy means not running. */
export function applyLive(
  row: SessionRow,
  live: LiveStatus | undefined,
): SessionRow {
  if (!live) return { ...row, status: 'not_running' };
  if (live.agents)
    row = {
      ...row,
      agents: live.agents,
      ...(live.agentNames ? { agentNames: live.agentNames } : {}),
    };
  const start = live.turnStartedAt;
  if (start !== undefined) {
    const end = live.lastTurnEndedAt;
    if (end !== undefined && end >= start)
      row = { ...row, turnDurationMs: end - start };
    else if (live.state === 'running' || live.state === 'needs_you')
      row = { ...row, turnStartedAt: start };
  }
  if (live.pending > 0 || live.state === 'needs_you')
    return { ...row, status: 'needs_you' };
  if (live.state === 'running' || (live.agents ?? 0) > 0)
    return { ...row, status: 'working' };
  return { ...row, status: 'idle' };
}

export function buildHomeModel(
  rows: SessionRow[],
  live: LiveStatus[],
): HomeModel {
  const byId = new Map(live.map((l) => [l.sessionId, l]));
  // New threads have a live proxy before their first saved message.
  const indexed = new Set(rows.map((row) => row.sessionId));
  const drafts: SessionRow[] = [];
  for (const [sessionId, s] of byId) {
    if (!s.draft || indexed.has(sessionId)) continue;
    drafts.push({
      sessionId,
      harness: s.harness ?? 'claude',
      title: 'New session',
      cwd: s.draft.cwd,
      createdAt: s.draft.createdAt,
      lastActive: s.draft.createdAt,
      status: 'idle',
      diskBytes: 0,
    });
  }
  const merged = [...rows, ...drafts]
    .map((r) => applyLive(r, byId.get(r.sessionId)))
    .sort((a, b) => b.lastActive - a.lastActive);
  return {
    inbox: merged.filter((r) => r.status === 'needs_you'),
    rows: merged,
    totalBytes: merged.reduce((n, r) => n + r.diskBytes, 0),
    over50MB: merged.filter((r) => r.diskBytes > 50 * MB).length,
  };
}

/** A fork ran a turn of its own: a fresh one holds only what it copied. */
function hasRun(r: SessionRow, live: LiveStatus | undefined): boolean {
  if (live?.lastTurnEndedAt !== undefined) return true;
  const made = r.fork?.createdAt;
  return made !== undefined && r.lastActive > made;
}

/** A copied fork has no completion until it runs its own turn. */
export function unreadCompletion(
  row: SessionRow,
  live: LiveStatus | undefined,
  seen: SeenState | null,
): number | undefined {
  if (live?.state === 'error' || (row.fork && !hasRun(row, live)))
    return undefined;
  return isNew(row, live, seen) ? lastFinishedAt(row, live) : undefined;
}

/**
 * Active forks that finished a turn you have not looked at yet, whether or not
 * the proxy still runs (an idle one stops itself after a while):
 * Home lists them under "Waiting on you" as "Fork finished". `rows` carry live
 * status already (buildHomeModel's rows).
 */
export function forkDoneRows(
  rows: SessionRow[],
  live: LiveStatus[],
  seen: SeenState | null,
): SessionRow[] {
  const byId = new Map(live.map((l) => [l.sessionId, l]));
  return rows.filter(
    (r) =>
      r.fork?.status === 'active' &&
      (r.status === 'idle' || r.status === 'not_running') &&
      hasRun(r, byId.get(r.sessionId)) &&
      isNew(r, byId.get(r.sessionId), seen),
  );
}

export type InboxKind = 'needs_you' | 'fork_done';

export interface InboxEntry {
  kind: InboxKind;
  row: SessionRow;
  /** Theme colour of the row's dot: amber only for a question. */
  tone: 'warn' | 'accent';
  /** The row's label. */
  label: string;
}

/** The "Waiting on you" list: questions first, then finished forks. */
export function inboxEntries(
  inbox: SessionRow[],
  forkDone: SessionRow[],
): InboxEntry[] {
  return [
    ...inbox.map((row) => ({
      kind: 'needs_you' as const,
      row,
      tone: 'warn' as const,
      label: 'Answer',
    })),
    ...forkDone.map((row) => ({
      kind: 'fork_done' as const,
      row,
      tone: 'accent' as const,
      label: 'Fork finished',
    })),
  ];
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
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export type HomeFilter = 'all' | 'favorites' | 'running' | 'largest';
/** Which harness's sessions to show; Home offers it only when both are present. */
export type HarnessFilter = 'all' | HarnessKind;

export function harnessKinds(rows: SessionRow[]): Record<HarnessKind, boolean> {
  return {
    claude: rows.some((r) => r.harness === 'claude'),
    codex: rows.some((r) => r.harness === 'codex'),
  };
}

/**
 * Only All groups favorites first. Running and Largest keep a single ordering.
 */
export function homeGroups(
  rows: SessionRow[],
  o: {
    query: string;
    filter: HomeFilter;
    favorites: ReadonlySet<string>;
    harness?: HarnessFilter;
  },
): { favorites: SessionRow[]; rest: SessionRow[] } {
  const q = o.query.trim().toLowerCase();
  const h = o.harness ?? 'all';
  const out = rows.filter(
    (r) =>
      (h === 'all' || r.harness === h) &&
      (q === '' ||
        r.title.toLowerCase().includes(q) ||
        r.cwd.toLowerCase().includes(q) ||
        rowRepo(r).toLowerCase().includes(q)),
  );
  if (o.filter === 'running')
    return {
      favorites: [],
      rest: out.filter((r) => r.status !== 'not_running'),
    };
  if (o.filter === 'largest')
    return {
      favorites: [],
      rest: out.sort((a, b) => b.diskBytes - a.diskBytes),
    };
  const favorites = out.filter((r) => o.favorites.has(r.sessionId));
  const rest =
    o.filter === 'favorites'
      ? []
      : out.filter((r) => !o.favorites.has(r.sessionId));
  return { favorites, rest };
}

/** The repo a row names: a fork's own folder is a worktree named by an id. */
export function rowRepo(r: Pick<SessionRow, 'cwd' | 'fork'>): string {
  return repoName(r.fork?.repoRoot ?? r.cwd);
}

/** The line under a fork's title: "Fork of <title>". */
export function forkOfText(f: {
  status: ForkStatus;
  sourceTitle?: string;
}): string {
  const of = f.sourceTitle !== undefined ? ` of ${f.sourceTitle}` : '';
  return f.status === 'discarded' ? `Discarded fork${of}` : `Fork${of}`;
}

export function agentSummary(r: {
  agents?: number | undefined;
  agentNames?: string[] | undefined;
}) {
  if (!r.agents) return '';
  return (
    ' · ' +
    String(r.agents) +
    (r.agents === 1 ? ' subagent' : ' subagents') +
    (r.agentNames?.length ? ' · ' + r.agentNames.join(', ') : '')
  );
}

// Put agents before the branch so their names stay visible on narrow rows.
export function rowSubtitle(r: SessionRow): string {
  const agent = ` · ${harnessLabel(r.harness)}`;
  return `${rowRepo(r)}${agent}${agentSummary(r)}${r.branch !== undefined ? ` · ${r.branch}` : ''}`;
}
