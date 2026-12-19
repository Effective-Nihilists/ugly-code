// Starts the computer link inside the harness-index task: this desktop's identity,
// the relay connection, and the remote host over the per-session proxy tasks.
// Only runs when Studio gave the task the user's session token (it does for a
// task started with an `origin` param).
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { native } from 'ugly-app/native';
import { repoName } from '../../../shared/harness/paths';
import type { RemoteSessionRow } from '../../../shared/harness/remote';
import { ProxyEventSchema, StatusSchema } from '../../../shared/harness/schemas';
import type { ProxyState, SessionRow } from '../../../shared/harness/types';
import { detectClaudeCli } from '../../studio/agent/claudeCliDetect';
import { openProxy, proxyTaskId } from '../proxy/proxyClient';
import { loadOrCreateComputer, renameComputer, type Computer, type ComputerFs } from './computerIdentity';
import { createRelayLink, nodeWsFactory, type RelayLink } from './relayLink';
import { createRemoteHost, type HostTasks, type RemoteHost } from './remoteHost';

const TICK_MS = 3000;
const MAX_ROWS = 60;

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function random8(): string {
  const b = randomBytes(5);
  let bits = 0;
  let acc = 0;
  let out = '';
  for (const byte of b) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(acc >> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return out;
}

const fs: ComputerFs = {
  readFile: (p) => readFile(p, 'utf8'),
  writeFile: (p, d) => writeFile(p, d, 'utf8'),
  rename: (a, b) => rename(a, b),
  mkdir: async (p) => {
    await mkdir(p, { recursive: true });
  },
};

export interface LiveStatus {
  sessionId: string;
  state: ProxyState;
  pending: number;
}

/** Home rows for a phone: newest first, status from our own live proxies. */
export function remoteRows(rows: SessionRow[], live: LiveStatus[], max = MAX_ROWS): RemoteSessionRow[] {
  const byId = new Map(live.map((s) => [s.sessionId, s]));
  return [...rows]
    .filter((r) => /^[A-Za-z0-9_-]{1,80}$/.test(r.sessionId))
    .sort((a, b) => b.lastActive - a.lastActive)
    .slice(0, max)
    .map((r) => {
      const s = byId.get(r.sessionId);
      const status: RemoteSessionRow['status'] =
        s === undefined ? 'not_running' : s.pending > 0 ? 'needs_you' : s.state === 'running' ? 'working' : 'idle';
      return { sessionId: r.sessionId, title: r.title, repo: repoName(r.cwd), lastActive: r.lastActive, status, pending: s?.pending ?? 0 };
    });
}

export interface ComputerLinkHandle {
  computer(): Promise<Computer>;
  rename(name: string): Promise<Computer>;
  status(): { enabled: boolean; reason?: string; connected: boolean; registered: boolean; error?: string; watching: number };
}

export function startComputerLink(o: {
  origin: string | undefined;
  token: string | undefined;
  listSessionRows(live: string[]): Promise<SessionRow[]>;
}): ComputerLinkHandle {
  const home = homedir();
  let current: Computer | null = null;
  const computerP = loadOrCreateComputer(fs, home, hostname(), random8).then((c) => {
    current = c;
    return c;
  });

  let host: RemoteHost | null = null;
  let link: RelayLink | null = null;
  let reason: string | undefined;
  if (o.origin === undefined || o.origin === '') reason = 'This copy of the index task was started without the app origin.';
  else if (o.token === undefined || o.token === '') reason = 'Ugly Studio did not give the task a sign-in token.';

  const prefix = 'harness:claude:';
  const liveSessions = async (): Promise<string[]> =>
    (await native.task.enum()).filter((t) => t.status === 'running' && t.id.startsWith(prefix)).map((t) => t.id.slice(prefix.length));

  const tasks: HostTasks = {
    liveSessions,
    call: (sessionId, method, payload) => native.task.call(proxyTaskId('claude', sessionId), method, payload),
    listen: (sessionId, cb) =>
      native.task.listen(proxyTaskId('claude', sessionId), (event, data) => {
        if (event !== 'proxy') return;
        const r = ProxyEventSchema.safeParse(data);
        if (r.success) cb(r.data);
      }),
    async start(sessionId) {
      const row = (await o.listSessionRows([])).find((r) => r.sessionId === sessionId);
      if (!row || row.cwd === '') throw new Error('That session is not on this computer.');
      const claudePath = await detectClaudeCli(row.cwd);
      if (claudePath === null) throw new Error('Claude Code was not found on this computer.');
      await openProxy({ sessionId, cwd: row.cwd, resume: true, claudePath });
    },
  };

  const liveStatuses = async (): Promise<LiveStatus[]> => {
    const ids = await liveSessions();
    const all = await Promise.all(
      ids.map(async (sessionId) => {
        try {
          const r = StatusSchema.safeParse(await native.task.call(proxyTaskId('claude', sessionId), 'status'));
          return r.success ? { sessionId, state: r.data.state, pending: r.data.pending } : null;
        } catch {
          return null;
        }
      }),
    );
    return all.filter((x): x is LiveStatus => x !== null);
  };

  if (reason === undefined && o.origin !== undefined && o.token !== undefined) {
    const l = createRelayLink({ origin: o.origin, token: o.token, ws: nodeWsFactory(), fetch: globalThis.fetch.bind(globalThis) });
    link = l;
    void computerP.then((c) => {
      host = createRemoteHost({
        link: l,
        computer: () => current ?? c,
        tasks,
        async listRows() {
          const live = await liveStatuses();
          return remoteRows(await o.listSessionRows(live.map((s) => s.sessionId)), live);
        },
        now: () => Date.now(),
      });
      // The socket may have opened before the host existed.
      if (l.state() === 'open') void host.register();
      setInterval(() => {
        host?.tick().catch((e: unknown) => {
          console.warn('remote: tick failed', e);
        });
      }, TICK_MS);
    });
  }

  return {
    computer: () => computerP,
    async rename(name) {
      const c = await renameComputer(fs, home, hostname(), random8, name);
      current = c;
      await host?.register();
      return c;
    },
    status() {
      const s = host?.status() ?? { connected: link?.state() === 'open', registered: false, watching: 0 };
      return { enabled: reason === undefined, ...(reason !== undefined ? { reason } : {}), ...s };
    },
  };
}
