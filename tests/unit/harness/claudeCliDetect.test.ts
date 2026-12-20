// detectClaudeCli against a fake native bridge shaped like Ugly Studio's. Studio's
// permission gate refuses to spawn any command that is not a grantable tool
// name ("Permission denied ... not a bundled tool"), so `<abs path> --version`
// never runs there; only `bash` does. Before this was covered, every probe
// came back empty in Studio and the first Claude found (/opt/homebrew/bin/claude,
// months old) ran every session.
import { afterEach, describe, expect, it, vi } from 'vitest';

const HOME = '/Users/a';
const VERSIONS = `${HOME}/.local/share/claude/versions`;
const VSCODE = `${HOME}/.vscode/extensions`;
const EXT = `${VSCODE}/anthropic.claude-code-2.1.352-darwin-arm64/resources/native-binary/claude`;

type SpawnResult = { error: string } | { out: string };

interface StatusAnswer {
  home: string;
  platform: string;
  path: string | null;
  version: string | null;
  managed: boolean;
}

interface FakeHost {
  spawn: (cmd: string, args: string[]) => SpawnResult;
  /** Studio's cli.status; absent = an older Studio without the channel. */
  status?: () => StatusAnswer;
  /** Counts every fs call, so a test can say the page probed nothing. */
  fsCalls?: string[];
  dirs?: Record<string, string[]>;
  files?: string[];
  links?: Record<string, string>;
}

function fakeNative(h: FakeHost) {
  const touch = (what: string) => h.fsCalls?.push(what);
  return {
    cli: {
      status: async (p: { cli: string }) => {
        if (p.cli !== 'claude') throw new Error('bad cli');
        if (!h.status) throw new Error('NativeUnavailable: cli.status');
        return h.status();
      },
    },
    process: {
      spawn(cmd: string, args: string[]) {
        const r = h.spawn(cmd, args);
        const cbs = {
          out: [] as ((c: string) => void)[],
          err: [] as ((e: string) => void)[],
          exit: [] as ((c: number) => void)[],
        };
        setTimeout(() => {
          if ('error' in r) cbs.err.forEach((cb) => cb(r.error));
          else {
            cbs.out.forEach((cb) => cb(r.out));
            cbs.exit.forEach((cb) => cb(0));
          }
        }, 1);
        return {
          onStdout: (cb: (c: string) => void) => cbs.out.push(cb),
          onStderr: () => undefined,
          onError: (cb: (e: string) => void) => cbs.err.push(cb),
          onExit: (cb: (c: number) => void) => cbs.exit.push(cb),
          write: () => undefined,
          closeStdin: () => undefined,
          kill: () => undefined,
        };
      },
    },
    fs: {
      readdir: async (p: string) => {
        touch(`readdir ${p}`);
        const names = h.dirs?.[p];
        if (!names) throw new Error('ENOENT');
        return names.map((name) => ({ name, isDirectory: true }));
      },
      stat: async (p: string) => {
        touch(`stat ${p}`);
        if (!(h.files ?? []).includes(p)) throw new Error('ENOENT');
        return { isFile: true, isDirectory: false, size: 1, mtimeMs: 0 };
      },
      realpath: async (p: string) => {
        touch(`realpath ${p}`);
        if (h.links?.[p]) return h.links[p];
        if ((h.files ?? []).includes(p)) return p;
        throw new Error('ENOENT');
      },
      readFile: async () => {
        throw new Error('ENOENT');
      },
    },
  };
}

async function detect(h: FakeHost, projectPath: string | null = `${HOME}/p`) {
  vi.resetModules();
  vi.doMock('ugly-app/native', () => ({ native: fakeNative(h) }));
  const log = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  const m = await import('../../../client/studio/agent/claudeCliDetect');
  const path = await m.detectClaudeCli(projectPath);
  return { path, info: m.claudeCliInfoCached(), log };
}

const denied = (cmd: string): SpawnResult => ({
  error: `Permission denied for https://code.ugly.bot (process ${cmd}): not a bundled tool`,
});

/** The user's Mac on 2026-12-20, as the filesystem shows it. */
const MAC = {
  dirs: {
    [VERSIONS]: ['2.1.118', '2.1.353'],
    [VSCODE]: ['anthropic.claude-code-2.1.352-darwin-arm64', 'ms-python.x'],
  },
  files: [
    '/opt/homebrew/bin/claude',
    `${HOME}/.local/bin/claude`,
    `${VERSIONS}/2.1.118`,
    `${VERSIONS}/2.1.353`,
    EXT,
  ],
  links: { [`${HOME}/.local/bin/claude`]: `${VERSIONS}/2.1.353` },
};

