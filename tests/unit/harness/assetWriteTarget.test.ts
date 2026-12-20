import {
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ASSET_DIRS,
  defaultAssetDir,
  resolveWriteTarget,
} from '../../../client/harness/assetTools/writeTarget';
import {
  isEexist,
  nodeAssetFs,
} from '../../../client/harness/assetTools/nodeFs';
import { readFile, readlink } from 'node:fs/promises';

let base: string;
let repo: string;
let outside: string;

beforeEach(async () => {
  // Real path, so /var vs /private/var on macOS does not muddy the expectations.
  base = await realpath(await mkdtemp(join(tmpdir(), 'wt-')));
  repo = join(base, 'repo');
  outside = join(base, 'outside');
  await mkdir(repo);
  await mkdir(outside);
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const exists = (p: string) =>
  lstat(p).then(
    () => true,
    () => false,
  );

function opts(over: { overwrite?: boolean; written?: string[] } = {}) {
  const written = new Set(over.written ?? []);
  return {
    overwrite: over.overwrite ?? false,
    wasWritten: (p: string) => written.has(p),
    exists,
    realpath: (p: string) => realpath(p),
    mkdirp: async (p: string) => {
      await mkdir(p, { recursive: true });
    },
  };
}

describe('asset write target', () => {
  it('ASSET_DIRS lists the asset folders in order', () => {
    expect(ASSET_DIRS).toEqual([
      'client/public/assets',
      'public/assets',
      'src/assets',
      'assets',
      'static',
    ]);
  });

  it('defaultAssetDir is <cwd>/assets when no asset dir exists', async () => {
    expect(await defaultAssetDir(repo, exists)).toBe(`${repo}/assets`);
  });

  it('bare filename goes to the first existing asset dir', async () => {
    await mkdir(join(repo, 'src/assets'), { recursive: true });
    await mkdir(join(repo, 'static'));
    const r = await resolveWriteTarget('logo.png', repo, opts());
    expect(r).toEqual({
      ok: true,
      path: `${repo}/src/assets/logo.png`,
      replace: false,
    });
  });

  it('a bare filename with no asset dir creates <cwd>/assets', async () => {
    const r = await resolveWriteTarget('logo.png', repo, opts());
    expect(r).toEqual({
      ok: true,
      path: `${repo}/assets/logo.png`,
      replace: false,
    });
    expect(existsSync(join(repo, 'assets'))).toBe(true);
  });

  it('a relative path is taken from cwd and its folders are created', async () => {
    const r = await resolveWriteTarget('client/img/a/b.png', repo, opts());
    expect(r).toEqual({
      ok: true,
      path: `${repo}/client/img/a/b.png`,
      replace: false,
    });
    expect(existsSync(join(repo, 'client/img/a'))).toBe(true);
  });

  it('../x.png is refused', async () => {
    const r = await resolveWriteTarget('../x.png', repo, opts());
    expect(r.ok).toBe(false);
    expect(existsSync(join(base, 'x.png'))).toBe(false);
  });

  it('a path that climbs out through a subfolder is refused', async () => {
    const r = await resolveWriteTarget('img/../../x.png', repo, opts());
    expect(r.ok).toBe(false);
  });

  it('an absolute path outside the repo is refused', async () => {
    const r = await resolveWriteTarget(join(outside, 'x.png'), repo, opts());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/outside/);
  });

  it('an absolute path inside the repo is fine', async () => {
    const r = await resolveWriteTarget(join(repo, 'img/x.png'), repo, opts());
    expect(r).toEqual({ ok: true, path: `${repo}/img/x.png`, replace: false });
  });

  it('a folder symlinked outside is refused', async () => {
    await symlink(outside, join(repo, 'linked'));
    const r = await resolveWriteTarget('linked/x.png', repo, opts());
    expect(r.ok).toBe(false);
    // And no folder was created through the link.
    const r2 = await resolveWriteTarget('linked/deep/x.png', repo, opts());
    expect(r2.ok).toBe(false);
    expect(existsSync(join(outside, 'deep'))).toBe(false);
  });

  it('the cwd itself, or a path ending in a slash, is not a file', async () => {
    expect((await resolveWriteTarget(repo, repo, opts())).ok).toBe(false);
    expect((await resolveWriteTarget('img/', repo, opts())).ok).toBe(false);
  });

  it('an existing file gets -2, then -3', async () => {
    await mkdir(join(repo, 'img'));
    await writeFile(join(repo, 'img/x.png'), 'a');
    expect(await resolveWriteTarget('img/x.png', repo, opts())).toEqual({
      ok: true,
      path: `${repo}/img/x-2.png`,
      replace: false,
    });
    await writeFile(join(repo, 'img/x-2.png'), 'b');
    expect(await resolveWriteTarget('img/x.png', repo, opts())).toEqual({
      ok: true,
      path: `${repo}/img/x-3.png`,
      replace: false,
    });
  });

  it('an existing file without an extension gets -2 at the end', async () => {
    await writeFile(join(repo, 'blob'), 'a');
    expect(await resolveWriteTarget(join(repo, 'blob'), repo, opts())).toEqual({
      ok: true,
      path: `${repo}/blob-2`,
      replace: false,
    });
  });

  it('an existing file without overwrite gets -2 even when this session wrote it', async () => {
    const p = join(repo, 'x.png');
    await writeFile(p, 'a');
    expect(await resolveWriteTarget(p, repo, opts({ written: [p] }))).toEqual({
      ok: true,
      path: `${repo}/x-2.png`,
      replace: false,
    });
  });

  it('overwrite on a file this session wrote keeps the name', async () => {
    const p = join(repo, 'x.png');
    await writeFile(p, 'a');
    expect(
      await resolveWriteTarget(
        p,
        repo,
        opts({ overwrite: true, written: [p] }),
      ),
    ).toEqual({ ok: true, path: p, replace: true });
  });

  it('overwrite on a file it did not write gets a new name', async () => {
    const p = join(repo, 'x.png');
    await writeFile(p, 'a');
    expect(
      await resolveWriteTarget(p, repo, opts({ overwrite: true })),
    ).toEqual({ ok: true, path: `${repo}/x-2.png`, replace: false });
  });

  it('a dangling link to a new file outside is never written through', async () => {
    const p = join(repo, 'x.png');
    await symlink(join(outside, 'new.png'), p);
    expect(await resolveWriteTarget(p, repo, opts())).toEqual({
      ok: true,
      path: `${repo}/x-2.png`,
      replace: false,
    });
  });

  it('overwrite never follows a file symlinked outside', async () => {
    await writeFile(join(outside, 'secret.png'), 's');
    const p = join(repo, 'x.png');
    await symlink(join(outside, 'secret.png'), p);
    expect(
      await resolveWriteTarget(
        p,
        repo,
        opts({ overwrite: true, written: [p] }),
      ),
    ).toEqual({ ok: true, path: `${repo}/x-2.png`, replace: false });
  });
});

describe('nodeAssetFs', () => {
  const fs = nodeAssetFs();
  const bytes = new TextEncoder().encode('new');

  it("a 'new' write never replaces an existing file", async () => {
    const p = join(repo, 'x.png');
    await writeFile(p, 'old');
    const e: unknown = await fs
      .writeFile(p, bytes, 'new')
      .catch((x: unknown) => x);
    expect(isEexist(e)).toBe(true);
    expect(await readFile(p, 'utf8')).toBe('old');
  });

  it("a 'new' write never follows a link, even a dangling one", async () => {
    const p = join(repo, 'x.png');
    await symlink(join(outside, 'new.png'), p);
    const e: unknown = await fs
      .writeFile(p, bytes, 'new')
      .catch((x: unknown) => x);
    expect(isEexist(e)).toBe(true);
    expect(existsSync(join(outside, 'new.png'))).toBe(false);
  });

  it("a 'replace' write swaps the file in by rename and does not follow a link made meanwhile", async () => {
    const p = join(repo, 'x.png');
    await writeFile(join(outside, 'secret.png'), 's');
    await symlink(join(outside, 'secret.png'), p);
    await fs.writeFile(p, bytes, 'replace');
    expect(await readFile(join(outside, 'secret.png'), 'utf8')).toBe('s');
    expect(await readFile(p, 'utf8')).toBe('new');
    await expect(readlink(p)).rejects.toThrow();
  });

  it('exists has lstat semantics', async () => {
    const p = join(repo, 'dangling');
    await symlink(join(outside, 'nothing'), p);
    expect(await fs.exists(p)).toBe(true);
    expect(await fs.exists(join(repo, 'nope'))).toBe(false);
  });
});
