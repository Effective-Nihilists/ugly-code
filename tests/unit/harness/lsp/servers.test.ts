import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ensureServer,
  type InstallIo,
  maybeUpdate,
  NPM_SERVERS,
  PATH_SERVERS,
  whichAbsolute,
} from '../../../../client/harness/lsp/servers';
import { fakeRegistry, type FakeRegistry } from './fakeRegistry';

const DAY = 24 * 60 * 60 * 1000;
let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'lsp-home-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const tsRegistry = (tls: string[] = ['5.3.0']): Promise<FakeRegistry> =>
  fakeRegistry({
    'typescript-language-server': Object.fromEntries(
      tls.map((v) => [v, { files: { 'lib/cli.mjs': '' } }]),
    ),
    'typescript': { '5.9.3': {}, '7.0.0': {} },
  });

function makeIo(reg: FakeRegistry, over: Partial<InstallIo> = {}): InstallIo {
  return {
    home,
    now: () => 1_000 * DAY,
    registry: reg.deps,
    which: () => Promise.resolve(null),
    run: () => Promise.resolve({ code: 1, stderr: 'unused' }),
    execPath: '/abs/electron',
    platform: 'darwin',
    ...over,
  };
}

const lspDir = (id: string) => join(home, '.ugly-code', 'lsp', id);

async function fakeInstalled(id: string, version: string): Promise<void> {
  const d = join(lspDir(id), version);
  await mkdir(d, { recursive: true });
  await writeFile(join(d, '.installed.json'), '{"packages":[],"at":0}');
}

describe('server tables', () => {
  it('pins the npm servers and their entries', () => {
    expect(NPM_SERVERS.typescript?.packages.map((p) => p.name)).toEqual([
      'typescript-language-server',
      'typescript',
    ]);
    expect(NPM_SERVERS.typescript?.packages[1]?.range).toBe('^5');
    expect(NPM_SERVERS.typescript?.entry).toBe(
      'node_modules/typescript-language-server/lib/cli.mjs',
    );
    expect(NPM_SERVERS.pyright?.entry).toBe(
      'node_modules/pyright/langserver.index.js',
    );
    for (const id of ['css', 'html', 'json'] as const) {
      expect(NPM_SERVERS[id]?.entry).toBe(
        `node_modules/vscode-langservers-extracted/bin/vscode-${id}-language-server`,
      );
      expect(NPM_SERVERS[id]?.args).toEqual(['--stdio']);
    }
    expect(PATH_SERVERS.sourcekit?.exe).toBe('sourcekit-lsp');
    expect(PATH_SERVERS.gopls?.exe).toBe('gopls');
  });
});

describe('ensureServer (npm)', () => {
  it('installs once, then reuses the installed version', async () => {
    const reg = await tsRegistry();
    const io = makeIo(reg);
    const states: string[] = [];
    const first = await ensureServer('typescript', io, (s) => states.push(s));
    const dir = join(lspDir('typescript'), '5.3.0');
    expect(first).toEqual({
      command: '/abs/electron',
      args: [
        join(dir, 'node_modules/typescript-language-server/lib/cli.mjs'),
        '--stdio',
      ],
      env: { ELECTRON_RUN_AS_NODE: '1' },
    });
    expect(states).toEqual(['installing']);
    expect(existsSync(join(dir, 'node_modules/typescript/package.json'))).toBe(
      true,
    );
    const count = reg.fetches.length;
    const again = await ensureServer('typescript', io, (s) => states.push(s));
    expect(again).toEqual(first);
    expect(reg.fetches.length).toBe(count);
    expect(states).toEqual(['installing']);
  });

  it('pins typescript to ^5 even when a newer major exists', async () => {
    const reg = await tsRegistry();
    await ensureServer('typescript', makeIo(reg), () => undefined);
    expect(reg.fetches.some((u) => u.endsWith('typescript-5.9.3.tgz'))).toBe(
      true,
    );
    expect(reg.fetches.some((u) => u.includes('typescript-7.0.0'))).toBe(false);
  });

  it('does not install twice for two concurrent calls', async () => {
    const reg = await tsRegistry();
    const io = makeIo(reg);
    const [a, b] = await Promise.all([
      ensureServer('typescript', io, () => undefined),
      ensureServer('typescript', io, () => undefined),
    ]);
    expect(a).toEqual(b);
    expect(reg.fetches.filter((u) => u.endsWith('.tgz'))).toHaveLength(2);
  });

  it('ignores and removes a crashed half install', async () => {
    const reg = await tsRegistry();
    const half = join(lspDir('typescript'), '9.9.9.123-abc.tmp');
    await mkdir(join(half, 'node_modules'), { recursive: true });
    const incomplete = join(lspDir('typescript'), '9.0.0');
    await mkdir(incomplete, { recursive: true });
    const r = await ensureServer('typescript', makeIo(reg), () => undefined);
    expect('command' in r && r.args[0]).toContain(
      join('5.3.0', 'node_modules'),
    );
    expect(existsSync(half)).toBe(false);
  });

  it('css, html and json share one install with their own entries', async () => {
    const reg = await fakeRegistry({
      'vscode-langservers-extracted': { '4.10.0': {} },
    });
    const io = makeIo(reg);
    const states: string[] = [];
    const [css, html] = await Promise.all([
      ensureServer('css', io, (s) => states.push(`css:${s}`)),
      ensureServer('html', io, (s) => states.push(`html:${s}`)),
    ]);
    const json = await ensureServer('json', io, (s) => states.push(s));
    const dir = join(
      home,
      '.ugly-code/lsp/vscode-langservers-extracted/4.10.0/node_modules/vscode-langservers-extracted/bin',
    );
    expect('command' in css && css.args[0]).toBe(
      join(dir, 'vscode-css-language-server'),
    );
    expect('command' in html && html.args[0]).toBe(
      join(dir, 'vscode-html-language-server'),
    );
    expect('command' in json && json.args[0]).toBe(
      join(dir, 'vscode-json-language-server'),
    );
    expect(states.sort()).toEqual(['css:installing', 'html:installing']);
    expect(reg.fetches.filter((u) => u.endsWith('.tgz'))).toHaveLength(1);
  });

  it('rejects when the install fails, and a retry can succeed', async () => {
    const reg = await tsRegistry();
    reg.corrupt('typescript', '5.9.3');
    const io = makeIo(reg);
    await expect(
      ensureServer('typescript', io, () => undefined),
    ).rejects.toThrow(/integrity/i);
    expect(await readdir(lspDir('typescript'))).toEqual([]);
    const good = await tsRegistry();
    const r = await ensureServer('typescript', makeIo(good), () => undefined);
    expect('command' in r).toBe(true);
  });
});

