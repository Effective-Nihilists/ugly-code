// Where each language server comes from and how to launch it. JS servers are
// installed from the npm registry (registryInstall.ts) into
// `<home>/.ugly-code/lsp/<id>/<version>/` and run as
// `<execPath> <abs entry> --stdio` with ELECTRON_RUN_AS_NODE=1. csharp-ls comes
// from `dotnet tool install`; the rest are found on PATH as absolute paths.
// Task-side only (node builtins).
import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import path, { join } from 'node:path';
import semver from 'semver';
import type { LspServerId } from '../../../shared/harness/lspSchemas';
import { SERVER_LABEL } from './catalog';
import {
  activeTmps,
  installTree,
  realRegistryDeps,
  type RegistryDeps,
  renameWithRetry,
  resolveTree,
  tmpPathFor,
} from './registryInstall';

export interface NpmServer {
  packages: { name: string; range: string }[];
  /** Relative to the version dir. */
  entry: string;
  /**
   * Install folder under `.ugly-code/lsp/` when several servers share one
   * package (default: the server id).
   */
  folder?: string;
  args: string[];
}

// Pinned majors, checked with `npm view` on 2026-12-20:
// - typescript-language-server: newest 6.1.0, but 6.0's only breaking change
//   is "Node.js >=22.22.2 is required" and dev/test Node here is 22.22.1
//   (Studio's Electron 45 runs Node 24.22.3). 5.x (newest 5.3.0, node >=20)
//   drives a TypeScript 5 tsserver the same way, so ^5 runs everywhere.
//   Its bin is lib/cli.mjs. A project's own node_modules/typescript wins; the
//   typescript@^5 here is only the fallback tsserver.
// - typescript: latest is 7.x (native, platform binaries, no tsserver.js), so
//   the fallback is pinned to ^5 (5.9.3).
// - pyright: 1.1.414. Its fsevents dependency is optional and skipped.
// - vscode-langservers-extracted: 4.10.0. bin/vscode-*-language-server are
//   CommonJS node scripts (`#!/usr/bin/env node` + require), so `node <bin>`
//   runs them directly.
export const NPM_SERVERS: Partial<Record<LspServerId, NpmServer>> = {
  typescript: {
    packages: [
      { name: 'typescript-language-server', range: '^5' },
      { name: 'typescript', range: '^5' },
    ],
    entry: 'node_modules/typescript-language-server/lib/cli.mjs',
    args: ['--stdio'],
  },
  pyright: {
    packages: [{ name: 'pyright', range: '^1.1' }],
    entry: 'node_modules/pyright/langserver.index.js',
    args: ['--stdio'],
  },
  css: extracted('css'),
  html: extracted('html'),
  json: extracted('json'),
};

// css, html and json share one install: the package is ~94 MB (it depends on
// typescript@4), so three copies would cost ~190 MB for nothing.
function extracted(kind: 'css' | 'html' | 'json'): NpmServer {
  return {
    folder: 'vscode-langservers-extracted',
    packages: [{ name: 'vscode-langservers-extracted', range: '^4' }],
    entry: `node_modules/vscode-langservers-extracted/bin/vscode-${kind}-language-server`,
    args: ['--stdio'],
  };
}

export const PATH_SERVERS: Partial<
  Record<LspServerId, { exe: string; args: string[] }>
> = {
  'gopls': { exe: 'gopls', args: [] },
  'rust-analyzer': { exe: 'rust-analyzer', args: [] },
  'clangd': { exe: 'clangd', args: [] },
  'sourcekit': { exe: 'sourcekit-lsp', args: [] },
};

