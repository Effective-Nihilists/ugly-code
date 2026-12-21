import { ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LspPool,
  spawnChild,
  versionsInUse,
  type ChildLike,
  type PoolDeps,
} from '../../../../client/harness/lsp/pool';
import type { ServerLaunch } from '../../../../client/harness/lsp/servers';
import type {
  LspServerId,
  LspStatusEvent,
} from '../../../../shared/harness/lspSchemas';

// A tiny LSP server: answers initialize, then asks for workspace/configuration
// and publishes diagnostics; reports the configuration answer it got back.
const FAKE_SERVER = String.raw`
if (process.env.FAKE_CRASH === '1') { process.stderr.write('boom\n'); process.exit(3); }
let buf = Buffer.alloc(0);
const send = (o) => {
  const b = Buffer.from(JSON.stringify(o), 'utf8');
  process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + b.length + '\r\n\r\n'), b]));
};
process.stdin.on('data', (c) => {
  buf = Buffer.concat([buf, c]);
  for (;;) {
    const i = buf.indexOf('\r\n\r\n');
    if (i < 0) break;
    const n = Number(/Content-Length: (\d+)/i.exec(buf.subarray(0, i).toString())[1]);
    if (buf.length < i + 4 + n) break;
    const m = JSON.parse(buf.subarray(i + 4, i + 4 + n).toString('utf8'));
    buf = buf.subarray(i + 4 + n);
    handle(m);
  }
});
function handle(m) {
  if (m.method === 'initialize') {
    send({ jsonrpc: '2.0', id: m.id, result: { capabilities: { hoverProvider: true } } });
    send({ jsonrpc: '2.0', id: 'cfg', method: 'workspace/configuration', params: { items: [{ section: 'a' }, { section: 'b' }] } });
    send({ jsonrpc: '2.0', id: 'wdp', method: 'window/workDoneProgress/create', params: { token: 't' } });
    send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: 'file:///a.ts', diagnostics: [], note: 'héllo ✓' } });
  } else if (!m.method && (m.id === 'cfg' || m.id === 'wdp')) {
    send({ jsonrpc: '2.0', method: 'test/answered', params: { id: m.id, result: m.result } });
  } else if (m.method === 'test/echo') {
    send({ jsonrpc: '2.0', id: m.id, result: { echo: m.params, pid: process.pid, extra: process.env.FAKE_EXTRA } });
  } else if (m.method === 'test/crash') {
    process.exit(1);
  }
}
`;

let dir: string;
let script: string;
let t: number;
let emitted: { event: string; data: unknown }[];
let spawns: { launch: ServerLaunch; cwd: string; child: ChildLike }[];
const pools: LspPool[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lsp-pool-'));
  script = join(dir, 'fake-server.cjs');
  await writeFile(script, FAKE_SERVER);
  t = 1_000_000;
  emitted = [];
  spawns = [];
});
afterEach(async () => {
  for (const p of pools.splice(0)) p.dispose();
  await rm(dir, { recursive: true, force: true });
});

function launch(env: Record<string, string> = {}): ServerLaunch {
  return { command: process.execPath, args: [script], env };
}

function makePool(over: Partial<PoolDeps> = {}): LspPool {
  const pool = new LspPool({
    ensure: () => Promise.resolve(launch({ FAKE_EXTRA: 'x1' })),
    spawn: (l, cwd) => {
      const child = spawnChild(l, cwd);
      spawns.push({ launch: l, cwd, child });
      return child;
    },
    emit: (event, data) => emitted.push({ event, data }),
    now: () => t,
    ...over,
  });
  pools.push(pool);
  return pool;
}