describe('ensureServer (csharp)', () => {
  it('says .NET is needed when dotnet is not on PATH', async () => {
    const reg = await tsRegistry();
    expect(await ensureServer('csharp', makeIo(reg), () => undefined)).toEqual({
      unavailable: 'C# needs the .NET SDK.',
    });
  });

  it('installs csharp-ls with dotnet tool and launches the absolute exe', async () => {
    const reg = await tsRegistry();
    const calls: string[][] = [];
    const io = makeIo(reg, {
      platform: 'win32',
      which: (exe) =>
        Promise.resolve(exe === 'dotnet' ? '/opt/dotnet/dotnet' : null),
      run: async (cmd, args) => {
        calls.push([cmd, ...args]);
        const toolPath = args[args.indexOf('--tool-path') + 1] ?? '';
        await mkdir(toolPath, { recursive: true });
        await writeFile(join(toolPath, 'csharp-ls.exe'), '');
        return { code: 0, stderr: '' };
      },
    });
    const states: string[] = [];
    const r = await ensureServer('csharp', io, (s) => states.push(s));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.slice(0, 4)).toEqual([
      '/opt/dotnet/dotnet',
      'tool',
      'install',
      'csharp-ls',
    ]);
    expect(states).toEqual(['installing']);
    expect(r).toMatchObject({ args: [] });
    if (!('command' in r)) throw new Error('unavailable');
    expect(r.command).toMatch(/csharp-ls\.exe$/);
    expect(existsSync(r.command)).toBe(true);
    await ensureServer('csharp', io, (s) => states.push(s));
    expect(calls).toHaveLength(1);
  });

  it('rejects with dotnet stderr when the tool install fails', async () => {
    const reg = await tsRegistry();
    const io = makeIo(reg, {
      which: () => Promise.resolve('/opt/dotnet/dotnet'),
      run: () => Promise.resolve({ code: 1, stderr: 'NU1101: no package' }),
    });
    await expect(ensureServer('csharp', io, () => undefined)).rejects.toThrow(
      /NU1101/,
    );
  });
});

describe('ensureServer (PATH)', () => {
  it('launches the absolute path from which', async () => {
    const reg = await tsRegistry();
    const io = makeIo(reg, {
      which: (exe) =>
        Promise.resolve(
          exe === 'sourcekit-lsp' ? '/usr/bin/sourcekit-lsp' : null,
        ),
    });
    expect(await ensureServer('sourcekit', io, () => undefined)).toEqual({
      command: '/usr/bin/sourcekit-lsp',
      args: [],
      env: {},
    });
  });

  it('names the language when the server is missing', async () => {
    const reg = await tsRegistry();
    expect(await ensureServer('gopls', makeIo(reg), () => undefined)).toEqual({
      unavailable: 'No Go language server found.',
    });
  });
});

