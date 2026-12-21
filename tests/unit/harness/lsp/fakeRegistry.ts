// In-memory npm registry for the installer tests. Tarballs are real gzipped
// tars built with `tar.create`; integrity is computed here, not hard-coded.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { create, Header } from 'tar';
import type { RegistryDeps } from '../../../../client/harness/lsp/registryInstall';

export interface FakeVersion {
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  /** Extra files inside the package, path relative to the package root. */
  files?: Record<string, string>;
  /** Use these tarball bytes as published (for hostile-archive tests). */
  raw?: Uint8Array;
}

export interface FakeRegistry {
  deps: RegistryDeps;
  /** Count of every fetch, by URL. */
  fetches: string[];
  /** Replace a tarball's bytes after integrity was computed. */
  corrupt(name: string, version: string): void;
}

const REG = 'https://fake.registry';

async function tarball(
  name: string,
  version: string,
  v: FakeVersion,
): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), 'fake-pkg-'));
  try {
    const root = join(dir, 'package');
    await mkdir(root, { recursive: true });
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({ name, version, dependencies: v.dependencies ?? {} }),
    );
    for (const [rel, body] of Object.entries(v.files ?? {})) {
      const abs = join(root, rel);
      await mkdir(join(abs, '..'), { recursive: true });
      await writeFile(abs, body);
    }
    const chunks: Buffer[] = [];
    const stream = create({ gzip: true, cwd: dir }, ['package']);
    for await (const c of stream) chunks.push(Buffer.from(c as Buffer));
    return new Uint8Array(Buffer.concat(chunks));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export const sha512 = (b: Uint8Array): string =>
  `sha512-${createHash('sha512').update(b).digest('base64')}`;

export async function fakeRegistry(
  pkgs: Record<string, Record<string, FakeVersion>>,
): Promise<FakeRegistry> {
  const bytes = new Map<string, Uint8Array>();
  const packuments = new Map<string, unknown>();
  for (const [name, versions] of Object.entries(pkgs)) {
    const out: Record<string, unknown> = {};
    for (const [version, v] of Object.entries(versions)) {
      const url = `${REG}/${name}/-/${name}-${version}.tgz`;
      const b = v.raw ?? (await tarball(name, version, v));
      bytes.set(url, b);
      out[version] = {
        name,
        version,
        dependencies: v.dependencies,
        optionalDependencies: v.optionalDependencies,
        peerDependencies: v.peerDependencies,
        dist: { tarball: url, integrity: sha512(b) },
      };
    }
    packuments.set(`${REG}/${encodeURIComponent(name)}`, {
      name,
      versions: out,
    });
  }
  const fetches: string[] = [];
  return {
    fetches,
    corrupt(name, version) {
      const url = `${REG}/${name}/-/${name}-${version}.tgz`;
      const b = bytes.get(url);
      if (!b) throw new Error(`no ${url}`);
      const c = new Uint8Array(b);
      c[c.length - 1] ^= 0xff;
      bytes.set(url, c);
    },
    deps: {
      registry: REG,
      fetchJson(url) {
        fetches.push(url);
        const p = packuments.get(url);
        return p ? Promise.resolve(p) : Promise.reject(new Error(`404 ${url}`));
      },
      fetchBytes(url) {
        fetches.push(url);
        const b = bytes.get(url);
        return b ? Promise.resolve(b) : Promise.reject(new Error(`404 ${url}`));
      },
    },
  };
}

export interface RawEntry {
  path: string;
  type: 'File' | 'Directory' | 'SymbolicLink' | 'Link';
  body?: string;
  linkpath?: string;
}

/** A plain (ungzipped) tar written header by header, so paths are unchecked. */
export function rawTar(entries: RawEntry[]): Uint8Array {
  const blocks: Buffer[] = [];
  for (const e of entries) {
    const body = Buffer.from(e.body ?? '');
    const h = new Header({
      path: e.path,
      type: e.type,
      linkpath: e.linkpath,
      mode: e.type === 'Directory' ? 0o755 : 0o644,
      size: e.type === 'File' ? body.length : 0,
      mtime: new Date(0),
    });
    const hb = Buffer.alloc(512);
    h.encode(hb);
    blocks.push(hb);
    if (e.type === 'File' && body.length > 0) {
      blocks.push(body, Buffer.alloc((512 - (body.length % 512)) % 512));
    }
  }
  blocks.push(Buffer.alloc(1024));
  return new Uint8Array(Buffer.concat(blocks));
}