export interface ServerLaunch {
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface InstallIo {
  home: string;
  now(): number;
  registry: RegistryDeps;
  which(exe: string): Promise<string | null>;
  run(cmd: string, args: string[]): Promise<{ code: number; stderr: string }>;
  execPath: string;
  platform: NodeJS.Platform;
}

export type EnsureResult = ServerLaunch | { unavailable: string };

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const lspRoot = (home: string): string =>
  join(home, '.ugly-code', 'lsp');
const serverDir = (io: InstallIo, id: LspServerId): string =>
  join(lspRoot(io.home), NPM_SERVERS[id]?.folder ?? id);

/** Install folders with a first install running in this process. */
const installingDirs = new Set<string>();
const installListeners = new Map<string, Set<(s: 'installing') => void>>();

/** In-flight work per home+server, so concurrent callers share one install. */
const inflight = new Map<string, Promise<unknown>>();
function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Complete version dirs (have .installed.json), newest first. */
async function installedVersions(dir: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  return names
    .filter(
      (n) =>
        semver.valid(n) !== null && existsSync(join(dir, n, '.installed.json')),
    )
    .sort(semver.rcompare);
}

/** Removes half-written installs (`*.tmp`) this process is not writing now. */
async function cleanStaleTmps(dir: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  await Promise.all(
    names
      .filter((n) => n.endsWith('.tmp') && !activeTmps.has(join(dir, n)))
      .map((n) => rm(join(dir, n), { recursive: true, force: true })),
  );
}

function npmLaunch(
  spec: NpmServer,
  versionDir: string,
  io: InstallIo,
): ServerLaunch {
  return {
    command: io.execPath,
    args: [join(versionDir, ...spec.entry.split('/')), ...spec.args],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  };
}

/** Resolves the tree and installs its version unless already complete. */
async function installNewest(
  spec: NpmServer,
  dir: string,
  io: InstallIo,
): Promise<{ version: string; fresh: boolean }> {
  const plan = await resolveTree(spec.packages, io.registry);
  const first = spec.packages[0]?.name ?? '';
  const top = plan.find((p) => p.dir === `node_modules/${first}`);
  if (!top) throw new Error(`Could not resolve ${first}.`);
  const target = join(dir, top.version);
  if (existsSync(join(target, '.installed.json'))) {
    return { version: top.version, fresh: false };
  }
  await mkdir(dir, { recursive: true });
  await once(`install\0${target}`, () =>
    installTree(plan, target, io.registry),
  );
  return { version: top.version, fresh: true };
}

/**
 * Returns how to launch server `id`, installing it first when needed
 * (`onState('installing')` fires before a download). Rejects when an install
 * fails; resolves `{ unavailable }` when the machine lacks a prerequisite.
 */
export function ensureServer(
  id: LspServerId,
  io: InstallIo,
  onState: (s: 'installing') => void,
): Promise<EnsureResult> {
  const npm = NPM_SERVERS[id];
  if (npm) {
    const dir = serverDir(io, id);
    // Every caller waiting on this folder hears 'installing', including one
    // that joins an install already running.
    const listeners = installListeners.get(dir) ?? new Set();
    installListeners.set(dir, listeners);
    listeners.add(onState);
    if (installingDirs.has(dir)) onState('installing');
    return once(`ensure\0${dir}`, async () => {
      await cleanStaleTmps(dir);
      const [newest] = await installedVersions(dir);
      if (newest) return newest;
      installingDirs.add(dir);
      for (const l of installListeners.get(dir) ?? []) l('installing');
      try {
        return (await installNewest(npm, dir, io)).version;
      } finally {
        installingDirs.delete(dir);
      }
    })
      .then((version) => npmLaunch(npm, join(dir, version), io))
      .finally(() => {
        listeners.delete(onState);
        if (listeners.size === 0) installListeners.delete(dir);
      });
  }
  if (id === 'csharp') {
    return once(`ensure\0${io.home}\0${id}`, () => ensureCsharp(io, onState));
  }
  const onPath = PATH_SERVERS[id];
  if (!onPath) {
    return Promise.resolve({
      unavailable: `No ${SERVER_LABEL[id]} language server found.`,
    });
  }
  return io
    .which(onPath.exe)
    .then((abs) =>
      abs
        ? { command: abs, args: [...onPath.args], env: {} }
        : { unavailable: `No ${SERVER_LABEL[id]} language server found.` },
    );
}

async function ensureCsharp(
  io: InstallIo,
  onState: (s: 'installing') => void,
): Promise<EnsureResult> {
  const dotnet = await io.which('dotnet');
  if (!dotnet) return { unavailable: 'C# needs the .NET SDK.' };
  const dir = serverDir(io, 'csharp');
  const toolDir = join(dir, 'tool');
  const exeName = io.platform === 'win32' ? 'csharp-ls.exe' : 'csharp-ls';
  const exe = join(toolDir, exeName);
  // The apphost finds the runtime through DOTNET_ROOT when dotnet is not in a
  // default location (e.g. ~/.dotnet).
  let real = dotnet;
  try {
    real = await realpath(dotnet);
  } catch {
    // Keep the PATH entry.
  }
  const launch: ServerLaunch = {
    command: exe,
    args: [],
    env: { DOTNET_ROOT: path.dirname(real) },
  };
  if (existsSync(exe)) return launch;
  onState('installing');
  await mkdir(dir, { recursive: true });
  await cleanStaleTmps(dir);
  const tmp = tmpPathFor(toolDir);
  activeTmps.add(tmp);
  try {
    const r = await io.run(dotnet, [
      'tool',
      'install',
      'csharp-ls',
      '--tool-path',
      tmp,
    ]);
    if (r.code !== 0 || !existsSync(join(tmp, exeName))) {
      throw new Error(
        `dotnet tool install csharp-ls failed: ${r.stderr.trim() || `exit ${r.code}`}`,
      );
    }
    await rm(toolDir, { recursive: true, force: true });
    await renameWithRetry(tmp, toolDir);
  } catch (e) {
    await rm(tmp, { recursive: true, force: true });
    throw e;
  } finally {
    activeTmps.delete(tmp);
  }
  return launch;
}

/**
 * At most once per 24 h per server: installs a newer version inside the pinned
 * range side by side (the next start uses it) and deletes version dirs older
 * than the newest two, except the version folders in `inUse` (what running
 * servers were launched from). A failed update keeps the old version and is
 * retried after an hour.
 */
export function maybeUpdate(
  id: LspServerId,
  io: InstallIo,
  inUse: string[] = [],
): Promise<'none' | 'updated' | 'failed'> {
  const npm = NPM_SERVERS[id];
  if (!npm) return Promise.resolve('none');
  const dir = serverDir(io, id);
  return once(`update\0${dir}`, async () => {
    const stamp = join(dir, '.checked');
    const last = Number(await readFile(stamp, 'utf8').catch(() => 'NaN'));
    if (Number.isFinite(last) && io.now() - last < DAY_MS) return 'none';
    // Nothing installed yet: ensureServer does the first install.
    if ((await installedVersions(dir)).length === 0) return 'none';
    let result: 'none' | 'updated';
    try {
      const { fresh } = await installNewest(npm, dir, io);
      result = fresh ? 'updated' : 'none';
    } catch (e) {
      console.error(`[lsp] update of ${id} failed`, e);
      // Back off an hour: stamp as if the last check was 23 h ago.
      await writeFile(stamp, String(io.now() - DAY_MS + HOUR_MS)).catch(
        () => undefined,
      );
      return 'failed';
    }
    await writeFile(stamp, String(io.now()));
    await cleanStaleTmps(dir);
    const keep = new Set(inUse);
    const old = (await installedVersions(dir))
      .slice(2)
      .filter((v) => !keep.has(v));
    await Promise.all(
      old.map((v) => rm(join(dir, v), { recursive: true, force: true })),
    );
    return result;
  });
}

/**
 * Finds `exe` on PATH and returns an absolute path, or null. Relative PATH
 * entries are skipped. On win32 the PATH key is case-insensitive, quoted
 * entries are unquoted, and only real executables (.exe/.com from PATHEXT)
 * are tried: a .cmd/.bat shim would need a shell to launch.
 */
export function whichAbsolute(
  exe: string,
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform,
  exists: (p: string) => boolean,
): string | null {
  const win = platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const get = (key: string): string | undefined => {
    if (!win) return env[key];
    const k = Object.keys(env).find((x) => x.toUpperCase() === key);
    return k === undefined ? undefined : env[k];
  };
  const launchable = (e: string): boolean =>
    ['.EXE', '.COM'].includes(e.toUpperCase());
  const fromEnv = (get('PATHEXT') ?? '').split(';').filter(launchable);
  const exts = win ? (fromEnv.length > 0 ? fromEnv : ['.COM', '.EXE']) : [];
  const names = win
    ? [
        ...(exts.some((e) => exe.toUpperCase().endsWith(e.toUpperCase()))
          ? [exe]
          : []),
        ...exts.map((e) => exe + e),
      ]
    : [exe];
  if (p.isAbsolute(exe)) {
    return names.find((n) => exists(n)) ?? null;
  }
  for (const raw of (get('PATH') ?? '').split(win ? ';' : ':')) {
    const d = win ? raw.trim().replace(/^"(.*)"$/, '$1') : raw;
    if (!d || !p.isAbsolute(d)) continue;
    for (const n of names) {
      const full = p.join(d, n);
      if (exists(full)) return full;
    }
  }
  return null;
}

function isExecutableFile(p: string, platform: NodeJS.Platform): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    if (platform !== 'win32') accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The real io for the harness-lsp task. `home` defaults to os.homedir() there. */
export function realInstallIo(home: string): InstallIo {
  const platform = process.platform;
  return {
    home,
    now: () => Date.now(),
    registry: realRegistryDeps(),
    which: (exe) =>
      Promise.resolve(
        whichAbsolute(exe, process.env, platform, (p) =>
          isExecutableFile(p, platform),
        ),
      ),
    run: (cmd, args) =>
      new Promise((resolve) => {
        let stderr = '';
        const child = spawn(cmd, args, {
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
        });
        child.stderr.on('data', (d: Buffer) => {
          stderr = (stderr + d.toString('utf8')).slice(-8000);
        });
        child.on('error', (e) => {
          resolve({ code: -1, stderr: e.message });
        });
        child.on('close', (code) => {
          resolve({ code: code ?? -1, stderr });
        });
      }),
    execPath: process.execPath,
    platform,
  };
}
