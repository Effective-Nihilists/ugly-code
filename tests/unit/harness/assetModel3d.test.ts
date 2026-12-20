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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AssetBudget } from '../../../client/harness/assetTools/budget';
import {
  generateModel3d,
  Model3dArgs,
} from '../../../client/harness/assetTools/generateModel3d';
import { nodeAssetFs } from '../../../client/harness/assetTools/nodeFs';
import type { AssetToolContext } from '../../../client/harness/assetTools/outcome';
import { quoteAsset } from '../../../client/harness/assetTools/quote';
import type { UglyBotRequest } from '../../../client/harness/assetTools/uglybot';
import { fakeApp, fakeMedia, PNG_BYTES } from '../../helpers/assetMedia';

let base: string;
let repo: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'm3d-')));
  repo = join(base, 'repo');
  await mkdir(repo);
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const args = (o: Partial<z.input<z.ZodObject<typeof Model3dArgs>>> = {}) =>
  z
    .object(Model3dArgs)
    .parse({ path: 'models/ship.glb', prompt: 'a ship', ...o });

async function setup(
  request: UglyBotRequest,
  fetchBytes: AssetToolContext['fetchBytes'] = async () =>
    new Uint8Array([1, 2, 3]),
) {
  let n = 0;
  const ask = vi.fn(async () => ({
    kind: 'chosen' as const,
    optionId: 'cap5',
  }));
  const budget = await AssetBudget.open({
    sessionId: 's1',
    home: base,
    ask,
    publish: () => undefined,
    now: () => 1000,
    newId: () => `id${String(++n)}`,
  });
  const fs = nodeAssetFs();
  const progress = vi.fn();
  const ctx: AssetToolContext = {
    cwd: repo,
    budget,
    request,
    fetchBytes,
    writeFile: fs.writeFile,
    target: { exists: fs.exists, realpath: fs.realpath, mkdirp: fs.mkdirp },
    beforeWrite: async () => undefined,
    progress,
  };
  return { ctx, budget, progress, ask };
}
const sig = () => new AbortController().signal;
const fast = {
  pollMs: 1,
  timeoutMs: 2000,
  callTimeoutMs: 500,
  downloadTimeoutMs: 2000,
};
const quoteOp = () => ({ userCostUsd: 0.6, exact: true });

function ops(handlers: Record<string, (i: unknown) => unknown>) {
  return vi.fn(async (op: string, input: unknown) => {
    const h = handlers[op];
    if (!h) throw new Error(`unexpected op ${op}`);
    return h(input);
  });
}
const pending = (extra: Record<string, unknown> = {}) => ({
  taskId: 't1',
  pending: true,
  ...extra,
});
const DELIVERED = {
  taskId: 't1',
  glbUrl: 'https://x.test/m.glb',
  costUsd: 0.6,
};

