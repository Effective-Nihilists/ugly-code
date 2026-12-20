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

interface FakeHost {
  spawn: (cmd: string, args: string[]) => SpawnResult;
  dirs?: Record<string, string[]>;
  files?: string[];
  links?: Record<string, string>;
}

function fakeNative(h: FakeHost) {
  return {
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
        const names = h.dirs?.[p];
        if (!names) throw new Error('ENOENT');
        return names.map((name) => ({ name, isDirectory: true }));
      },
      stat: async (p: string) => {
        if (!(h.files ?? []).includes(p)) throw new Error('ENOENT');
        return { isFile: true, isDirectory: false, size: 1, mtimeMs: 0 };
      },
      realpath: async (p: string) => {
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
