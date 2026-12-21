import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  installTree,
  resolveTree,
  verifyIntegrity,
} from '../../../../client/harness/lsp/registryInstall';
import { fakeRegistry, sha512 } from './fakeRegistry';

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
