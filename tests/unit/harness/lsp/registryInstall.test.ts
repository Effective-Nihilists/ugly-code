import { existsSync } from 'node:fs';
import { lstat, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  installTree,
  isValidPackageName,
  renameWithRetry,
  resolveTree,
  verifyIntegrity,
} from '../../../../client/harness/lsp/registryInstall';
import { fakeRegistry, rawTar, sha512 } from './fakeRegistry';

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    out.push(full);
    if (e.isDirectory()) out.push(...(await walk(full)));
  }
  return out;
}

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'lsp-reg-'));
});
afterEach(async () => {
  await rm(tmp, { recursive: true, force: true });
});

const byDir = (plan: { dir: string; version: string }[]) =>
  Object.fromEntries(plan.map((p) => [p.dir, p.version]));

describe('resolveTree', () => {
  it('hoists, and nests a conflicting version under its dependent', async () => {
    const reg = await fakeRegistry({
      a: { '1.0.0': { dependencies: { b: '^1.0.0', c: '^1.0.0' } } },
      b: { '1.2.0': {}, '2.1.0': {}, '2.2.0-beta.1': {} },
      c: { '1.0.0': { dependencies: { b: '^2.0.0' } } },
    });
    const plan = await resolveTree([{ name: 'a', range: '^1' }], reg.deps);
    expect(byDir(plan)).toEqual({
      'node_modules/a': '1.0.0',
      'node_modules/b': '1.2.0',
      'node_modules/c': '1.0.0',
      'node_modules/c/node_modules/b': '2.1.0',
    });
    const a = plan.find((p) => p.name === 'a');
    expect(a?.tarball).toContain('a-1.0.0.tgz');
    expect(a?.integrity).toMatch(/^sha512-/);
  });

  it('reuses a satisfying package instead of installing it twice', async () => {
    const reg = await fakeRegistry({
      a: { '1.0.0': { dependencies: { b: '^1.0.0', c: '^1.0.0' } } },
      b: { '1.0.0': { dependencies: { a: '^1.0.0' } } },
      c: { '1.0.0': { dependencies: { b: '^1.0.0' } } },
    });
    const plan = await resolveTree([{ name: 'a', range: '^1' }], reg.deps);
    expect(Object.keys(byDir(plan)).sort()).toEqual([
      'node_modules/a',
      'node_modules/b',
      'node_modules/c',
    ]);
  });

  it('skips optional and peer dependencies, even when also listed as dependencies', async () => {
    const reg = await fakeRegistry({
      a: {
        '1.0.0': {
          dependencies: { fsevents: '~2.3.3' },
          optionalDependencies: { fsevents: '~2.3.3', opt: '^1' },
          peerDependencies: { peer: '^1' },
        },
      },
    });
    const plan = await resolveTree([{ name: 'a', range: '^1' }], reg.deps);
    expect(byDir(plan)).toEqual({ 'node_modules/a': '1.0.0' });
    expect(reg.fetches.some((u) => /fsevents|opt|peer/.test(u))).toBe(false);
  });

  it('fetches scoped packages with an encoded slash', async () => {
    const reg = await fakeRegistry({
      '@s/x': { '1.0.0': {} },
    });
    const plan = await resolveTree([{ name: '@s/x', range: '^1' }], reg.deps);
    expect(byDir(plan)).toEqual({ 'node_modules/@s/x': '1.0.0' });
    expect(reg.fetches[0]).toBe('https://fake.registry/%40s%2Fx');
  });

  it('rejects dependency names outside npm rules', async () => {
    for (const bad of ['../evil', 'a/../../b', '@s/..', 'UPPER', 'a\\b']) {
      const reg = await fakeRegistry({
        a: { '1.0.0': { dependencies: { [bad]: '^1' } } },
      });
      await expect(
        resolveTree([{ name: 'a', range: '^1' }], reg.deps),
      ).rejects.toThrow(/Invalid package name/);
      expect(reg.fetches).toHaveLength(1);
    }
    await expect(
      resolveTree([{ name: '../x', range: '^1' }], {
        fetchJson: () => Promise.reject(new Error('unused')),
        fetchBytes: () => Promise.reject(new Error('unused')),
      }),
    ).rejects.toThrow(/Invalid package name/);
  });

  it('accepts real npm names', () => {
    for (const ok of [
      'a',
      'vscode-langservers-extracted',
      '@vscode/l10n',
      'core-js',
      'lodash.merge',
      '~x',
    ]) {
      expect(isValidPackageName(ok)).toBe(true);
    }
  });

  it('throws when no stable version satisfies the range', async () => {
    const reg = await fakeRegistry({ a: { '2.0.0': {} } });
    await expect(
      resolveTree([{ name: 'a', range: '^1' }], reg.deps),
    ).rejects.toThrow(/a@\^1/);
  });

  it('rejects a packument that does not parse', async () => {
    await expect(
      resolveTree([{ name: 'a', range: '^1' }], {
        fetchJson: () => Promise.resolve({ nope: true }),
        fetchBytes: () => Promise.reject(new Error('unused')),
      }),
    ).rejects.toThrow(/packument/i);
  });
});

describe('verifyIntegrity', () => {
  it('accepts a matching sha512 and rejects anything else', () => {
    const b = new TextEncoder().encode('hello');
    expect(() => verifyIntegrity(b, sha512(b))).not.toThrow();
    expect(() => verifyIntegrity(b, `sha1-abc ${sha512(b)}`)).not.toThrow();
    expect(() => verifyIntegrity(b, sha512(new Uint8Array([1])))).toThrow(
      /integrity/i,
    );
    expect(() => verifyIntegrity(b, 'sha1-abc')).toThrow(/sha512/);
  });
});

