// The harness-lsp server pool (task side): one language server process per
// key (lspKey: server, root and the page that opened it). A framed pipe plus lifecycle: install (through
// deps.ensure), spawn, idle stop, LRU cap, crash limits. It answers the few
// server-to-client requests the editor cannot (configuration, progress,
// capability registration) and forwards everything else as event `lsp`.
// Task-side only (node builtins).
import { spawn } from 'node:child_process';
import path from 'node:path';
import {
  lspKey,
  type LspOpenReply,
  type LspOpenRequest,
  type LspServerId,
  type LspState,
  type LspStatusEvent,
} from '../../../shared/harness/lspSchemas';
import { encodeMessage, MessageReader } from './framing';
import { lspRoot, NPM_SERVERS, type ServerLaunch } from './servers';

export interface ChildLike {
  stdin: { write(b: Uint8Array): void };
  onStdout(cb: (b: Uint8Array) => void): void;
  onExit(cb: (code: number | null) => void): void;
  kill(): void;
  /** The last few KB of stderr, for a crash message. */
  stderrTail?(): string;
}

export interface PoolDeps {
  /** How to launch `id`; calls `onState('installing')` before a download. */
  ensure(
    id: LspServerId,
    onState?: (s: 'installing') => void,
  ): Promise<ServerLaunch | { unavailable: string }>;
  spawn(l: ServerLaunch, cwd: string): ChildLike;
  emit(event: 'lsp' | 'status', data: unknown): void;
  now(): number;
  /** Stop a server after this long with no `send` (default 10 minutes). */
  idleMs?: number;
  /** At most this many servers run; the least recently used stops (default 6). */
  maxServers?: number;
}

const CRASH_WINDOW_MS = 5 * 60 * 1000;
const CRASH_LIMIT = 3;
export const CRASH_LOOP_DETAIL = 'Stopped after 3 crashes.';

/** Server-to-client requests the pool answers itself, with their result. */
const ANSWERED = new Map<string, (params: unknown) => unknown>([
  [
    'workspace/configuration',
    (params) => {
      const items =
        params && typeof params === 'object' && 'items' in params
          ? params.items
          : [];
      return Array.isArray(items) ? items.map(() => null) : [];
    },
  ],
  ['window/workDoneProgress/create', () => null],
  ['client/registerCapability', () => null],
  ['client/unregisterCapability', () => null],
]);

interface Entry {
  key: string;
  serverId: LspServerId;
  root: string;
  state: LspState;
  detail?: string;
  /** Bumped on every start and stop; callbacks of an older child are ignored. */
  gen: number;
  child?: ChildLike;
  launch?: ServerLaunch;
  /** Messages sent before the child exists (installing). */
  pending: string[];
  /** Resolves once the current start has spawned, failed, or begun installing. */
  starting?: Promise<void>;
  lastUsed: number;
  crashes: number[];
  crashLoop: boolean;
  initId?: string | number;
  exitSent: boolean;
}

type Json = Record<string, unknown>;

function parseJson(s: string): Json | null {
  try {
    const v: unknown = JSON.parse(s);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null;
  } catch {
    return null;
  }
}

const isId = (v: unknown): v is string | number =>
  typeof v === 'string' || typeof v === 'number';

export class LspPool {
  private readonly entries = new Map<string, Entry>();
  private readonly idleMs: number;
  private readonly maxServers: number;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(private readonly deps: PoolDeps) {
    this.idleMs = deps.idleMs ?? 600_000;
    this.maxServers = deps.maxServers ?? 6;
    this.timer = setInterval(
      () => {
        this.sweep();
      },
      Math.min(this.idleMs, 30_000),
    );
    (this.timer as { unref?: () => void }).unref?.();
  }

  async open(req: LspOpenRequest): Promise<LspOpenReply> {
    const key = lspKey(req);
    let e = this.entries.get(key);
    if (!e) {
      e = {
        key,
        serverId: req.serverId,
        root: req.root,
        state: 'stopped',
        gen: 0,
        pending: [],
        lastUsed: this.deps.now(),
        crashes: [],
        crashLoop: false,
        exitSent: false,
      };
      this.entries.set(key, e);
    }
    e.lastUsed = this.deps.now();
    if (req.fresh) {
      e.crashes = [];
      e.crashLoop = false;
      // A child that may have been initialized by an earlier page restarts;
      // an install in progress has nothing to restart yet, but what the
      // earlier page queued for it must not reach the new server.
      const pending =
        !e.child && (e.state === 'installing' || e.state === 'starting');
      if (pending) {
        e.pending = [];
        e.initId = undefined;
        e.exitSent = false;
        await e.starting;
      } else {
        await this.start(e);
      }
    } else if (e.crashLoop) {
      // Sticks until Retry (fresh).
    } else if (e.state === 'installing' || e.state === 'starting') {
      await e.starting;
    } else if (e.state !== 'ready') {
      await this.start(e);
    }
    return reply(e);
  }

