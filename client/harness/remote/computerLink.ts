// The computer link inside the harness-index task: this desktop's identity, the
// relay connection, and the remote host over the per-session proxy tasks. Phone
// access is OFF until the user switches it on (~/.ugly-code/remote.json). It runs
// only with the session token Studio gives a task started with an `origin` param,
// only toward production or a local dev server, and only after the server says the
// token belongs to the account this computer is linked to (checked again on every
// reconnect and every 5 minutes; a rejected token or another account stops it).
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { native } from 'ugly-app/native';
import { repoName } from '../../../shared/harness/paths';
import {
  relayOriginAllowed,
  type RemoteSessionRow,
} from '../../../shared/harness/remote';
import {
  ProxyEventSchema,
  StatusSchema,
} from '../../../shared/harness/schemas';
import type { ProxyState, SessionRow } from '../../../shared/harness/types';
import { detectClaudeCli } from '../../studio/agent/claudeCliDetect';
import { openProxy, proxyTaskId } from '../proxy/proxyClient';
import { z } from 'zod';
import {
  loadOrCreateComputer,
  renameComputer,
  renewComputerId,
  type Computer,
  type ComputerFs,
} from './computerIdentity';
import { createRelayLink, nodeWsFactory, type RelayLink } from './relayLink';
import {
  createRemoteHost,
  type HostTasks,
  type RemoteHost,
} from './remoteHost';
import {
  checkAccount,
  createPairing,
  createRemoteSettings,
  type Pairing,
  type PairRequest,
  type Phone,
  type RemoteSettings,
} from './remoteSettings';

const TICK_MS = 3000;
/** Re-check the token's account this often (and on every reconnect). */
const VERIFY_EVERY_MS = 5 * 60_000;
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
export function remoteRows(
  rows: SessionRow[],
  live: LiveStatus[],
  max = MAX_ROWS,
): RemoteSessionRow[] {
  const byId = new Map(live.map((s) => [s.sessionId, s]));
  return [...rows]
    .filter((r) => /^[A-Za-z0-9_-]{1,80}$/.test(r.sessionId))
    .sort((a, b) => b.lastActive - a.lastActive)
    .slice(0, max)
    .map((r) => {
      const s = byId.get(r.sessionId);
      const status: RemoteSessionRow['status'] =
        s === undefined
          ? 'not_running'
          : s.pending > 0
            ? 'needs_you'
            : s.state === 'running'
              ? 'working'
              : 'idle';
      return {
        sessionId: r.sessionId,
        title: r.title,
        repo: repoName(r.cwd),
        lastActive: r.lastActive,
        status,
        pending: s?.pending ?? 0,
      };
    });
}

export interface LinkStatus {
  enabled: boolean;
  reason?: string;
  /** The token was rejected: a fresh index task gets a fresh one from Studio. */
  signedOut?: boolean;
  origin?: string;
  connected: boolean;
  registered: boolean;
  error?: string;
  watching: number;
  requests: PairRequest[];
  phones: Phone[];
}

export interface ComputerLinkHandle {
  computer(): Promise<Computer>;
  rename(name: string): Promise<Computer>;
  setEnabled(on: boolean): Promise<LinkStatus>;
  decidePhone(deviceId: string, allow: boolean): Promise<LinkStatus>;
  removePhone(deviceId: string): Promise<LinkStatus>;
  status(): LinkStatus;
}

const WhoAmISchema = z.object({ userId: z.string().min(1) });

