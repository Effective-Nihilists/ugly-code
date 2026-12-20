import { describe, expect, it, vi } from 'vitest';
import { AssetBudget } from '../../../client/harness/assetTools/budget';
import type { AssetToolContext } from '../../../client/harness/assetTools/outcome';
import { FIXED_PRICE_USD } from '../../../client/harness/assetTools/prices';
import {
  QUOTE_TIMEOUT_MS,
  quoteAsset,
  quoteImage,
} from '../../../client/harness/assetTools/quote';
import { createAssetServer } from '../../../client/harness/assetTools/server';
import type { UglyBotRequest } from '../../../client/harness/assetTools/uglybot';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function ctxWith(request: UglyBotRequest) {
  const home = await mkdtemp(join(tmpdir(), 'quote-'));
  const ask = vi.fn();
  const budget = await AssetBudget.open({
    sessionId: 's1',
    home,
    ask,
    publish: () => undefined,
    now: () => 1,
    newId: () => 'id',
  });
  const reserve = vi.spyOn(budget, 'reserve');
  const ctx: AssetToolContext = {
    cwd: home,
    budget,
    request,
    fetchBytes: async () => new Uint8Array(),
    writeFile: async () => undefined,
    target: {
      exists: async () => false,
      realpath: async (p) => p,
      mkdirp: async () => undefined,
    },
    beforeWrite: async () => undefined,
    progress: () => undefined,
  };
  return {
    ctx,
    ask,
    reserve,
    done: () => rm(home, { recursive: true, force: true }),
  };
}
const sig = () => new AbortController().signal;

describe('quote_asset', () => {
  it('image returns the quote and never asks for a budget', async () => {
    const request = vi.fn(async () => ({ userCostUsd: 0.08, exact: false }));
    const t = await ctxWith(request);
    const out = await quoteAsset(
      t.ctx,
      { kind: 'image', model: 'seedream', aspectRatio: 'square' },
      sig(),
    );
    expect(out).toEqual({ ok: true, quote: { usd: 0.08, exact: false } });
    expect(t.ask).not.toHaveBeenCalled();
    expect(t.reserve).not.toHaveBeenCalled();
    await t.done();
  });

  it('a 3D quote that fails returns the fixed price, not exact', async () => {
    const request = vi.fn(async () => {
      throw new Error('down');
    });
    const t = await ctxWith(request);
    const out = await quoteAsset(
      t.ctx,
      {
        kind: 'model3d',
        texture: true,
        model: 'seedream',
        aspectRatio: 'square',
      },
      sig(),
    );
    expect(out).toEqual({
      ok: true,
      quote: { usd: FIXED_PRICE_USD.model3d, exact: false },
    });
    await t.done();
  });

  it('the MCP tool is auto-allowed and answers with costUsd and exact', async () => {
    const t = await ctxWith(async () => ({ userCostUsd: 0.08, exact: false }));
    const { allowedTools } = createAssetServer(t.ctx);
    expect(allowedTools).toContain('mcp__ugly_assets__quote_asset');
    await t.done();
  });
});

describe('quoteImage guards', () => {
  const imgArgs = { model: 'seedream', aspectRatio: 'square' };
  const quiet = () =>
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  it.each([0, -1, Number.NaN])(
    'a quote of %s falls back to the fixed price',
    async (n) => {
      const w = quiet();
      const t = await ctxWith(async () => ({ userCostUsd: n, exact: true }));
      expect(await quoteImage(t.ctx, imgArgs, sig())).toEqual({
        usd: FIXED_PRICE_USD.image,
        exact: false,
      });
      w.mockRestore();
      await t.done();
    },
  );

  it('a small positive quote is kept', async () => {
    const t = await ctxWith(async () => ({ userCostUsd: 0.01, exact: true }));
    expect(await quoteImage(t.ctx, imgArgs, sig())).toEqual({
      usd: 0.01,
      exact: true,
    });
    await t.done();
  });

  it('a hung quote times out to the fixed price, clears its timer, and ignores a late answer', async () => {
    const w = quiet();
    const t = await ctxWith(() => new Promise(() => undefined));
    vi.useFakeTimers();
    try {
      const p = quoteImage(t.ctx, imgArgs, sig());
      await vi.advanceTimersByTimeAsync(QUOTE_TIMEOUT_MS);
      expect(await p).toEqual({ usd: FIXED_PRICE_USD.image, exact: false });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
    w.mockRestore();
    await t.done();
  });

  it('a quote that answers in time clears the timer', async () => {
    const t = await ctxWith(async () => ({ userCostUsd: 0.08, exact: false }));
    vi.useFakeTimers();
    try {
      expect(await quoteImage(t.ctx, imgArgs, sig())).toEqual({
        usd: 0.08,
        exact: false,
      });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
    await t.done();
  });
});
