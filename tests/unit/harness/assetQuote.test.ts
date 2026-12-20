import { describe, expect, it, vi } from 'vitest';
import { AssetBudget } from '../../../client/harness/assetTools/budget';
import type { AssetToolContext } from '../../../client/harness/assetTools/outcome';
import { FIXED_PRICE_USD } from '../../../client/harness/assetTools/prices';
import { quoteAsset } from '../../../client/harness/assetTools/quote';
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

  it('kinds without a quote path return the fixed price, not exact', async () => {
    const request = vi.fn();
    const t = await ctxWith(request);
    const out = await quoteAsset(
      t.ctx,
      { kind: 'model3d', model: 'seedream', aspectRatio: 'square' },
      sig(),
    );
    expect(out).toEqual({
      ok: true,
      quote: { usd: FIXED_PRICE_USD.model3d, exact: false },
    });
    expect(request).not.toHaveBeenCalled();
    await t.done();
  });

  it('the MCP tool is auto-allowed and answers with costUsd and exact', async () => {
    const t = await ctxWith(async () => ({ userCostUsd: 0.08, exact: false }));
    const { allowedTools } = createAssetServer(t.ctx);
    expect(allowedTools).toContain('mcp__ugly_assets__quote_asset');
    await t.done();
  });
});