export function startComputerLink(o: {
  origin: string | undefined;
  token: string | undefined;
  listSessionRows(live: string[]): Promise<SessionRow[]>;
}): ComputerLinkHandle {
  const home = homedir();
  let current: Computer | null = null;
  const computerP = loadOrCreateComputer(fs, home, hostname(), random8).then(
    (c) => {
      current = c;
      return c;
    },
  );
  const settingsP: Promise<RemoteSettings> = createRemoteSettings(fs, home);
  let pairing: Pairing | null = null;
  const pairingP = settingsP.then((s) => {
    pairing = createPairing(s, () => Date.now());
    return pairing;
  });

  let host: RemoteHost | null = null;
  let link: RelayLink | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopReason: string | undefined;
  let signedOut = false;
  /** The user just switched phone access on: link the computer to whoever is signed in. */
  let claim = false;
  let lastVerify = 0;
  let verifying = false;

  const missing = (): string | undefined => {
    if (o.origin === undefined || o.origin === '')
      return 'This copy of the index task was started without the app origin.';
    if (!relayOriginAllowed(o.origin))
      return 'Phone access only connects to code.ugly.bot or a local dev server.';
    if (o.token === undefined || o.token === '')
      return 'Ugly Studio did not give the task a sign-in token.';
    return undefined;
  };

  const prefix = 'harness:claude:';
  const liveSessions = async (): Promise<string[]> =>
    (await native.task.enum())
      .filter((t) => t.status === 'running' && t.id.startsWith(prefix))
      .map((t) => t.id.slice(prefix.length));

  const tasks: HostTasks = {
    liveSessions,
    call: (sessionId, method, payload) =>
      native.task.call(proxyTaskId('claude', sessionId), method, payload),
    listen: (sessionId, cb) =>
      native.task.listen(proxyTaskId('claude', sessionId), (event, data) => {
        if (event !== 'proxy') return;
        const r = ProxyEventSchema.safeParse(data);
        if (r.success) cb(r.data);
      }),
    async start(sessionId) {
      const row = (await o.listSessionRows([])).find(
        (r) => r.sessionId === sessionId,
      );
      if (!row || row.cwd === '')
        throw new Error('That session is not on this computer.');
      const claudePath = await detectClaudeCli(row.cwd);
      if (claudePath === null)
        throw new Error('Claude Code was not found on this computer.');
      await openProxy({ sessionId, cwd: row.cwd, resume: true, claudePath });
    },
  };

  const liveStatuses = async (): Promise<LiveStatus[]> => {
    const ids = await liveSessions();
    const all = await Promise.all(
      ids.map(async (sessionId) => {
        try {
          const r = StatusSchema.safeParse(
            await native.task.call(proxyTaskId('claude', sessionId), 'status'),
          );
          return r.success
            ? { sessionId, state: r.data.state, pending: r.data.pending }
            : null;
        } catch {
          return null;
        }
      }),
    );
    return all.filter((x): x is LiveStatus => x !== null);
  };

  const stop = (reason: string | undefined): void => {
    stopReason = reason;
    if (timer !== null) clearInterval(timer);
    timer = null;
    host?.stop();
    host = null;
    link?.close();
    link = null;
  };

  /** Ask the server whose token this is; start serving, or stop. */
  const verify = async (l: RelayLink): Promise<void> => {
    if (verifying) return;
    verifying = true;
    try {
      const settings = await settingsP;
      const p = await pairingP;
      const r = await checkAccount({
        async whoami() {
          const w = WhoAmISchema.safeParse(await l.post('remoteWhoAmI', {}));
          if (!w.success) throw new Error('malformed whoami reply');
          return w.data.userId;
        },
        settings,
        claim,
        renew: async () => {
          current = await renewComputerId(fs, home, hostname(), random8);
        },
        clearPhones: () => p.clear(),
      });
      if (link !== l) return; // switched off meanwhile
      if (r.ok === 'retry') return; // network trouble: the next reconnect or tick checks again
      lastVerify = Date.now();
      if (!r.ok) {
        signedOut = r.signedOut;
        stop(r.reason);
        return;
      }
      claim = false;
      if (host === null) {
        const c = current ?? (await computerP);
        host = createRemoteHost({
          link: l,
          computer: () => current ?? c,
          tasks,
          pairing: p,
          async listRows() {
            const live = await liveStatuses();
            return remoteRows(
              await o.listSessionRows(live.map((s) => s.sessionId)),
              live,
            );
          },
          now: () => Date.now(),
        });
      }
      await host.register();
    } finally {
      verifying = false;
    }
  };

  const tick = async (l: RelayLink): Promise<void> => {
    if (link !== l) return;
    if (l.state() === 'open' && Date.now() - lastVerify > VERIFY_EVERY_MS)
      await verify(l);
    const h = host;
    if (h === null) return;
    // Our id belongs to another account (a reinstall elsewhere, a copied file): take a new one.
    if (/belongs to another account/i.test(h.status().error ?? '')) {
      current = await renewComputerId(fs, home, hostname(), random8);
      await h.register();
    }
    await h.tick();
  };

  const start = (): void => {
    if (link !== null) return;
    const why = missing();
    if (why !== undefined || o.origin === undefined || o.token === undefined) {
      stopReason = why;
      return;
    }
    stopReason = undefined;
    signedOut = false;
    lastVerify = 0;
    const l = createRelayLink({
      origin: o.origin,
      token: o.token,
      ws: nodeWsFactory(),
      fetch: globalThis.fetch.bind(globalThis),
    });
    link = l;
    // On every (re)connect: check the token's account before serving anything.
    l.onOpen(() => {
      void verify(l).catch((e: unknown) => {
        console.warn('remote: account check failed', e);
      });
    });
    timer = setInterval(() => {
      tick(l).catch((e: unknown) => {
        console.warn('remote: tick failed', e);
      });
    }, TICK_MS);
  };

  void settingsP.then((s) => {
    if (s.get().enabled) start();
    else stopReason = 'Phone access is off.';
  });

  const status = (): LinkStatus => {
    const s = host?.status() ?? {
      connected: link?.state() === 'open',
      registered: false,
      watching: 0,
    };
    const p = pairing;
    return {
      enabled: link !== null,
      ...(stopReason !== undefined ? { reason: stopReason } : {}),
      ...(signedOut ? { signedOut: true } : {}),
      ...(o.origin !== undefined ? { origin: o.origin } : {}),
      ...s,
      requests: p?.requests(Date.now()) ?? [],
      phones: p?.phones() ?? [],
    };
  };

  return {
    computer: () => (current !== null ? Promise.resolve(current) : computerP),
    async rename(name) {
      const c = await renameComputer(fs, home, hostname(), random8, name);
      current = c;
      await host?.register();
      return c;
    },
    async setEnabled(on) {
      const s = await settingsP;
      await s.update((x) => ({ ...x, enabled: on }));
      if (on) {
        claim = true;
        start();
      } else {
        stop('Phone access is off.');
      }
      return status();
    },
    async decidePhone(deviceId, allow) {
      await (await pairingP).decide(deviceId, allow);
      return status();
    },
    async removePhone(deviceId) {
      await (await pairingP).remove(deviceId);
      return status();
    },
    status,
  };
}
