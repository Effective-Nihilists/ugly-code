import { existsSync, readdirSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AssetBudget } from '../../../client/harness/assetTools/budget';
import {
  BLENDER_CANDIDATES,
  BLENDER_MISSING,
  BlenderArgs,
  blenderRun,
  findBlender,
  runBlenderProcess,
  type BlenderRun,
  type BlenderRunner,
} from '../../../client/harness/assetTools/blender';
import { nodeAssetFs } from '../../../client/harness/assetTools/nodeFs';
import type { AssetToolContext } from '../../../client/harness/assetTools/outcome';
import { createAssetServer } from '../../../client/harness/assetTools/server';
import { z } from 'zod';

let base: string;
let repo: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'blender-test-')));
  repo = join(base, 'repo');
  await mkdir(repo);
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const sig = () => new AbortController().signal;
const bargs = (o: object) =>
  z.object(BlenderArgs).parse({ script: 'print(1)', ...o });

interface Call {
  bin: string;
  argv: string[];
  cwd: string;
  timeoutMs: number;
  script: string;
}
function fake(
  result: Partial<BlenderRun> = {},
  found: string | null = '/b/blender',
): BlenderRunner & { calls: Call[] } {
  const calls: Call[] = [];
  return {
    calls,
    find: async () => found,
    run: async (bin, argv, o) => {
      const script = argv[argv.indexOf('--python') + 1] ?? '';
      calls.push({
        bin,
        argv,
        cwd: o.cwd,
        timeoutMs: o.timeoutMs,
        script: await readFile(script, 'utf8'),
      });
      return {
        code: 0,
        output: 'out',
        timedOut: false,
        aborted: false,
        ...result,
      };
    },
  };
}

async function setup(blender?: BlenderRunner) {
  const budget = await AssetBudget.open({
    sessionId: 's1',
    home: base,
    ask: async () => ({ kind: 'chosen', optionId: 'cap5' }),
    publish: () => undefined,
    now: () => 1000,
    newId: () => 'id',
  });
  const fs = nodeAssetFs();
  const order: string[] = [];
  const ctx: AssetToolContext = {
    cwd: repo,
    budget,
    request: async () => ({}),
    fetchBytes: async () => new Uint8Array(),
    writeFile: fs.writeFile,
    target: { exists: fs.exists, realpath: fs.realpath, mkdirp: fs.mkdirp },
    beforeWrite: async () => {
      order.push('beforeWrite');
    },
    progress: () => undefined,
    readFile: fs.readFile,
    ...(blender !== undefined ? { blender } : {}),
  };
  return { ctx, order };
}

const tmpScripts = () =>
  readdirSync(tmpdir()).filter((n) => n.startsWith('ugly-code-blender-'));

describe('findBlender', () => {
  it('finds the app bundle first, then PATH', async () => {
    const bundle = BLENDER_CANDIDATES[0] ?? '';
    expect(
      await findBlender(
        async () => true,
        async () => '/usr/bin/blender',
      ),
    ).toBe(bundle);
    expect(
      await findBlender(
        async () => false,
        async (n) => (n === 'blender' ? '/usr/bin/blender' : null),
      ),
    ).toBe('/usr/bin/blender');
    expect(
      await findBlender(
        async () => false,
        async () => null,
      ),
    ).toBeNull();
  });
});