async function waitFor<T>(
  get: () => T | undefined,
  what: string,
  ms = 8000,
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const lspMessages = (key?: string) =>
  emitted
    .filter((e) => e.event === 'lsp')
    .map((e) => e.data as { key: string; message: string })
    .filter((d) => key === undefined || d.key === key)
    .map((d) => ({
      key: d.key,
      msg: JSON.parse(d.message) as Record<string, unknown>,
    }));
const statuses = (key: string) =>
  emitted
    .filter((e) => e.event === 'status')
    .map((e) => e.data as LspStatusEvent)
    .filter((s) => s.key === key);
const lastStatus = (key: string) => statuses(key).at(-1);
const waitState = (key: string, state: string) =>
  waitFor(
    () => (lastStatus(key)?.state === state ? lastStatus(key) : undefined),
    `${key} ${state}`,
  );

const init = (id = 1) =>
  JSON.stringify({ jsonrpc: '2.0', id, method: 'initialize', params: {} });
const KEY = `typescript:${'/proj'}`;

describe('LspPool', () => {
  it('opens a server, round-trips messages and reaches ready on initialize', async () => {
    const pool = makePool();
    const reply = await pool.open({ serverId: 'typescript', root: dir });
    const key = `typescript:${dir}`;
    expect(reply).toEqual({ key, state: 'starting' });
    expect(spawns[0]?.cwd).toBe(dir);
    expect(pool.send(key, init())).toEqual({ ok: true });
    await waitState(key, 'ready');
    expect(pool.status()).toEqual([
      { key, serverId: 'typescript', state: 'ready' },
    ]);
    pool.send(
      key,
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'test/echo',
        params: { é: '✓' },
      }),
    );
    const echo = await waitFor(
      () => lspMessages(key).find((m) => m.msg.id === 2),
      'echo',
    );
    // ServerLaunch.env is merged over process.env.
    expect(echo.msg.result).toMatchObject({ echo: { é: '✓' }, extra: 'x1' });
    const initReply = lspMessages(key).find((m) => m.msg.id === 1);
    expect(initReply?.msg.result).toEqual({
      capabilities: { hoverProvider: true },
    });
  });

  it('answers configuration and progress requests itself and forwards diagnostics with the key', async () => {
    const pool = makePool();
    const { key } = await pool.open({ serverId: 'typescript', root: dir });
    pool.send(key, init());
    const answered = await waitFor(() => {
      const a = lspMessages(key).filter(
        (m) => m.msg.method === 'test/answered',
      );
      return a.length === 2 ? a : undefined;
    }, 'answers');
    expect(answered.map((a) => a.msg.params)).toEqual([
      { id: 'cfg', result: [null, null] },
      { id: 'wdp', result: null },
    ]);
    const methods = lspMessages(key).map((m) => m.msg.method);
    expect(methods).not.toContain('workspace/configuration');
    expect(methods).not.toContain('window/workDoneProgress/create');
    const diag = lspMessages(key).find(
      (m) => m.msg.method === 'textDocument/publishDiagnostics',
    );
    expect(diag?.key).toBe(key);
    expect((diag?.msg.params as { note: string }).note).toBe('héllo ✓');
  });

  it('reuses the server on a second open', async () => {
    const pool = makePool();
    const a = await pool.open({ serverId: 'typescript', root: dir });
    pool.send(a.key, init());
    await waitState(a.key, 'ready');
    const b = await pool.open({ serverId: 'typescript', root: dir });
    expect(b).toEqual({ key: a.key, state: 'ready' });
    expect(spawns).toHaveLength(1);
  });

  it('two pages on one root get their own servers and sessions', async () => {
    const pool = makePool();
    const open = (client: string) =>
      pool.open({ serverId: 'typescript', root: dir, client });
    const a = await open('page-a');
    const b = await open('page-b');
    expect(a.key).toBe(`typescript:${dir}#page-a`);
    expect(b.key).toBe(`typescript:${dir}#page-b`);
    expect(spawns).toHaveLength(2);
    // Both initialize with the same request id; each gets its own answer.
    pool.send(a.key, init(1));
    pool.send(b.key, init(1));
    await waitState(a.key, 'ready');
    await waitState(b.key, 'ready');
    const pidOf = async (key: string): Promise<unknown> => {
      pool.send(
        key,
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'test/echo' }),
      );
      const m = await waitFor(
        () => lspMessages(key).find((x) => x.msg.id === 2),
        `echo from ${key}`,
      );
      return (m.msg.result as { pid: number }).pid;
    };
    expect(await pidOf(a.key)).not.toBe(await pidOf(b.key));
    // Closing one page leaves the other's server alone.
    pool.close(a.key);
    await waitState(a.key, 'stopped');
    expect(lastStatus(b.key)?.state).toBe('ready');
    expect(pool.send(b.key, init(3))).toEqual({ ok: true });
  });

  it('fresh restarts an initialized server', async () => {
    const pool = makePool();
    const { key } = await pool.open({ serverId: 'typescript', root: dir });
    pool.send(key, init(1));
    await waitState(key, 'ready');
    const r = await pool.open({
      serverId: 'typescript',
      root: dir,
      fresh: true,
    });
    expect(r.state).toBe('starting');
    expect(spawns).toHaveLength(2);
    pool.send(key, init(7));
    await waitFor(
      () => lspMessages(key).find((m) => m.msg.id === 7 && m.msg.result),
      'second initialize reply',
    );
    await waitState(key, 'ready');
    // The killed first server never counts as a crash.
    expect(statuses(key).map((s) => s.state)).not.toContain('error');
  });

  it('queues messages sent while installing and returns installing at once', async () => {
    let finish!: (l: ServerLaunch) => void;
    const pool = makePool({
      ensure: (_id, onState) => {
        onState?.('installing');
        return new Promise((r) => (finish = r));
      },
    });
    const r = await pool.open({ serverId: 'typescript', root: dir });
    expect(r.state).toBe('installing');
    expect(lastStatus(r.key)?.state).toBe('installing');
    expect(await pool.open({ serverId: 'typescript', root: dir })).toEqual(r);
    expect(pool.send(r.key, init())).toEqual({ ok: true });
    finish(launch());
    await waitState(r.key, 'ready');
    expect(spawns).toHaveLength(1);
  });

  it("fresh during install drops the earlier page's queued messages", async () => {
    let finish!: (l: ServerLaunch) => void;
    const pool = makePool({
      ensure: (_id, onState) => {
        onState?.('installing');
        return new Promise((r) => (finish = r));
      },
    });
    const { key } = await pool.open({ serverId: 'typescript', root: dir });
    // The first page queues its initialize, then reloads.
    pool.send(key, init(1));
    const reopened = pool.open({
      serverId: 'typescript',
      root: dir,
      fresh: true,
    });
    pool.send(key, init(2));
    finish(launch());
    expect((await reopened).state).toBe('installing');
    await waitState(key, 'ready');
    await waitFor(
      () => lspMessages(key).find((m) => m.msg.id === 2 && m.msg.result),
      'second page initialize reply',
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(lspMessages(key).filter((m) => m.msg.id === 1)).toEqual([]);
    expect(spawns).toHaveLength(1);
  });

  it('queues a send during starting before the spawn', async () => {
    let finish!: (l: ServerLaunch) => void;
    const pool = makePool({
      ensure: () => new Promise((r) => (finish = r)),
    });
    const opening = pool.open({ serverId: 'typescript', root: dir });
    const key = `typescript:${dir}`;
    expect(lastStatus(key)?.state).toBe('starting');
    expect(spawns).toHaveLength(0);
    expect(pool.send(key, init(5))).toEqual({ ok: true });
    finish(launch());
    expect((await opening).state).toBe('starting');
    await waitState(key, 'ready');
    expect(lspMessages(key).some((m) => m.msg.id === 5 && m.msg.result)).toBe(
      true,
    );
  });

  it('stops a server idle past idleMs', async () => {
    const pool = makePool({ idleMs: 1000 });
    const { key } = await pool.open({ serverId: 'typescript', root: dir });
    pool.send(key, init());
    await waitState(key, 'ready');
    t += 999;
    pool.sweep();
    expect(lastStatus(key)?.state).toBe('ready');
    t += 1;
    pool.sweep();
    expect(lastStatus(key)?.state).toBe('stopped');
    expect(pool.send(key, init(2)).ok).toBe(false);
    // The next open starts it again.
    expect((await pool.open({ serverId: 'typescript', root: dir })).state).toBe(
      'starting',
    );
    expect(spawns).toHaveLength(2);
  });

  it('stops the least recently used server past maxServers', async () => {
    const pool = makePool({ maxServers: 2 });
    for (const d of ['a', 'b', 'c']) await mkdir(join(dir, d));
    const a = await pool.open({ serverId: 'typescript', root: join(dir, 'a') });
    t += 1;
    const b = await pool.open({ serverId: 'typescript', root: join(dir, 'b') });
    t += 1;
    pool.send(a.key, init());
    t += 1;
    const c = await pool.open({ serverId: 'typescript', root: join(dir, 'c') });
    expect(lastStatus(b.key)?.state).toBe('stopped');
    expect(lastStatus(a.key)?.state).not.toBe('stopped');
    expect(c.state).toBe('starting');
    expect(spawns).toHaveLength(3);
  });

  it('crash loop stops after 3 restarts in 5 minutes', async () => {
    const pool = makePool({
      ensure: () => Promise.resolve(launch({ FAKE_CRASH: '1' })),
    });
    const open = (fresh?: boolean) =>
      pool.open({
        serverId: 'pyright',
        root: dir,
        ...(fresh ? { fresh } : {}),
      });
    const key = `pyright:${dir}`;
    for (let i = 1; i <= 2; i++) {
      await open();
      const s = await waitState(key, 'error');
      expect(s.detail).toContain('boom');
      t += 60_000;
    }
    await open();
    await waitFor(
      () =>
        lastStatus(key)?.detail === 'Stopped after 3 crashes.'
          ? true
          : undefined,
      'crash loop',
    );
    expect(await open()).toEqual({
      key,
      state: 'error',
      detail: 'Stopped after 3 crashes.',
    });
    expect(spawns).toHaveLength(3);
    // Retry.
    expect((await open(true)).state).toBe('starting');
    expect(spawns).toHaveLength(4);
  });

  it('crashes spread over more than 5 minutes keep restarting', async () => {
    const pool = makePool({
      ensure: () => Promise.resolve(launch({ FAKE_CRASH: '1' })),
    });
    const key = `pyright:${dir}`;
    for (let i = 0; i < 4; i++) {
      const r = await pool.open({ serverId: 'pyright', root: dir });
      expect(r.state).not.toBe('error');
      await waitState(key, 'error');
      expect(lastStatus(key)?.detail).not.toBe('Stopped after 3 crashes.');
      t += 3 * 60_000;
    }
  });

  it('passes unavailable through as state with detail', async () => {
    const pool = makePool({
      ensure: () =>
        Promise.resolve({ unavailable: 'No Go language server found.' }),
    });
    expect(await pool.open({ serverId: 'gopls', root: '/proj' })).toEqual({
      key: 'gopls:/proj',
      state: 'unavailable',
      detail: 'No Go language server found.',
    });
    expect(spawns).toHaveLength(0);
  });

  it('maps an install failure to error with the message', async () => {
    let fail = true;
    const pool = makePool({
      ensure: () =>
        fail
          ? Promise.reject(new Error('fetch failed'))
          : Promise.resolve(launch()),
    });
    expect(await pool.open({ serverId: 'typescript', root: '/proj' })).toEqual({
      key: KEY,
      state: 'error',
      detail: 'fetch failed',
    });
    fail = false;
    expect(
      (await pool.open({ serverId: 'typescript', root: '/proj', fresh: true }))
        .state,
    ).toBe('starting');
  });

  it('close stops the server and forgets it; send to an unknown key fails', async () => {
    const pool = makePool();
    const { key } = await pool.open({ serverId: 'typescript', root: dir });
    pool.close(key);
    expect(lastStatus(key)?.state).toBe('stopped');
    expect(pool.status()).toEqual([]);
    expect(pool.send(key, init())).toEqual({
      ok: false,
      error: `No language server for ${key}.`,
    });
  });

  it('an exit after the client sent exit is a stop, not a crash', async () => {
    const pool = makePool();
    const { key } = await pool.open({ serverId: 'typescript', root: dir });
    pool.send(key, init());
    await waitState(key, 'ready');
    pool.send(key, JSON.stringify({ jsonrpc: '2.0', method: 'exit' }));
    pool.send(
      key,
      JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'test/crash' }),
    );
    await waitState(key, 'stopped');
  });

  it('a cwd that does not exist is a crash, and stopping it signals nothing', async () => {
    const kill = vi.spyOn(ChildProcess.prototype, 'kill');
    const pool = makePool({ maxServers: 1 });
    const bad = await pool.open({
      serverId: 'typescript',
      root: join(dir, 'missing'),
    });
    // Stop it before the spawn error arrives: its pid is undefined, and
    // ChildProcess.kill would signal pid 0 (this whole process group).
    await pool.open({ serverId: 'pyright', root: dir });
    expect(lastStatus(bad.key)?.state).toBe('stopped');
    expect(kill).not.toHaveBeenCalled();
    kill.mockRestore();
    const child = spawnChild(launch(), join(dir, 'missing'));
    const code = await new Promise<number | null>((r) => child.onExit(r));
    expect(code).toBeNull();
    expect(child.stderrTail?.()).toContain('ENOENT');
  });

  it('lists the running launches', async () => {
    const pool = makePool();
    await pool.open({ serverId: 'typescript', root: dir });
    expect(pool.running()).toEqual([
      { serverId: 'typescript', launch: launch({ FAKE_EXTRA: 'x1' }) },
    ]);
  });
});

describe('versionsInUse', () => {
  const home = '/h';
  const l = (folder: string, v: string): ServerLaunch => ({
    command: '/abs/electron',
    args: [`/h/.ugly-code/lsp/${folder}/${v}/node_modules/x/bin.js`, '--stdio'],
    env: {},
  });
  const run = (id: LspServerId, launch: ServerLaunch) => ({
    serverId: id,
    launch,
  });

  it('returns the version folders of running servers sharing the install folder', () => {
    const running = [
      run('typescript', l('typescript', '5.3.0')),
      run('css', l('vscode-langservers-extracted', '4.10.0')),
      run('html', l('vscode-langservers-extracted', '4.9.0')),
      run('gopls', { command: '/usr/bin/gopls', args: [], env: {} }),
    ];
    expect(versionsInUse(home, 'json', running).sort()).toEqual([
      '4.10.0',
      '4.9.0',
    ]);
    expect(versionsInUse(home, 'typescript', running)).toEqual(['5.3.0']);
    expect(versionsInUse(home, 'pyright', running)).toEqual([]);
  });
});