describe('generate_3d_model', () => {
  it('resumes with previewId then refineId until delivered', async () => {
    const seen: unknown[] = [];
    const replies = [
      pending({ stage: 'preview', progress: 40, previewId: 'p1' }),
      pending({
        stage: 'refine',
        progress: 10,
        previewId: 'p1',
        refineId: 'r1',
      }),
      DELIVERED,
    ];
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: (i) => {
        seen.push(i);
        return replies.shift();
      },
    });
    const { ctx } = await setup(request);
    const out = await generateModel3d(
      ctx,
      args({ artStyle: 'realistic' }),
      sig(),
      fast,
    );
    expect(out.ok).toBe(true);
    expect(seen).toEqual([
      { prompt: 'a ship', artStyle: 'realistic', texture: true },
      {
        prompt: 'a ship',
        artStyle: 'realistic',
        texture: true,
        previewId: 'p1',
      },
      {
        prompt: 'a ship',
        artStyle: 'realistic',
        texture: true,
        previewId: 'p1',
        refineId: 'r1',
      },
    ]);
  });

  it('progress updates the running job and the MCP progress callback', async () => {
    const replies = [
      pending({ stage: 'preview', progress: 40, previewId: 'p1' }),
      DELIVERED,
    ];
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: () => replies.shift(),
    });
    const { ctx, budget, progress } = await setup(request);
    const upd = vi.spyOn(budget, 'jobUpdate');
    await generateModel3d(ctx, args(), sig(), fast);
    expect(upd).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ stage: '3D model: preview', progress: 0.4 }),
    );
    expect(progress).toHaveBeenCalledWith('3D model: preview', 0.4);
  });

  it('delivery settles costUsd and writes .glb', async () => {
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: () => DELIVERED,
    });
    const { ctx, budget } = await setup(request);
    const out = await generateModel3d(
      ctx,
      args({ path: 'models/ship.obj' }),
      sig(),
      fast,
    );
    if (!out.ok) throw new Error(out.message);
    expect(out.path).toBe(join(repo, 'models/ship.glb'));
    expect(out.costUsd).toBe(0.6);
    expect(out.estimated).toBe(false);
    expect([...(await readFile(out.path))]).toEqual([1, 2, 3]);
    expect(budget.view().spentUsd).toBeCloseTo(0.6);
  });

  it('abort while pending releases and stops polling', async () => {
    const ac = new AbortController();
    let calls = 0;
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: () => {
        calls++;
        ac.abort();
        return pending({ stage: 'preview', progress: 5, previewId: 'p1' });
      },
    });
    const { ctx, budget } = await setup(request);
    const out = await generateModel3d(ctx, args(), ac.signal, fast);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toContain('p1');
    expect(calls).toBe(1);
    expect(budget.view().spentUsd).toBe(0);
  });

  it('timeout after delivery records the charge', async () => {
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: () => DELIVERED,
    });
    const { ctx, budget } = await setup(
      request,
      (_url, signal) =>
        new Promise((_res, rej) => {
          signal.addEventListener('abort', () => {
            rej(new Error('download timed out'));
          });
        }),
    );
    const out = await generateModel3d(ctx, args(), sig(), {
      ...fast,
      downloadTimeoutMs: 20,
    });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toContain('charged');
    expect(budget.view().spentUsd).toBeCloseTo(0.6);
  });

  it('job timeout while pending releases and names the task ids', async () => {
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: () =>
        pending({ stage: 'refine', previewId: 'p1', refineId: 'r1' }),
    });
    const { ctx, budget } = await setup(request);
    const out = await generateModel3d(ctx, args(), sig(), {
      ...fast,
      timeoutMs: 40,
      callTimeoutMs: 5,
    });
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.message).toContain('previewId p1');
      expect(out.message).toContain('refineId r1');
    }
    expect(budget.view().spentUsd).toBe(0);
  });

  it('the schema rejects a prompt over 800 characters naming the limit', () => {
    const r = z
      .object(Model3dArgs)
      .safeParse({ path: 'a.glb', prompt: 'x'.repeat(801) });
    expect(r.success).toBe(false);
  });

  it('quote_asset model3d uses meshQuote', async () => {
    const request = ops({
      meshQuote: () => ({ userCostUsd: 0.1, exact: true }),
    });
    const { ctx } = await setup(request);
    const out = await quoteAsset(
      ctx,
      {
        kind: 'model3d',
        texture: false,
        model: 'seedream',
        aspectRatio: 'square',
      },
      sig(),
    );
    expect(request).toHaveBeenCalledWith(
      'meshQuote',
      { op: 'meshyTextTo3d', texture: false },
      expect.anything(),
    );
    expect(out).toEqual({ ok: true, quote: { usd: 0.1, exact: true } });
  });

  it('a round cut by Stop records an estimated charge keyed on the Meshy ids', async () => {
    const ac = new AbortController();
    let round = 0;
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: () => {
        round++;
        if (round === 1)
          return pending({ stage: 'refine', previewId: 'p1', refineId: 'r1' });
        ac.abort();
        throw new Error('aborted');
      },
    });
    const { ctx, budget } = await setup(request);
    const out = await generateModel3d(ctx, args(), ac.signal, fast);
    if (out.ok) throw new Error('expected failure');
    expect(out.message).toContain('may have been charged');
    expect(out.message).toContain('previewId p1');
    expect(out.message).not.toContain('Nothing was charged');
    expect(out.message).not.toMatch(/\u2014/);
    expect(budget.view().entries).toEqual([
      expect.objectContaining({
        kind: 'model3d',
        costUsd: 0.6,
        estimated: true,
        ok: false,
        key: 'meshy:p1',
      }),
    ]);
  });

  it('a resume after an uncertain round replaces its estimate with the real charge', async () => {
    const ac = new AbortController();
    let round = 0;
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: () => {
        round++;
        if (round === 1) return pending({ stage: 'refine', previewId: 'p1' });
        if (round === 2) {
          ac.abort();
          throw new Error('aborted');
        }
        return { ...DELIVERED, previewId: 'p1', refineId: 'r1', costUsd: 0.5 };
      },
    });
    const { ctx, budget } = await setup(request);
    await generateModel3d(ctx, args(), ac.signal, fast);
    expect(budget.view().entries).toHaveLength(1);
    const out = await generateModel3d(
      ctx,
      args({ previewId: 'p1', refineId: 'r1' }),
      sig(),
      fast,
    );
    expect(out.ok).toBe(true);
    const v = budget.view();
    expect(v.entries).toHaveLength(1);
    expect(v.entries[0]).toMatchObject({
      costUsd: 0.5,
      estimated: false,
      ok: true,
      key: 'meshy:p1',
    });
    expect(v.spentUsd).toBeCloseTo(0.5);
  });

  it('resuming a delivery that was already recorded does not add a second entry', async () => {
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: () => ({ ...DELIVERED, previewId: 'p1', refineId: 'r1' }),
    });
    const { ctx, budget } = await setup(request);
    await generateModel3d(ctx, args(), sig(), fast);
    await generateModel3d(
      ctx,
      args({ previewId: 'p1', refineId: 'r1' }),
      sig(),
      fast,
    );
    expect(budget.view().entries).toHaveLength(1);
    expect(budget.view().spentUsd).toBeCloseTo(0.6);
  });

  it('a request ugly.bot refused records nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: () => {
        throw new Error('Insufficient balance');
      },
    });
    const { ctx, budget } = await setup(request);
    const out = await generateModel3d(ctx, args(), sig(), fast);
    warn.mockRestore();
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toContain('Nothing was charged');
    expect(budget.view().entries).toEqual([]);
  });

  it('every round pending keeps "Nothing was charged"', async () => {
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: () => pending({ stage: 'preview', previewId: 'p1' }),
    });
    const { ctx } = await setup(request);
    const out = await generateModel3d(ctx, args(), sig(), {
      ...fast,
      timeoutMs: 40,
      callTimeoutMs: 5,
    });
    if (out.ok) throw new Error('expected failure');
    expect(out.message).toContain('Nothing was charged');
  });

  it('a failing first round with no ids is retried once, not three times', async () => {
    let calls = 0;
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: () => {
        calls++;
        throw new Error('boom');
      },
    });
    const { ctx } = await setup(request);
    const out = await generateModel3d(ctx, args(), sig(), fast);
    expect(out.ok).toBe(false);
    expect(calls).toBe(2);
  });

  it('a failing round that carries ids is retried up to three times', async () => {
    let calls = 0;
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: () => {
        calls++;
        throw new Error('boom');
      },
    });
    const { ctx } = await setup(request);
    await generateModel3d(ctx, args({ previewId: 'p1' }), sig(), fast);
    expect(calls).toBe(3);
  });

  it('does not start a round that could not finish before the deadline', async () => {
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: () => {
        throw new Error('should not be called');
      },
    });
    const { ctx } = await setup(request);
    const out = await generateModel3d(ctx, args(), sig(), {
      ...fast,
      timeoutMs: 100,
      callTimeoutMs: 500,
    });
    expect(out.ok).toBe(false);
    expect(request).not.toHaveBeenCalledWith(
      'meshyTextTo3d',
      expect.anything(),
      expect.anything(),
    );
  });

  it('rejects refineId with texture false', async () => {
    const request = ops({ meshQuote: quoteOp });
    const { ctx } = await setup(request);
    const out = await generateModel3d(
      ctx,
      args({ texture: false, refineId: 'r1' }),
      sig(),
      fast,
    );
    if (out.ok) throw new Error('expected failure');
    expect(out.message).toContain('refineId');
    expect(request).not.toHaveBeenCalled();
  });

  it('Meshy progress 1 is 1%, not 100%', async () => {
    const replies = [pending({ stage: 'preview', progress: 1 }), DELIVERED];
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: () => replies.shift(),
    });
    const { ctx, progress } = await setup(request);
    await generateModel3d(ctx, args(), sig(), fast);
    expect(progress).toHaveBeenCalledWith('3D model: preview', 0.01);
  });
});