describe('blenderRun', () => {
  it('missing Blender returns BLENDER_MISSING (no runner, or none found)', async () => {
    const none = await setup();
    expect(await blenderRun(none.ctx, bargs({}), sig())).toEqual({
      ok: false,
      message: BLENDER_MISSING,
    });
    const absent = await setup(fake({}, null));
    expect(await blenderRun(absent.ctx, bargs({}), sig())).toEqual({
      ok: false,
      message: BLENDER_MISSING,
    });
  });

  it('argv is -b file --factory-startup --python script, run in the project, script on disk only while running', async () => {
    await writeFile(join(repo, 'm.blend'), 'x');
    const f = fake();
    const { ctx } = await setup(f);
    const r = await blenderRun(
      ctx,
      bargs({ file: 'm.blend', script: 'import bpy\nprint("hi")' }),
      sig(),
    );
    expect(r).toEqual({ ok: true, output: 'out' });
    const c = f.calls[0];
    expect(c?.bin).toBe('/b/blender');
    expect(c?.argv.slice(0, 3)).toEqual([
      '-b',
      join(repo, 'm.blend'),
      '--factory-startup',
    ]);
    expect(c?.argv.at(-2)).toBe('--python');
    expect(c?.argv).toContain('--python-exit-code');
    expect(c?.cwd).toBe(repo);
    expect(c?.timeoutMs).toBe(300_000);
    expect(c?.script).toBe('import bpy\nprint("hi")');
    expect(existsSync(c?.argv.at(-1) ?? '')).toBe(false);
    expect(tmpScripts()).toEqual([]);
  });

  it('without a file the argv starts -b --factory-startup', async () => {
    const f = fake();
    const { ctx } = await setup(f);
    await blenderRun(ctx, bargs({ timeoutSeconds: 20 }), sig());
    expect(f.calls[0]?.argv.slice(0, 2)).toEqual(['-b', '--factory-startup']);
    expect(f.calls[0]?.timeoutMs).toBe(20_000);
  });

  it('takes the turn snapshot before Blender starts', async () => {
    const order: string[] = [];
    const f = fake();
    const inner = f.run.bind(f);
    f.run = async (...a) => {
      order.push('run');
      return inner(...a);
    };
    const { ctx } = await setup(f);
    const c: AssetToolContext = {
      ...ctx,
      beforeWrite: async () => {
        order.push('beforeWrite');
      },
    };
    await blenderRun(c, bargs({}), sig());
    expect(order).toEqual(['beforeWrite', 'run']);
  });

  it('a file outside the repo is refused and Blender never starts', async () => {
    await writeFile(join(base, 'o.blend'), 'x');
    const f = fake();
    const { ctx } = await setup(f);
    expect(
      await blenderRun(ctx, bargs({ file: '../o.blend' }), sig()),
    ).toMatchObject({
      ok: false,
    });
    expect(
      await blenderRun(ctx, bargs({ file: 'missing.blend' }), sig()),
    ).toMatchObject({ ok: false });
    expect(f.calls).toHaveLength(0);
  });

  it('timeout kills the process and says so', async () => {
    const { ctx } = await setup(
      fake({ timedOut: true, code: 1, output: 'partial' }),
    );
    const r = await blenderRun(ctx, bargs({ timeoutSeconds: 10 }), sig());
    expect(r).toMatchObject({ ok: false });
    expect(r.ok ? '' : r.message).toMatch(
      /killed after 10 seconds \(timeout\)/,
    );
    expect(r.ok ? '' : r.message).toContain('partial');
    expect(tmpScripts()).toEqual([]);
  });

  it('abort kills the process and says so; an already-stopped turn never starts it', async () => {
    const { ctx } = await setup(fake({ aborted: true, code: 1 }));
    const r = await blenderRun(ctx, bargs({}), sig());
    expect(r.ok ? '' : r.message).toMatch(
      /killed because the turn was stopped/,
    );
    const f = fake();
    const s = await setup(f);
    const ac = new AbortController();
    ac.abort();
    expect(await blenderRun(s.ctx, bargs({}), ac.signal)).toMatchObject({
      ok: false,
    });
    expect(f.calls).toHaveLength(0);
  });

  it('a non-zero exit reports the end of the output', async () => {
    const { ctx } = await setup(
      fake({ code: 1, output: 'Traceback ... NameError' }),
    );
    const r = await blenderRun(ctx, bargs({}), sig());
    expect(r.ok ? '' : r.message).toMatch(/failed \(exit 1\)[\s\S]*NameError/);
  });
});

describe('runBlenderProcess (real process)', () => {
  const node = process.execPath;
  it('keeps the last 8000 chars of stdout and stderr and the exit code', async () => {
    const r = await runBlenderProcess(
      node,
      [
        '-e',
        'process.stdout.write("a".repeat(20000));process.stderr.write("END");process.exit(3)',
      ],
      { cwd: base, timeoutMs: 20_000, signal: sig() },
    );
    expect(r.code).toBe(3);
    expect(r.output).toHaveLength(8000);
    expect(r.output.endsWith('END')).toBe(true);
  });
  it('kills on timeout', async () => {
    const r = await runBlenderProcess(
      node,
      ['-e', 'setInterval(()=>{},1000)'],
      {
        cwd: base,
        timeoutMs: 200,
        signal: sig(),
      },
    );
    expect(r.timedOut).toBe(true);
    expect(r.code).not.toBe(0);
  });
  it('kills on abort', async () => {
    const ac = new AbortController();
    const p = runBlenderProcess(node, ['-e', 'setInterval(()=>{},1000)'], {
      cwd: base,
      timeoutMs: 20_000,
      signal: ac.signal,
    });
    setTimeout(() => ac.abort(), 100);
    const r = await p;
    expect(r.aborted).toBe(true);
    expect(r.code).not.toBe(0);
  });
  it('a missing binary resolves non-zero instead of throwing', async () => {
    const r = await runBlenderProcess(join(base, 'nope'), [], {
      cwd: base,
      timeoutMs: 1000,
      signal: sig(),
    });
    expect(r.code).not.toBe(0);
  });
});

describe('server registration', () => {
  it('blender_run is registered but never allowed by rule', async () => {
    const { ctx } = await setup();
    const { toolNames, allowedTools } = createAssetServer(ctx);
    expect(toolNames).toContain('blender_run');
    expect(allowedTools).not.toContain('mcp__ugly_assets__blender_run');
  });
});
