// Codex detection asks Ugly Studio only (spec ruling 15): cli.status names the
// path, cli.ensure installs when it names none, and only an absolute path is
// ever handed out. The bridge is a fake: nothing is installed or probed.
import { afterEach, describe, expect, it, vi } from 'vitest';

interface Fakes {
  /** cli.status answers, in call order (the last repeats); a function throws. */
  statuses: (unknown | (() => never))[];
  /** cli.ensure; absent = an older Studio without the channel. */
  ensure?: () => Promise<unknown>;
}

async function load(f: Fakes) {
  vi.resetModules();
  let i = 0;
  const status = vi.fn(async (p: { cli: string }) => {
    if (p.cli !== 'codex') throw new Error('bad cli');
    const v = f.statuses[Math.min(i, f.statuses.length - 1)];
    i++;
    if (typeof v === 'function') (v as () => never)();
    return v;
  });
  const ensure = vi.fn(async (p: { cli: string }) => {
    if (p.cli !== 'codex') throw new Error('bad cli');
    if (!f.ensure) throw new Error('NativeUnavailable: cli.ensure');
    return f.ensure();
  });
  const spawn = vi.fn();
  vi.doMock('ugly-app/native', () => ({
    native: { cli: { status, ensure }, process: { spawn } },
  }));
  const m = await import('../../../client/studio/agent/codexCliDetect');
  return { m, status, ensure, spawn };
}

const st = (path: string | null) => ({
  home: '/Users/a',
  platform: 'darwin',
  path,
  version: path === null ? null : '0.80.0',
  managed: true,
});

afterEach(() => {
  vi.doUnmock('ugly-app/native');
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('detectCodexCli', () => {
  it("returns Studio's absolute path and probes nothing", async () => {
    const { m, spawn } = await load({
      statuses: [st('/Users/a/.local/bin/codex')],
    });
    expect(await m.detectCodexCli()).toBe('/Users/a/.local/bin/codex');
    expect(spawn).not.toHaveBeenCalled();
  });

  it('refuses a bare name or relative path', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const bare = await load({ statuses: [st('codex')] });
    expect(await bare.m.detectCodexCli()).toBeNull();
    const rel = await load({ statuses: [st('bin/codex')] });
    expect(await rel.m.detectCodexCli()).toBeNull();
  });

  it('an older Studio (throws) or a malformed answer is null', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const old = await load({
      statuses: [
        () => {
          throw new Error('NativeUnavailable');
        },
      ],
    });
    expect(await old.m.detectCodexCli()).toBeNull();
    const bad = await load({ statuses: [{ path: 3 }] });
    expect(await bad.m.detectCodexCli()).toBeNull();
  });
});

describe('findOrInstallCodexCli', () => {
  it('a found copy runs without asking Studio to install', async () => {
    const { m, ensure } = await load({ statuses: [st('/opt/codex')] });
    const onInstalling = vi.fn();
    expect(await m.findOrInstallCodexCli(onInstalling)).toEqual({
      path: '/opt/codex',
    });
    expect(ensure).not.toHaveBeenCalled();
    expect(onInstalling).not.toHaveBeenCalled();
  });

  it('none found: says installing, asks Studio, runs the path it installed', async () => {
    const { m, ensure } = await load({
      statuses: [st(null)],
      ensure: async () => ({
        status: 'installed',
        path: '/Users/a/.local/bin/codex',
        version: '0.80.0',
      }),
    });
    const onInstalling = vi.fn();
    expect(await m.findOrInstallCodexCli(onInstalling)).toEqual({
      path: '/Users/a/.local/bin/codex',
    });
    expect(onInstalling).toHaveBeenCalledTimes(1);
    expect(ensure).toHaveBeenCalledWith({ cli: 'codex' });
  });

  it('an install that names no path is detected again', async () => {
    const { m, status } = await load({
      statuses: [st(null), st('/opt/codex')],
      ensure: async () => ({ status: 'installed', path: null, version: null }),
    });
    expect(await m.findOrInstallCodexCli()).toEqual({ path: '/opt/codex' });
    expect(status).toHaveBeenCalledTimes(2);
  });

  it('an install that names a bare path is refused, then detected again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { m } = await load({
      statuses: [st(null)],
      ensure: async () => ({ status: 'present', path: 'codex', version: null }),
    });
    const r = await m.findOrInstallCodexCli();
    expect(r.path).toBeNull();
    expect(r.failure).toBe(m.CODEX_NOT_FOUND);
  });

  it('a failed install says why; an older Studio says where to install', async () => {
    const failed = await load({
      statuses: [st(null)],
      ensure: async () => ({
        status: 'failed',
        path: null,
        version: null,
        message: 'network down.',
      }),
    });
    expect((await failed.m.findOrInstallCodexCli()).failure).toBe(
      'Ugly Studio could not install Codex: network down. Try Install in Ugly Studio Settings, Coding CLIs.',
    );
    const old = await load({ statuses: [st(null)] });
    expect(await old.m.findOrInstallCodexCli()).toEqual({
      path: null,
      failure: old.m.CODEX_NOT_FOUND,
    });
  });

  it('copy has no em dashes', async () => {
    const { m } = await load({ statuses: [st(null)] });
    expect(m.CODEX_INSTALLING + m.CODEX_NOT_FOUND).not.toMatch(/\u2014/);
  });
});