describe('maybeUpdate', () => {
  it('does nothing within 24 h of the last check', async () => {
    const reg = await tsRegistry(['5.3.0', '5.4.0']);
    await fakeInstalled('typescript', '5.3.0');
    await writeFile(
      join(lspDir('typescript'), '.checked'),
      String(1_000 * DAY - DAY + 60_000),
    );
    expect(await maybeUpdate('typescript', makeIo(reg))).toBe('none');
    expect(reg.fetches).toEqual([]);
  });

  it('installs a newer version side by side and keeps the newest two', async () => {
    const reg = await tsRegistry(['5.1.0', '5.2.0', '5.3.0']);
    await fakeInstalled('typescript', '5.1.0');
    await fakeInstalled('typescript', '5.2.0');
    await writeFile(join(lspDir('typescript'), '.checked'), String(0));
    const io = makeIo(reg);
    expect(await maybeUpdate('typescript', io)).toBe('updated');
    const dirs = (await readdir(lspDir('typescript')))
      .filter((d) => !d.startsWith('.'))
      .sort();
    expect(dirs).toEqual(['5.2.0', '5.3.0']);
    // Stamped: a second call the same day does not fetch.
    const n = reg.fetches.length;
    expect(await maybeUpdate('typescript', io)).toBe('none');
    expect(reg.fetches.length).toBe(n);
  });

  it('reports none when the installed version is already the newest', async () => {
    const reg = await tsRegistry(['5.3.0']);
    await fakeInstalled('typescript', '5.3.0');
    expect(await maybeUpdate('typescript', makeIo(reg))).toBe('none');
    expect(reg.fetches.some((u) => u.endsWith('.tgz'))).toBe(false);
  });

  it('reports failed and keeps the old version when the update breaks', async () => {
    const reg = await tsRegistry(['5.3.0', '5.4.0']);
    reg.corrupt('typescript-language-server', '5.4.0');
    await fakeInstalled('typescript', '5.3.0');
    expect(await maybeUpdate('typescript', makeIo(reg))).toBe('failed');
    const dirs = (await readdir(lspDir('typescript'))).filter(
      (d) => !d.startsWith('.'),
    );
    expect(dirs).toEqual(['5.3.0']);
  });

  it('never prunes a version a running server uses', async () => {
    const reg = await tsRegistry(['5.1.0', '5.2.0', '5.3.0']);
    await fakeInstalled('typescript', '5.0.0');
    await fakeInstalled('typescript', '5.1.0');
    await fakeInstalled('typescript', '5.2.0');
    expect(await maybeUpdate('typescript', makeIo(reg), ['5.0.0'])).toBe(
      'updated',
    );
    const dirs = (await readdir(lspDir('typescript')))
      .filter((d) => !d.startsWith('.'))
      .sort();
    expect(dirs).toEqual(['5.0.0', '5.2.0', '5.3.0']);
  });

  it('backs off an hour after a failed check', async () => {
    const reg = await tsRegistry(['5.3.0', '5.4.0']);
    reg.corrupt('typescript-language-server', '5.4.0');
    await fakeInstalled('typescript', '5.3.0');
    let now = 1_000 * DAY;
    const io = makeIo(reg, { now: () => now });
    expect(await maybeUpdate('typescript', io)).toBe('failed');
    const n = reg.fetches.length;
    now += 59 * 60_000;
    expect(await maybeUpdate('typescript', io)).toBe('none');
    expect(reg.fetches.length).toBe(n);
    now += 2 * 60_000;
    expect(await maybeUpdate('typescript', io)).toBe('failed');
    expect(reg.fetches.length).toBeGreaterThan(n);
  });

  it('is none for servers it does not install', async () => {
    const reg = await tsRegistry();
    expect(await maybeUpdate('gopls', makeIo(reg))).toBe('none');
  });
});

describe('whichAbsolute', () => {
  it('scans PATH in order', () => {
    expect(
      whichAbsolute('node', { PATH: '/x:/y' }, 'linux', (p) => p === '/y/node'),
    ).toBe('/y/node');
    expect(whichAbsolute('node', { PATH: '/x:/y' }, 'linux', () => false)).toBe(
      null,
    );
  });

  it('skips relative PATH entries', () => {
    expect(
      whichAbsolute('node', { PATH: '.:bin:/y' }, 'linux', () => true),
    ).toBe('/y/node');
  });

  it('uses PATHEXT on win32', () => {
    expect(
      whichAbsolute(
        'gopls',
        { Path: 'C:\\x;C:\\t', PATHEXT: '.COM;.EXE;.CMD' },
        'win32',
        (p) => p === 'C:\\t\\gopls.EXE',
      ),
    ).toBe('C:\\t\\gopls.EXE');
  });

  it('never returns a .cmd or .bat shim on win32', () => {
    const env = { PATH: 'C:\\t', PATHEXT: '.COM;.EXE;.BAT;.CMD' };
    expect(
      whichAbsolute('gopls', env, 'win32', (p) => p === 'C:\\t\\gopls.CMD'),
    ).toBe(null);
    expect(
      whichAbsolute('gopls', env, 'win32', (p) => p === 'C:\\t\\gopls.BAT'),
    ).toBe(null);
    expect(
      whichAbsolute('gopls.cmd', env, 'win32', (p) => p === 'C:\\t\\gopls.cmd'),
    ).toBe(null);
  });

  it('unquotes quoted PATH entries on win32', () => {
    expect(
      whichAbsolute(
        'clangd',
        { PATH: '"C:\\Program Files\\LLVM\\bin";C:\\x', PATHEXT: '.EXE' },
        'win32',
        (p) => p === 'C:\\Program Files\\LLVM\\bin\\clangd.EXE',
      ),
    ).toBe('C:\\Program Files\\LLVM\\bin\\clangd.EXE');
  });
});