  send(key: string, message: string): { ok: boolean; error?: string } {
    const e = this.entries.get(key);
    if (!e) return { ok: false, error: `No language server for ${key}.` };
    if (!e.child && e.state !== 'installing' && e.state !== 'starting') {
      return { ok: false, error: `The language server is ${e.state}.` };
    }
    e.lastUsed = this.deps.now();
    // Cheap test first: only initialize and exit need a parse.
    if (message.includes('"initialize"') || message.includes('"exit"')) {
      const m = parseJson(message);
      if (m?.method === 'initialize' && isId(m.id)) e.initId = m.id;
      if (m?.method === 'exit') e.exitSent = true;
    }
    if (e.child) e.child.stdin.write(encodeMessage(message));
    else e.pending.push(message);
    return { ok: true };
  }

  close(key: string): void {
    const e = this.entries.get(key);
    if (!e) return;
    this.stop(e, 'stopped');
    this.entries.delete(key);
  }

  status(): LspStatusEvent[] {
    return [...this.entries.values()].map(statusOf);
  }

  /** Launches of the servers whose process is running. */
  running(): { serverId: LspServerId; launch: ServerLaunch }[] {
    const out: { serverId: LspServerId; launch: ServerLaunch }[] = [];
    for (const e of this.entries.values()) {
      if (e.child && e.launch)
        out.push({ serverId: e.serverId, launch: e.launch });
    }
    return out;
  }

  /** Stops servers idle past idleMs. Runs on a timer; public for tests. */
  sweep(): void {
    const now = this.deps.now();
    for (const e of this.entries.values()) {
      if (e.child && now - e.lastUsed >= this.idleMs) this.stop(e, 'stopped');
    }
  }

  dispose(): void {
    clearInterval(this.timer);
    for (const e of this.entries.values()) {
      e.gen++;
      e.child?.kill();
      e.child = undefined;
    }
    this.entries.clear();
  }

  private set(e: Entry, state: LspState, detail?: string): void {
    e.state = state;
    e.detail = detail;
    this.deps.emit('status', statusOf(e));
  }

  /** Kills the child (if any) and ignores everything the old start does. */
  private stop(e: Entry, state: 'stopped'): void {
    e.gen++;
    e.child?.kill();
    e.child = undefined;
    e.launch = undefined;
    e.pending = [];
    e.starting = undefined;
    this.set(e, state);
  }

  private makeRoom(self: Entry): void {
    const active = () =>
      [...this.entries.values()].filter(
        (x) =>
          x !== self &&
          (x.child !== undefined ||
            x.state === 'installing' ||
            x.state === 'starting'),
      );
    let list = active();
    while (list.length >= this.maxServers) {
      const lru = list.reduce((a, b) => (b.lastUsed < a.lastUsed ? b : a));
      this.stop(lru, 'stopped');
      list = active();
    }
  }

  private start(e: Entry): Promise<void> {
    if (e.child) {
      e.gen++;
      e.child.kill();
      e.child = undefined;
      e.launch = undefined;
    }
    this.makeRoom(e);
    const gen = ++e.gen;
    e.pending = [];
    e.initId = undefined;
    e.exitSent = false;
    this.set(e, 'starting');
    let flag!: () => void;
    const installing = new Promise<void>((r) => (flag = r));
    const run = (async () => {
      let launch: ServerLaunch | { unavailable: string };
      try {
        launch = await this.deps.ensure(e.serverId, () => {
          if (gen !== e.gen) return;
          if (e.state !== 'installing') this.set(e, 'installing');
          flag();
        });
      } catch (err) {
        if (gen === e.gen) {
          this.set(
            e,
            'error',
            err instanceof Error ? err.message : String(err),
          );
        }
        return;
      }
      if (gen !== e.gen) return;
      if ('unavailable' in launch) {
        this.set(e, 'unavailable', launch.unavailable);
        return;
      }
      this.spawnInto(e, launch, gen);
    })();
    e.starting = Promise.race([run, installing]);
    return e.starting;
  }

  private spawnInto(e: Entry, launch: ServerLaunch, gen: number): void {
    let child: ChildLike;
    try {
      child = this.deps.spawn(launch, e.root);
    } catch (err) {
      this.crashed(e, err instanceof Error ? err.message : String(err));
      return;
    }
    e.child = child;
    e.launch = launch;
    if (e.state !== 'starting') this.set(e, 'starting');
    const reader = new MessageReader();
    child.onStdout((chunk) => {
      if (gen !== e.gen) return;
      for (const body of reader.push(chunk)) this.fromServer(e, child, body);
    });
    child.onExit((code) => {
      if (gen !== e.gen) return;
      e.child = undefined;
      e.launch = undefined;
      e.starting = undefined;
      if (e.exitSent) {
        this.set(e, 'stopped');
        return;
      }
      const tail = child.stderrTail?.().trim();
      this.crashed(
        e,
        `The server exited (code ${code ?? 'none'})${tail ? `: ${tail.slice(-400)}` : '.'}`,
      );
    });
    for (const m of e.pending.splice(0)) child.stdin.write(encodeMessage(m));
  }