describe('generate_3d_model from an image', () => {
  async function imageSetup(request: UglyBotRequest) {
    await mkdir(join(repo, 'art'), { recursive: true });
    await writeFile(join(repo, 'art/ship.png'), PNG_BYTES);
    const s = await setup(request);
    const app = fakeApp();
    const media = fakeMedia();
    const ctx: AssetToolContext = {
      ...s.ctx,
      app,
      media,
      readFile: nodeAssetFs().readFile,
    };
    return { ...s, ctx, app };
  }
  const imgArgs = (o: Partial<z.input<z.ZodObject<typeof Model3dArgs>>> = {}) =>
    z
      .object(Model3dArgs)
      .parse({ path: 'models/ship.glb', image: 'art/ship.png', ...o });

  it('an image task cut by Stop is keyed on its taskId', async () => {
    const ac = new AbortController();
    let round = 0;
    const request = ops({
      meshQuote: quoteOp,
      meshyImageTo3d: () => {
        round++;
        if (round === 1) return pending({ taskId: 't9' });
        ac.abort();
        throw new Error('aborted');
      },
    });
    const { ctx, budget } = await imageSetup(request);
    const out = await generateModel3d(ctx, imgArgs(), ac.signal, fast);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.message).toContain('taskId t9');
    expect(budget.view().entries).toEqual([
      expect.objectContaining({ estimated: true, key: 'meshy:t9' }),
    ]);
  });

  it('image-to-3D resumes on taskId', async () => {
    const seen: unknown[] = [];
    const quotes: unknown[] = [];
    const replies = [
      { taskId: 'i1', pending: true, stage: 'image-to-3d IN_PROGRESS' },
      { taskId: 'i1', pending: true, progress: 50 },
      { taskId: 'i1', glbUrl: 'https://x.test/m.glb', costUsd: 0.2 },
    ];
    const request = ops({
      meshQuote: (i) => {
        quotes.push(i);
        return { userCostUsd: 0.2, exact: true };
      },
      meshyImageTo3d: (i) => {
        seen.push(i);
        return replies.shift();
      },
    });
    const { ctx, app, budget } = await imageSetup(request);
    const out = await generateModel3d(ctx, imgArgs(), sig(), fast);
    expect(out).toMatchObject({
      ok: true,
      path: `${repo}/models/ship.glb`,
      costUsd: 0.2,
      provider: 'ugly.bot meshy image-to-3d',
    });
    expect(quotes).toEqual([{ op: 'meshyImageTo3d' }]);
    const url = 'https://cdn.test/temp/u1/1-ref.png';
    expect(seen).toEqual([
      { imageUrl: url },
      { imageUrl: url, taskId: 'i1' },
      { imageUrl: url, taskId: 'i1' },
    ]);
    expect(app.uploads).toHaveLength(1);
    expect(budget.view().spentUsd).toBeCloseTo(0.2);
  });

  it('a timed-out image task names its taskId to resume, and a resume sends it', async () => {
    const request = ops({
      meshQuote: () => ({ userCostUsd: 0.2, exact: true }),
      meshyImageTo3d: () => ({ taskId: 'i9', pending: true }),
    });
    const { ctx } = await imageSetup(request);
    const out = await generateModel3d(ctx, imgArgs(), sig(), {
      ...fast,
      timeoutMs: 600,
    });
    if (out.ok) throw new Error('expected failure');
    expect(out.message).toContain('taskId i9');
    expect(out.message).toContain('same image');

    const seen: unknown[] = [];
    const again = ops({
      meshQuote: () => ({ userCostUsd: 0.2, exact: true }),
      meshyImageTo3d: (i) => {
        seen.push(i);
        return { taskId: 'i9', glbUrl: 'https://x.test/m.glb', costUsd: 0.2 };
      },
    });
    const s2 = await imageSetup(again);
    const done = await generateModel3d(
      s2.ctx,
      imgArgs({ taskId: 'i9' }),
      sig(),
      fast,
    );
    expect(done.ok).toBe(true);
    expect(seen[0]).toMatchObject({ taskId: 'i9' });
  });

  it('prompt and image together are rejected', async () => {
    const request = ops({});
    const { ctx, app, ask } = await imageSetup(request);
    for (const a of [
      imgArgs({ prompt: 'a ship' }),
      z.object(Model3dArgs).parse({ path: 'models/ship.glb' }),
      imgArgs({ previewId: 'p1' }),
      imgArgs({ texture: false }),
      args({ taskId: 't1' }),
    ]) {
      const out = await generateModel3d(ctx, a, sig(), fast);
      expect(out.ok).toBe(false);
    }
    expect(request).not.toHaveBeenCalled();
    expect(app.uploads).toEqual([]);
    expect(ask).not.toHaveBeenCalled();
  });
});