afterEach(() => {
  vi.doUnmock('ugly-app/native');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('detectClaudeCli through a gated bridge', () => {
  it('picks the newest install when every spawn probe returns nothing', async () => {
    const r = await detect({ ...MAC, spawn: (cmd) => denied(cmd) });
    expect(r.path).toBe(`${HOME}/.local/bin/claude`);
    expect(r.info?.version).toBe('2.1.353');
  });

  it('reads versions through bash when the bridge only runs bash (Studio)', async () => {
    const r = await detect({
      files: ['/opt/homebrew/bin/claude', `${HOME}/.local/bin/claude`],
      spawn: (cmd, args) => {
        if (cmd !== 'bash') return denied(cmd);
        const script = args[1] ?? '';
        if (script.includes('command -v'))
          return { out: '/opt/homebrew/bin/claude\n' };
        if (script.includes('--version')) {
          const paths = args.slice(3);
          const v: Record<string, string> = {
            '/opt/homebrew/bin/claude': '2.1.119 (Claude Code)',
            [`${HOME}/.local/bin/claude`]: '2.1.353 (Claude Code)',
          };
          return {
            out: paths
              .filter((p) => v[p])
              .map((p) => `${p}\t${v[p]}\n`)
              .join(''),
          };
        }
        return { out: '' };
      },
    });
    expect(r.path).toBe(`${HOME}/.local/bin/claude`);
    expect(r.info?.version).toBe('2.1.353');
  });

  it('runs only the copies whose version their path does not name', async () => {
    const probed: string[] = [];
    await detect({
      ...MAC,
      spawn: (cmd, args) => {
        if (cmd === 'bash' && (args[1] ?? '').includes('--version'))
          probed.push(...args.slice(3));
        return cmd === 'bash' ? { out: '' } : denied(cmd);
      },
    });
    expect(probed).toContain('/opt/homebrew/bin/claude');
    expect(probed.some((p) => p.startsWith(VERSIONS))).toBe(false);
    expect(probed).not.toContain(EXT);
  });

  it('still finds copies when the bridge cannot resolve links', async () => {
    vi.resetModules();
    const n = fakeNative({
      files: ['/opt/homebrew/bin/claude', `${HOME}/.local/bin/claude`],
      spawn: (cmd) => denied(cmd),
    });
    n.fs.realpath = async () => {
      throw new Error('NativeUnavailable: fs.realpath');
    };
    vi.doMock('ugly-app/native', () => ({ native: n }));
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const m = await import('../../../client/studio/agent/claudeCliDetect');
    expect(await m.detectClaudeCli(`${HOME}/p`)).toBe(
      `${HOME}/.local/bin/claude`,
    );
  });

  it('prefers the native installer over Homebrew when no version is known', async () => {
    const r = await detect({
      files: ['/opt/homebrew/bin/claude', `${HOME}/.local/bin/claude`],
      spawn: (cmd) => denied(cmd),
    });
    expect(r.path).toBe(`${HOME}/.local/bin/claude`);
  });

  it('never takes an unknown copy over one with a known version', async () => {
    const r = await detect({
      dirs: { [VSCODE]: ['anthropic.claude-code-2.1.352-darwin-arm64'] },
      files: ['/opt/homebrew/bin/claude', EXT],
      spawn: (cmd) => denied(cmd),
    });
    expect(r.path).toBe(EXT);
    expect(r.info?.version).toBe('2.1.352');
  });

  it('logs the chosen path, its version and why', async () => {
    const r = await detect({ ...MAC, spawn: (cmd) => denied(cmd) });
    const line = r.log.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(line).toContain('[claudeCli]');
    expect(line).toContain(`${HOME}/.local/bin/claude`);
    expect(line).toContain('2.1.353');
  });
});

describe('detectClaudeCli asks Studio first', () => {
  const launcher = `${HOME}/.local/bin/claude`;
  const answer = (version: string): StatusAnswer => ({
    home: HOME,
    platform: 'darwin',
    path: launcher,
    version,
    managed: true,
  });

  it('a managed Studio answer is used and nothing is probed', async () => {
    const spawns: string[] = [];
    const fsCalls: string[] = [];
    const r = await detect({
      ...MAC,
      fsCalls,
      status: () => answer('2.1.353'),
      spawn: (cmd) => {
        spawns.push(cmd);
        return { out: '' };
      },
    });
    expect(r.path).toBe(launcher);
    expect(r.info).toEqual({ path: launcher, version: '2.1.353' });
    expect(spawns).toEqual([]);
    expect(fsCalls).toEqual([]);
  });

  it('a non-managed Studio answer loses to a newer editor copy', async () => {
    const spawns: string[] = [];
    const r = await detect({
      dirs: { [VSCODE]: ['anthropic.claude-code-2.1.352-darwin-arm64'] },
      files: [EXT],
      status: () => ({
        home: HOME,
        platform: 'darwin',
        path: '/opt/homebrew/bin/claude',
        version: '2.1.119',
        managed: false,
      }),
      spawn: (cmd) => {
        spawns.push(cmd);
        return { out: '' };
      },
    });
    expect(r.path).toBe(EXT);
    expect(r.info?.version).toBe('2.1.352');
    expect(spawns).toEqual([]);

    // Alone, Studio's unmanaged copy is still the answer, with its version.
    const r2 = await detect({
      status: () => ({
        home: HOME,
        platform: 'darwin',
        path: '/opt/homebrew/bin/claude',
        version: '2.1.119',
        managed: false,
      }),
      spawn: (cmd) => {
        spawns.push(cmd);
        return { out: '' };
      },
    });
    expect(r2.path).toBe('/opt/homebrew/bin/claude');
    expect(r2.info?.version).toBe('2.1.119');
    expect(spawns).toEqual([]);
  });

  it("Studio answering path null still searches with Studio's home and platform", async () => {
    // navigator says Mac and the project path says nothing: only Studio's
    // answer can point the search at a Linux home outside /home.
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    const H = '/var/lib/dev';
    const vers = `${H}/.local/share/claude/versions`;
    const spawns: string[] = [];
    const r = await detect(
      {
        dirs: { [vers]: ['2.1.353'] },
        files: [`${H}/.local/bin/claude`, `${vers}/2.1.353`],
        links: { [`${H}/.local/bin/claude`]: `${vers}/2.1.353` },
        status: () => ({
          home: H,
          platform: 'linux',
          path: null,
          version: null,
          managed: false,
        }),
        spawn: (cmd) => {
          spawns.push(cmd);
          return { out: '' };
        },
      },
      null,
    );
    expect(r.path).toBe(`${H}/.local/bin/claude`);
    expect(r.info?.version).toBe('2.1.353');
    expect(spawns).toEqual([]);
    const line = r.log.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(line).toContain('"platform":"linux"');
  });

  it('an older Studio falls back to probing', async () => {
    const spawns: string[] = [];
    const r = await detect({
      ...MAC,
      // No status: the fake rejects with "NativeUnavailable: cli.status".
      spawn: (cmd) => {
        spawns.push(cmd);
        return denied(cmd);
      },
    });
    expect(spawns.length).toBeGreaterThan(0);
    expect(r.path).toBe(launcher);
    expect(r.info?.version).toBe('2.1.353');
  });

  it('a second session start sees an update', async () => {
    vi.resetModules();
    let version = '2.1.353';
    vi.doMock('ugly-app/native', () => ({
      native: fakeNative({
        ...MAC,
        status: () => answer(version),
        spawn: (cmd) => denied(cmd),
      }),
    }));
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const m = await import('../../../client/studio/agent/claudeCliDetect');
    await m.detectClaudeCli(`${HOME}/p`);
    expect(m.claudeCliInfoCached()?.version).toBe('2.1.353');
    version = '2.1.354';
    expect(await m.detectClaudeCli(`${HOME}/p`)).toBe(launcher);
    expect(m.claudeCliInfoCached()?.version).toBe('2.1.354');
    expect(m.claudeCliPathCached()).toBe(launcher);
  });

  it('concurrent calls share one run', async () => {
    vi.resetModules();
    let asked = 0;
    vi.doMock('ugly-app/native', () => ({
      native: fakeNative({
        ...MAC,
        status: () => {
          asked++;
          return answer('2.1.353');
        },
        spawn: (cmd) => denied(cmd),
      }),
    }));
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const m = await import('../../../client/studio/agent/claudeCliDetect');
    const [a, b] = await Promise.all([
      m.detectClaudeCli(`${HOME}/p`),
      m.detectClaudeCli(`${HOME}/p`),
    ]);
    expect(a).toBe(launcher);
    expect(b).toBe(launcher);
    expect(asked).toBe(1);
  });

  it('win32 fallback reads versions from folder names and never spawns bash', async () => {
    vi.stubGlobal('navigator', { platform: 'Win32' });
    const H = 'C:\\Users\\a';
    const vers = `${H}\\.local\\share\\claude\\versions`;
    const vsc = `${H}\\.vscode\\extensions`;
    const ext = `${vsc}\\anthropic.claude-code-2.1.352-win32-x64\\resources\\native-binary\\claude.exe`;
    const spawns: string[] = [];
    const r = await detect(
      {
        dirs: {
          [vers]: ['2.1.300.exe', '2.1.353.exe'],
          [vsc]: ['anthropic.claude-code-2.1.352-win32-x64'],
        },
        files: [
          `${H}\\.local\\bin\\claude.exe`,
          `${vers}\\2.1.300.exe`,
          `${vers}\\2.1.353.exe`,
          ext,
        ],
        spawn: (cmd) => {
          spawns.push(cmd);
          return { out: '' };
        },
      },
      `${H}\\code\\p`,
    );
    expect(spawns).toEqual([]);
    expect(r.path).toBe(`${H}\\.local\\bin\\claude.exe`);
    expect(r.info?.version).toBe('2.1.353');
    expect(r.log.mock.calls.map((c) => c.join(' ')).join('\n')).toContain(
      '"versionInferred":true',
    );

    // Without the launcher, the editor copy's folder names its version.
    const r2 = await detect(
      {
        dirs: { [vsc]: ['anthropic.claude-code-2.1.352-win32-x64'] },
        files: [ext],
        spawn: (cmd) => {
          spawns.push(cmd);
          return { out: '' };
        },
      },
      `${H}\\code\\p`,
    );
    expect(spawns).toEqual([]);
    expect(r2.path).toBe(ext);
    expect(r2.info?.version).toBe('2.1.352');
  });

  it('linux fallback takes HOME from the login shell even outside /home', async () => {
    vi.stubGlobal('navigator', { platform: 'Linux x86_64' });
    const H = '/var/lib/dev';
    const vers = `${H}/.local/share/claude/versions`;
    const r = await detect(
      {
        dirs: { [vers]: ['2.1.353'] },
        files: [`${H}/.local/bin/claude`, `${vers}/2.1.353`],
        links: { [`${H}/.local/bin/claude`]: `${vers}/2.1.353` },
        spawn: (cmd, args) => {
          if (cmd !== 'bash') return denied(cmd);
          if ((args[1] ?? '').includes('printf %s "$HOME"')) return { out: H };
          return { out: '' };
        },
      },
      '/srv/work/p',
    );
    expect(r.path).toBe(`${H}/.local/bin/claude`);
    expect(r.info?.version).toBe('2.1.353');
  });
});

describe('detectClaudeCli hands out full paths only', () => {
  it('a bare or relative Studio answer is never used; the search runs instead', async () => {
    for (const bad of ['claude', 'bin/claude', 'C:claude.exe']) {
      const r = await detect({
        ...MAC,
        status: () => ({
          home: HOME,
          platform: 'darwin',
          path: bad,
          version: '9.9.9',
          managed: true,
        }),
        spawn: () => ({ out: '' }),
      });
      expect(r.path).toBe(`${HOME}/.local/bin/claude`);
    }
  });

  it('a login shell answering a bare name finds nothing rather than a bare name', async () => {
    const r = await detect({
      spawn: (cmd, args) =>
        cmd === 'bash' && args.join(' ').includes('command -v claude')
          ? { out: 'claude\n' }
          : { out: '' },
    });
    expect(r.path).toBeNull();
  });

  it('a win32 .cmd shim from Studio is not run', async () => {
    const r = await detect({
      status: () => ({
        home: 'C:\\Users\\a',
        platform: 'win32',
        path: 'C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd',
        version: '2.1.1',
        managed: false,
      }),
      spawn: () => ({ out: '' }),
    });
    expect(r.path).toBeNull();
  });
});
