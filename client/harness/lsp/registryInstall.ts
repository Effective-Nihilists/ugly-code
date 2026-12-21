// A small npm installer for the harness-lsp task. npm is not guaranteed on the
// machine, so this reads the registry itself: resolve the tree with semver
// (hoisted, nested on conflict, optional and peer dependencies skipped), check
// each tarball's sha512 integrity, extract with tar, never run install scripts,
// and rename a finished temp folder into place. Task-side only (node builtins).
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, relative, resolve, isAbsolute } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import semver from 'semver';
import { extract } from 'tar';
import { z } from 'zod';

export interface RegistryDeps {
  fetchJson(url: string): Promise<unknown>;
  fetchBytes(url: string): Promise<Uint8Array>;
  /** Default https://registry.npmjs.org */
  registry?: string;
}

export interface PlannedPackage {
  name: string;
  version: string;
  tarball: string;
  integrity: string;
  /** Relative to the install folder, e.g. node_modules/a/node_modules/b. */
  dir: string;
}

export const DEFAULT_REGISTRY = 'https://registry.npmjs.org';

const DepsSchema = z.record(z.string(), z.string()).optional();
const VersionSchema = z.object({
  dist: z.object({ tarball: z.string(), integrity: z.string() }),
  dependencies: DepsSchema,
  optionalDependencies: DepsSchema,
});
// Versions are parsed one at a time: one malformed old version must not
// make the whole package unusable.
const PackumentSchema = z.object({
  versions: z.record(z.string(), z.unknown()),
});
type Packument = z.infer<typeof PackumentSchema>;
type Version = z.infer<typeof VersionSchema>;

// npm's package-name rules (lowercase, optional scope). Anything else, such as
// a name with `..` or a path separator, is rejected before it becomes a dir.
const PACKAGE_NAME = /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

export function isValidPackageName(name: string): boolean {
  return PACKAGE_NAME.test(name) && !name.split('/').some((s) => s === '..');
}

function assertPackageName(name: string): void {
  if (!isValidPackageName(name)) {
    throw new Error(`Invalid package name ${JSON.stringify(name)}.`);
  }
}

function packumentUrl(registry: string, name: string): string {
  return `${registry.replace(/\/+$/, '')}/${encodeURIComponent(name)}`;
}

function pickVersion(
  name: string,
  range: string,
  p: Packument,
): { version: string; meta: Version } {
  const stable = Object.keys(p.versions).filter(
    (v) => semver.valid(v) !== null && semver.prerelease(v) === null,
  );
  // Newest first, so a malformed newest version falls back to the next one.
  const candidates = stable
    .filter((v) => semver.satisfies(v, range))
    .sort(semver.rcompare);
  for (const version of candidates) {
    const parsed = VersionSchema.safeParse(p.versions[version]);
    if (parsed.success) return { version, meta: parsed.data };
    console.error(`[lsp] skipping ${name}@${version}`, parsed.error.message);
  }
  throw new Error(`No version of ${name}@${range} in the registry.`);
}

/**
 * Plans the install of `roots` and their dependencies. A package goes to the
 * top-level `node_modules/<name>` unless a different version is already
 * visible there from its dependent, then it nests under the dependent.
 */
export async function resolveTree(
  roots: { name: string; range: string }[],
  deps: RegistryDeps,
): Promise<PlannedPackage[]> {
  const registry = deps.registry ?? DEFAULT_REGISTRY;
  const packuments = new Map<string, Promise<Packument>>();
  const load = (name: string): Promise<Packument> => {
    let p = packuments.get(name);
    if (!p) {
      p = deps.fetchJson(packumentUrl(registry, name)).then((raw) => {
        const parsed = PackumentSchema.safeParse(raw);
        if (!parsed.success) {
          console.error(
            `[lsp] bad packument for ${name}`,
            parsed.error.message,
          );
          throw new Error(`Bad packument for ${name}.`);
        }
        return parsed.data;
      });
      // Fetches start early (in parallel); errors surface when awaited.
      p.catch(() => undefined);
      packuments.set(name, p);
    }
    return p;
  };

  const placed = new Map<string, PlannedPackage>();
  const plan: PlannedPackage[] = [];
  // Breadth-first: shallow packages claim the top-level slots first.
  const queue: { name: string; range: string; parent: string }[] = roots.map(
    (r) => ({ ...r, parent: '' }),
  );
  for (const r of roots) {
    assertPackageName(r.name);
    void load(r.name);
  }

  while (queue.length > 0) {
    const next = queue.shift();
    if (!next) break;
    const { name, range, parent } = next;
    // What node would resolve from `parent`: the nearest node_modules/<name>.
    let nearest: PlannedPackage | undefined;
    for (let d = parent; ;) {
      const hit = placed.get(join2(d, name));
      if (hit) {
        nearest = hit;
        break;
      }
      if (d === '') break;
      d = parentOf(d);
    }
    if (nearest && semver.satisfies(nearest.version, range)) continue;
    const dir = nearest ? join2(parent, name) : join2('', name);
    const { version, meta } = pickVersion(name, range, await load(name));
    const pkg: PlannedPackage = {
      name,
      version,
      tarball: meta.dist.tarball,
      integrity: meta.dist.integrity,
      dir,
    };
    placed.set(dir, pkg);
    plan.push(pkg);
    const optional = new Set(Object.keys(meta.optionalDependencies ?? {}));
    for (const [dep, depRange] of Object.entries(meta.dependencies ?? {})) {
      if (optional.has(dep)) continue;
      assertPackageName(dep);
      void load(dep);
      queue.push({ name: dep, range: depRange, parent: dir });
    }
  }
  return plan;
}