  private crashed(e: Entry, detail: string): void {
    e.gen++;
    e.child = undefined;
    e.launch = undefined;
    e.starting = undefined;
    const now = this.deps.now();
    e.crashes = [...e.crashes.filter((t) => now - t < CRASH_WINDOW_MS), now];
    if (e.crashes.length >= CRASH_LIMIT) {
      e.crashLoop = true;
      console.error(`[lsp] ${e.key}: ${detail}`);
      this.set(e, 'error', CRASH_LOOP_DETAIL);
    } else {
      this.set(e, 'error', detail);
    }
  }

  private fromServer(e: Entry, child: ChildLike, body: string): void {
    const m = parseJson(body);
    if (m && typeof m.method === 'string' && isId(m.id)) {
      const answer = ANSWERED.get(m.method);
      if (answer) {
        child.stdin.write(
          encodeMessage(
            JSON.stringify({
              jsonrpc: '2.0',
              id: m.id,
              result: answer(m.params),
            }),
          ),
        );
        return;
      }
    }
    this.deps.emit('lsp', { key: e.key, message: body });
    if (
      m &&
      m.method === undefined &&
      e.state === 'starting' &&
      e.initId !== undefined &&
      m.id === e.initId
    ) {
      this.set(e, 'ready');
    }
  }
}

function statusOf(e: Entry): LspStatusEvent {
  return {
    key: e.key,
    serverId: e.serverId,
    state: e.state,
    ...(e.detail !== undefined ? { detail: e.detail } : {}),
  };
}

function reply(e: Entry): LspOpenReply {
  return {
    key: e.key,
    state: e.state,
    ...(e.detail !== undefined ? { detail: e.detail } : {}),
  };
}

/**
 * Version folders that running servers of `id`'s install folder were launched
 * from (`<home>/.ugly-code/lsp/<folder>/<version>/...`), for maybeUpdate's
 * `inUse`. css/html/json share one folder.
 */
export function versionsInUse(
  home: string,
  id: LspServerId,
  running: { serverId: LspServerId; launch: ServerLaunch }[],
): string[] {
  const folder = NPM_SERVERS[id]?.folder ?? id;
  const root = lspRoot(home);
  const out = new Set<string>();
  for (const { launch } of running) {
    for (const p of [launch.command, ...launch.args]) {
      const rel = path.relative(root, p);
      if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
      const [f, v] = rel.split(path.sep);
      if (f === folder && v) out.add(v);
    }
  }
  return [...out];
}

const STDERR_TAIL = 4096;
const STDERR_LOG_CAP = 64 * 1024;

/**
 * Spawns a server for real: env merged over process.env, no shell, stderr
 * always drained (logged up to 64 KB, the last 4 KB kept for a crash
 * message). kill sends SIGTERM, then SIGKILL after 3 s.
 */
export function spawnChild(l: ServerLaunch, cwd: string): ChildLike {
  const cp = spawn(l.command, l.args, {
    cwd,
    env: { ...process.env, ...l.env },
    shell: false,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let tail = '';
  let logged = 0;
  const label = path.basename(l.args[0] ?? l.command);
  cp.stderr.setEncoding('utf8');
  cp.stderr.on('data', (s: string) => {
    tail = (tail + s).slice(-STDERR_TAIL);
    if (logged < STDERR_LOG_CAP) {
      logged += s.length;
      console.error(`[lsp ${label}] ${s.trimEnd()}`);
    }
  });
  // A write after the server died must not throw in the task.
  cp.stdin.on('error', () => undefined);
  let exited = false;
  const exitCbs: ((code: number | null) => void)[] = [];
  const done = (code: number | null) => {
    if (exited) return;
    exited = true;
    for (const cb of exitCbs) cb(code);
  };
  cp.on('error', (err) => {
    tail = (tail + `\n${err.message}`).slice(-STDERR_TAIL);
    // A spawn failure (ENOENT) never emits close on some platforms.
    if (cp.pid === undefined) done(null);
  });
  cp.on('close', (code) => {
    done(code);
  });
  return {
    stdin: {
      write: (b) => {
        if (!exited && cp.stdin.writable) cp.stdin.write(b);
      },
    },
    onStdout: (cb) => {
      cp.stdout.on('data', (b: Buffer) => {
        cb(b);
      });
    },
    onExit: (cb) => {
      exitCbs.push(cb);
    },
    kill: () => {
      // Never kill a child that failed to spawn: its pid is undefined and
      // Node would signal pid 0, our whole process group.
      if (exited || cp.pid === undefined) return;
      cp.kill('SIGTERM');
      const t = setTimeout(() => {
        if (!exited && cp.pid !== undefined) cp.kill('SIGKILL');
      }, 3000);
      t.unref();
    },
    stderrTail: () => tail,
  };
}