describe('installTree', () => {
  it('extracts every package into its dir and writes .installed.json', async () => {
    const reg = await fakeRegistry({
      a: {
        '1.0.0': {
          dependencies: { b: '^1' },
          files: { 'lib/cli.mjs': 'console.log(1)' },
        },
      },
      b: { '1.0.0': {} },
    });
    const plan = await resolveTree([{ name: 'a', range: '^1' }], reg.deps);
    const target = join(tmp, '1.0.0');
    await installTree(plan, target, reg.deps);
    const pkg = JSON.parse(
      await readFile(join(target, 'node_modules/a/package.json'), 'utf8'),
    ) as { name: string };
    expect(pkg.name).toBe('a');
    expect(existsSync(join(target, 'node_modules/a/lib/cli.mjs'))).toBe(true);
    expect(existsSync(join(target, 'node_modules/b/package.json'))).toBe(true);
    const meta = JSON.parse(
      await readFile(join(target, '.installed.json'), 'utf8'),
    ) as { packages: unknown[]; at: number };
    expect(meta.packages).toHaveLength(2);
    expect(typeof meta.at).toBe('number');
    expect(await readdir(tmp)).toEqual(['1.0.0']);
  });

  it('extracts nothing outside the package dir from a hostile tarball', async () => {
    const raw = rawTar([
      { path: 'package/package.json', type: 'File', body: '{"name":"a"}' },
      { path: 'package/../../../evil.txt', type: 'File', body: 'x' },
      { path: 'package/../escape/evil2.txt', type: 'File', body: 'x' },
      { path: 'package/link', type: 'SymbolicLink', linkpath: '../../../../' },
      { path: 'package/hard', type: 'Link', linkpath: '/etc/hosts' },
      // A link that stays inside: tar would make it, our filter does not.
      { path: 'package/inner', type: 'SymbolicLink', linkpath: 'package.json' },
      { path: 'package/link/through.txt', type: 'File', body: 'x' },
    ]);
    const reg = await fakeRegistry({ a: { '1.0.0': { raw } } });
    const plan = await resolveTree([{ name: 'a', range: '^1' }], reg.deps);
    const root = join(tmp, 'home', 'lsp');
    const target = join(root, '1.0.0');
    await installTree(plan, target, reg.deps);
    const all = (await walk(tmp)).map((p) => p.slice(tmp.length + 1)).sort();
    const pkg = join('home', 'lsp', '1.0.0', 'node_modules', 'a');
    for (const p of all) {
      expect(
        p === join('home') ||
          p === join('home', 'lsp') ||
          p === join('home', 'lsp', '1.0.0') ||
          p === join('home', 'lsp', '1.0.0', '.installed.json') ||
          p === join('home', 'lsp', '1.0.0', 'node_modules') ||
          p === pkg ||
          p.startsWith(pkg + '/'),
      ).toBe(true);
    }
    expect(all.some((p) => p.includes('evil'))).toBe(false);
    expect(existsSync(join(target, 'node_modules/a/package.json'))).toBe(true);
    expect(existsSync(join(target, 'node_modules/a/hard'))).toBe(false);
    const linkStat = await lstat(join(target, 'node_modules/a/link')).catch(
      () => null,
    );
    expect(linkStat?.isSymbolicLink() ?? false).toBe(false);
    expect(existsSync(join(target, 'node_modules/a/inner'))).toBe(false);
  });

  it('throws on an integrity mismatch and leaves neither target nor tmp', async () => {
    const reg = await fakeRegistry({
      a: { '1.0.0': { dependencies: { b: '^1' } } },
      b: { '1.0.0': {} },
    });
    const plan = await resolveTree([{ name: 'a', range: '^1' }], reg.deps);
    reg.corrupt('b', '1.0.0');
    const target = join(tmp, '1.0.0');
    await expect(installTree(plan, target, reg.deps)).rejects.toThrow(
      /integrity/i,
    );
    expect(await readdir(tmp)).toEqual([]);
  });
});

describe('renameWithRetry', () => {
  const err = (code: string) => Object.assign(new Error(code), { code });

  it('retries EPERM/EBUSY/EACCES with backoff, then succeeds', async () => {
    const codes = ['EPERM', 'EBUSY', 'EACCES'];
    const waits: number[] = [];
    let calls = 0;
    await renameWithRetry(
      'a',
      'b',
      () => {
        const c = codes[calls++];
        return c ? Promise.reject(err(c)) : Promise.resolve();
      },
      (ms) => {
        waits.push(ms);
        return Promise.resolve();
      },
    );
    expect(calls).toBe(4);
    expect(waits).toEqual([50, 100, 200]);
  });

  it('gives up after a few tries and does not retry other errors', async () => {
    let calls = 0;
    const sleep = () => Promise.resolve();
    await expect(
      renameWithRetry(
        'a',
        'b',
        () => (calls++, Promise.reject(err('EBUSY'))),
        sleep,
      ),
    ).rejects.toThrow('EBUSY');
    expect(calls).toBe(6);
    calls = 0;
    await expect(
      renameWithRetry(
        'a',
        'b',
        () => (calls++, Promise.reject(err('ENOENT'))),
        sleep,
      ),
    ).rejects.toThrow('ENOENT');
    expect(calls).toBe(1);
  });
});
