// JSON-RPC client for one `codex app-server` child (one JSON object per line
// over stdio; Codex omits the "jsonrpc" field and so do we). Spawn is injected
// so tests drive a scripted fake; the default is node's child_process spawn,
// run from the proxy's Studio task bundle. Only an absolute path is launched.
import { spawn as nodeSpawn } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { z } from 'zod';
import { isAbsoluteCliPath } from '../../../shared/harness/cliPath';
import {
  InitializeResultSchema,
  RequestIdSchema,
  type InitializeResult,
  type RequestId,
} from './protocol';

/** The child-process surface we use; node's ChildProcess satisfies it. */
export interface AppServerChild {
  readonly stdin: Writable | null;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  kill(signal?: NodeJS.Signals): boolean;
  once(
    event: 'exit',
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
}

export type SpawnAppServer = (
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    stdio: ['pipe', 'pipe', 'pipe'];
  },
) => AppServerChild;

export interface StartAppServerOptions {
  /** Absolute path of the codex binary. */
  bin: string;
  /** Defaults to `['app-server']`. */
  args?: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  spawn?: SpawnAppServer;
  /** Default timeout of request(); 60 s. */
  defaultTimeoutMs?: number;
  /** Longest stdout line kept, in UTF-16 units; longer ones are dropped. */
  maxLineLength?: number;
}

export interface RequestOptions {
  /** 0 disables the timeout. */
  timeoutMs?: number;
}

/** A server request handler; its return value (or promise) is the result. */
export type ServerRequestHandler = (params: unknown, id: RequestId) => unknown;

export interface AppServer {
  request(
    method: string,
    params?: unknown,
    opts?: RequestOptions,
  ): Promise<unknown>;
  /** request() with the result parsed by `schema` (a mismatch rejects). */
  call<S extends z.ZodType>(
    method: string,
    params: unknown,
    schema: S,
    opts?: RequestOptions,
  ): Promise<z.output<S>>;
  notify(method: string, params?: unknown): void;
  onNotification(cb: (method: string, params: unknown) => void): () => void;
  /** One handler per method; a second registration replaces the first. */
  onServerRequest(method: string, handler: ServerRequestHandler): () => void;
  /** Sends `initialize`, then the `initialized` notification. */
  initialize(opts?: { version?: string }): Promise<InitializeResult>;
  onExit(cb: (code: number | null, stderrTail: string) => void): () => void;
  /** Ends stdin; SIGTERM after 3 s, SIGKILL 3 s later. Resolves on exit. */
  close(): Promise<void>;
  readonly exited: boolean;
  stderrTail(): string;
}

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = 'RpcError';
  }
}

export const METHOD_NOT_FOUND = -32601;
export const INTERNAL_ERROR = -32603;
export const STDERR_TAIL_BYTES = 4096;
export const CLOSE_GRACE_MS = 3000;
const DEFAULT_TIMEOUT_MS = 60_000;
/**
 * A full thread/read of a long thread is one line of hundreds of MB (648 MB for
 * 830 turns), past what one V8 string can hold (~512 M units). Such a line is
 * dropped and its request fails instead of the process running out of memory.
 */
export const MAX_LINE_LENGTH = 256 * 1024 * 1024;

const ErrorObjectSchema = z.object({
  code: z.number().default(INTERNAL_ERROR),
  message: z.string().default('error'),
  data: z.unknown().optional(),
});