/** `node_modules/<name>` under a package dir ('' is the install root). */
function join2(dir: string, name: string): string {
  return dir === '' ? `node_modules/${name}` : `${dir}/node_modules/${name}`;
}

/** The package dir that owns the node_modules containing `dir`. */
function parentOf(dir: string): string {
  const i = dir.lastIndexOf('/node_modules/');
  return i < 0 ? '' : dir.slice(0, i);
}

/** Throws unless `bytes` match the sha512 entry of an SRI `integrity` string. */
export function verifyIntegrity(bytes: Uint8Array, integrity: string): void {
  const want = integrity
    .split(/\s+/)
    .filter((s) => s.startsWith('sha512-'))
    .map((s) => s.slice('sha512-'.length).split('?')[0]);
  if (want.length === 0) {
    throw new Error(`No sha512 integrity to check (${integrity}).`);
  }
  const got = createHash('sha512').update(bytes).digest('base64');
  if (!want.includes(got)) throw new Error('Tarball integrity mismatch.');
}

/** A unique temp sibling of `target`; the `.tmp` suffix marks it as unfinished. */
export function tmpPathFor(target: string): string {
  return `${target}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`;
}

const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

/**
 * rename() that retries with backoff on EPERM/EBUSY/EACCES: on Windows an
 * antivirus or indexer briefly holding a fresh file makes the first rename
 * fail.
 */
export async function renameWithRetry(
  from: string,
  to: string,
  doRename: (a: string, b: string) => Promise<void> = rename,
  sleep: (ms: number) => Promise<void> = (ms) =>
    new Promise((r) => setTimeout(r, ms)),
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await doRename(from, to);
      return;
    } catch (e) {
      const code =
        e && typeof e === 'object' && 'code' in e ? String(e.code) : '';
      if (attempt >= 5 || !RETRY_CODES.has(code)) throw e;
      await sleep(50 * 2 ** attempt);
    }
  }
}

/** Temp folders being written by this process right now; cleanup skips them. */
export const activeTmps = new Set<string>();

const POOL = 8;

/**
 * Downloads, verifies and extracts `plan` into a temp folder, writes
 * `.installed.json` last, then renames the folder to `target`. On any failure
 * the temp folder is removed and nothing appears at `target`.
 */
export async function installTree(
  plan: PlannedPackage[],
  target: string,
  deps: RegistryDeps,
): Promise<void> {
  const tmp = tmpPathFor(target);
  activeTmps.add(tmp);
  try {
    await mkdir(tmp, { recursive: true });
    let i = 0;
    const stop = { failed: false };
    const worker = async (): Promise<void> => {
      while (!stop.failed && i < plan.length) {
        const pkg = plan[i++];
        const bytes = await deps.fetchBytes(pkg.tarball);
        verifyIntegrity(bytes, pkg.integrity);
        const cwd = resolve(tmp, ...pkg.dir.split('/'));
        const rel = relative(resolve(tmp), cwd);
        if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
          throw new Error(`Package dir ${pkg.dir} is outside the install.`);
        }
        await mkdir(cwd, { recursive: true });
        await pipeline(
          Readable.from([Buffer.from(bytes)]),
          extract({
            cwd,
            strip: 1,
            // Plain files and folders only: no links out of the install.
            filter: (_path, entry) =>
              'type' in entry
                ? entry.type === 'File' ||
                  entry.type === 'OldFile' ||
                  entry.type === 'Directory'
                : true,
          }),
        );
      }
    };
    // Wait for every worker to stop before cleanup, or a late extract could
    // recreate the temp folder after it was removed.
    const results = await Promise.allSettled(
      Array.from({ length: Math.min(POOL, plan.length) }, () =>
        worker().catch((e: unknown) => {
          stop.failed = true;
          throw e;
        }),
      ),
    );
    const bad = results.find((r) => r.status === 'rejected');
    if (bad) throw bad.reason;
    await writeFile(
      join(tmp, '.installed.json'),
      JSON.stringify({ packages: plan, at: Date.now() }),
    );
    if (existsSync(join(target, '.installed.json'))) {
      // Someone else finished the same version first; keep theirs.
      await rm(tmp, { recursive: true, force: true });
      return;
    }
    await rm(target, { recursive: true, force: true });
    await renameWithRetry(tmp, target);
  } catch (e) {
    await rm(tmp, { recursive: true, force: true });
    throw e;
  } finally {
    activeTmps.delete(tmp);
  }
}

/** Registry access over global fetch (Node 18+ and Electron). */
export function realRegistryDeps(registry = DEFAULT_REGISTRY): RegistryDeps {
  return {
    registry,
    async fetchJson(url) {
      const res = await fetch(url, {
        // The abbreviated packument: versions, deps and dist only.
        headers: { accept: 'application/vnd.npm.install-v1+json' },
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`${res.status} fetching ${url}`);
      const body: unknown = await res.json();
      return body;
    },
    async fetchBytes(url) {
      const res = await fetch(url, { signal: AbortSignal.timeout(300_000) });
      if (!res.ok) throw new Error(`${res.status} fetching ${url}`);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}
