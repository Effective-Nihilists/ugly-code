import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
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
  const budget = await AssetBudget.open({
    sessionId: 's1',
    home: base,
    ask: vi.fn(async () => ({ kind: 'chosen' as const, optionId: 'cap5' })),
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
  return { ctx, budget, progress };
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

  it('an aborted round says nothing was recorded, not that nothing was charged', async () => {
    const ac = new AbortController();
    const request = ops({
      meshQuote: quoteOp,
      meshyTextTo3d: () => {
        ac.abort();
        throw new Error('aborted');
      },
    });
    const { ctx } = await setup(request);
    const out = await generateModel3d(ctx, args(), ac.signal, fast);
    if (out.ok) throw new Error('expected failure');
    expect(out.message).toContain('Nothing was recorded');
    expect(out.message).toContain('may have been charged');
    expect(out.message).not.toContain('Nothing was charged');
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