/** Any inbound line: a response, a notification or a server request. */
const MessageSchema = z.object({
  id: RequestIdSchema.nullish(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: ErrorObjectSchema.optional(),
});

interface Pending {
  method: string;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
}

function tail(s: string): string {
  return s.length > STDERR_TAIL_BYTES ? s.slice(-STDERR_TAIL_BYTES) : s;
}

export function startAppServer(opts: StartAppServerOptions): AppServer {
  if (!isAbsoluteCliPath(opts.bin))
    throw new Error(
      `codex must be launched by its full path, got "${opts.bin}"`,
    );
  const spawnFn: SpawnAppServer = opts.spawn ?? nodeSpawn;
  const defaultTimeout = opts.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;

  const child = spawnFn(opts.bin, opts.args ?? ['app-server'], {
    cwd: opts.cwd,
    env: opts.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const maxLine = opts.maxLineLength ?? MAX_LINE_LENGTH;
  let nextId = 1;
  /** The current line's pieces so far; joined once, at its newline. */
  let lineParts: string[] = [];
  let lineLength = 0;
  /** The current line went over maxLine; skip to its newline. */
  let lineDropped = false;
  let stderr = '';
  let exited = false;
  const pending = new Map<number, Pending>();
  const notificationListeners = new Set<
    (method: string, params: unknown) => void
  >();
  const handlers = new Map<string, ServerRequestHandler>();
  const exitListeners = new Set<
    (code: number | null, stderrTail: string) => void
  >();
  let resolveExited: () => void = () => undefined;
  const exitedPromise = new Promise<void>((r) => {
    resolveExited = r;
  });

  function write(msg: Record<string, unknown>): boolean {
    const stdin = child.stdin;
    if (exited || !stdin?.writable) return false;
    stdin.write(`${JSON.stringify(msg)}\n`);
    return true;
  }

  function settle(id: number): Pending | undefined {
    const p = pending.get(id);
    if (!p) return undefined;
    pending.delete(id);
    if (p.timer) clearTimeout(p.timer);
    return p;
  }

  function finish(code: number | null, extra?: string): void {
    if (exited) return;
    exited = true;
    if (extra) stderr = tail(`${stderr}${extra}\n`);
    const lastLine = stderr.trim().split('\n').pop() ?? '';
    const why = `codex app-server exited (code ${code ?? 'none'})${lastLine ? `: ${lastLine}` : ''}`;
    for (const id of [...pending.keys()]) settle(id)?.reject(new Error(why));
    for (const cb of [...exitListeners]) {
      try {
        cb(code, stderr);
      } catch {
        /* a listener's bug must not stop the others */
      }
    }
    resolveExited();
  }

  function answerServerRequest(id: RequestId, method: string, params: unknown) {
    const handler = handlers.get(method);
    if (!handler) {
      write({
        id,
        error: {
          code: METHOD_NOT_FOUND,
          message: `unhandled method: ${method}`,
        },
      });
      return;
    }
    Promise.resolve()
      .then(() => handler(params, id))
      .then(
        (result) => write({ id, result: result ?? null }),
        (e: unknown) =>
          write({
            id,
            error:
              e instanceof RpcError
                ? { code: e.code, message: e.message }
                : {
                    code: INTERNAL_ERROR,
                    message: e instanceof Error ? e.message : String(e),
                  },
          }),
      );
  }

  function onLine(line: string): void {
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      return; // not a protocol line (Codex logs to stderr, but be tolerant)
    }
    const parsed = MessageSchema.safeParse(json);
    if (!parsed.success) return;
    const msg = parsed.data;
    if (msg.method !== undefined) {
      if (msg.id !== undefined && msg.id !== null)
        answerServerRequest(msg.id, msg.method, msg.params);
      else
        for (const cb of [...notificationListeners]) {
          try {
            cb(msg.method, msg.params);
          } catch {
            /* a listener's bug must not kill the stream */
          }
        }
      return;
    }
    if (typeof msg.id !== 'number') return;
    const p = settle(msg.id);
    if (!p) return;
    if (msg.error)
      p.reject(new RpcError(msg.error.code, msg.error.message, msg.error.data));
    else p.resolve(msg.result);
  }

  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  /** A line over maxLine: fail its request when its id is known, and say so. */
  function dropLongLine(): void {
    const head = (lineParts[0] ?? '').slice(0, 64);
    const id = /^\s*\{\s*"id"\s*:\s*(\d+)/.exec(head)?.[1];
    const p = id !== undefined ? settle(Number(id)) : undefined;
    const why = `codex app-server sent a line over ${maxLine} characters${p ? ` (reply to ${p.method})` : ''}; dropped`;
    console.error(why);
    p?.reject(new Error(`codex ${p.method} reply too large`));
    lineParts = [];
    lineLength = 0;
    lineDropped = true;
  }

  // Linear framing: only the new chunk is searched for newlines, and a long
  // line's pieces are joined once (rescanning a growing buffer per chunk made a
  // 648 MB line quadratic).
  child.stdout?.on('data', (data: string | Buffer) => {
    const chunk = typeof data === 'string' ? data : data.toString('utf8');
    let start = 0;
    for (;;) {
      const nl = chunk.indexOf('\n', start);
      const end = nl < 0 ? chunk.length : nl;
      if (!lineDropped && end > start) {
        if (lineLength + (end - start) > maxLine) dropLongLine();
        else {
          lineParts.push(chunk.slice(start, end));
          lineLength += end - start;
        }
      }
      if (nl < 0) break;
      start = nl + 1;
      const line = lineDropped ? '' : lineParts.join('').trim();
      lineParts = [];
      lineLength = 0;
      lineDropped = false;
      if (line) onLine(line);
    }
  });
  child.stderr?.on('data', (chunk: string | Buffer) => {
    stderr = tail(
      stderr + (typeof chunk === 'string' ? chunk : chunk.toString('utf8')),
    );
  });
  child.stdin?.on('error', () => {
    /* EPIPE after the child died; exit handling reports it */
  });
  child.once('exit', (code) => {
    finish(code);
  });
  child.on('error', (err) => {
    // A failed spawn (ENOENT, EACCES) never emits exit.
    finish(null, err.message);
  });

  function request(
    method: string,
    params?: unknown,
    ropts?: RequestOptions,
  ): Promise<unknown> {
    if (exited)
      return Promise.reject(new Error('codex app-server is not running'));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timeoutMs = ropts?.timeoutMs ?? defaultTimeout;
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              settle(id)?.reject(
                new Error(`codex ${method} timed out after ${timeoutMs} ms`),
              );
            }, timeoutMs)
          : undefined;
      pending.set(id, { method, resolve, reject, timer });
      const sent = write(
        params === undefined ? { id, method } : { id, method, params },
      );
      if (!sent)
        settle(id)?.reject(new Error('codex app-server is not running'));
    });
  }

  async function call<S extends z.ZodType>(
    method: string,
    params: unknown,
    schema: S,
    ropts?: RequestOptions,
  ): Promise<z.output<S>> {
    const raw = await request(method, params, ropts);
    const r = schema.safeParse(raw);
    if (!r.success) {
      console.error(`codex ${method}: unexpected result`, r.error.issues);
      throw new Error(`codex ${method} returned an unexpected result`);
    }
    return r.data;
  }

  const server: AppServer = {
    request,
    call,
    notify(method, params) {
      write(params === undefined ? { method } : { method, params });
    },
    onNotification(cb) {
      notificationListeners.add(cb);
      return () => {
        notificationListeners.delete(cb);
      };
    },
    onServerRequest(method, handler) {
      handlers.set(method, handler);
      return () => {
        if (handlers.get(method) === handler) handlers.delete(method);
      };
    },
    async initialize(iopts) {
      const result = await call(
        'initialize',
        {
          clientInfo: {
            name: 'ugly-code',
            title: 'ugly-code',
            version: iopts?.version ?? '0',
          },
          capabilities: { experimentalApi: true, requestAttestation: false },
        },
        InitializeResultSchema,
      );
      server.notify('initialized');
      return result;
    },
    onExit(cb) {
      exitListeners.add(cb);
      return () => {
        exitListeners.delete(cb);
      };
    },
    close() {
      if (exited) return exitedPromise;
      child.stdin?.end();
      const term = setTimeout(() => {
        if (!exited) child.kill('SIGTERM');
      }, CLOSE_GRACE_MS);
      const kill = setTimeout(() => {
        if (!exited) child.kill('SIGKILL');
      }, CLOSE_GRACE_MS * 2);
      return exitedPromise.then(() => {
        clearTimeout(term);
        clearTimeout(kill);
      });
    },
    get exited() {
      return exited;
    },
    stderrTail: () => stderr,
  };
  return server;
}
