import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SoundAssetRecipeSchema } from 'ugly-app/shared';
import { z } from 'zod';
import { AssetBudget } from '../../../client/harness/assetTools/budget';
import {
  generateSound,
  SOUND_CANCEL_TIMEOUT_MS,
  SOUND_STATUS_TIMEOUT_MS,
  MusicArgs,
  SoundArgs,
  soundRecipe,
} from '../../../client/harness/assetTools/generateSound';
import { nodeAssetFs } from '../../../client/harness/assetTools/nodeFs';
import type { AssetToolContext } from '../../../client/harness/assetTools/outcome';
import { quoteAsset } from '../../../client/harness/assetTools/quote';
import type { UglyBotRequest } from '../../../client/harness/assetTools/uglybot';

let base: string;
let repo: string;
beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'snd-')));
  repo = join(base, 'repo');
  await mkdir(repo);
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const sa = (o: Partial<z.input<z.ZodObject<typeof SoundArgs>>> = {}) =>
  z.object(SoundArgs).parse({ path: 'audio/hit.mp3', prompt: 'a thud', ...o });
const ma = (o: Partial<z.input<z.ZodObject<typeof MusicArgs>>> = {}) =>
  z.object(MusicArgs).parse({ path: 'audio/bg.mp3', prompt: 'calm', ...o });

const quote = (usd: number) => ({
  recipeHash: 'a'.repeat(64),
  providerCostUsd: usd / 2,
  userCostUsd: usd,
  quotedAt: 1,
  expiresAt: 2,
  quoteToken: 'qt',
  configured: true,
  model: 'm',
  durationSeconds: 2,
  loopSupported: false,
  seedSupported: false,
});
const job = (status: string, extra: Record<string, unknown> = {}) => ({
  jobId: 'j1',
  recipeHash: 'a'.repeat(64),
  status,
  reservedUsd: 0.1,
  ...extra,
});
const DONE = {
  url: 'https://x.test/a.mp3',
  mimeType: 'audio/mpeg',
  durationSeconds: 2,
  durationEstimated: false,
};

async function setup(
  request: UglyBotRequest,
  fetched = new Uint8Array([1, 2]),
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
  const ctx: AssetToolContext = {
    cwd: repo,
    budget,
    request,
    fetchBytes: async () => fetched,
    writeFile: fs.writeFile,
    target: { exists: fs.exists, realpath: fs.realpath, mkdirp: fs.mkdirp },
    beforeWrite: async () => undefined,
    progress: vi.fn(),
  };
  return { ctx, budget };
}
const sig = () => new AbortController().signal;
const fast = { pollMs: 1, timeoutMs: 2000 };

function ops(handlers: Record<string, (i: unknown) => unknown>) {
  return vi.fn(async (op: string, input: unknown) => {
    const h = handlers[op];
    if (!h) throw new Error(`unexpected op ${op}`);
    return h(input);
  });
}

describe('generate_sound / generate_music', () => {
  it('sfx recipe and music recipe are valid SoundAssetRecipes', () => {
    const s = soundRecipe('sound', {
      prompt: 'p',
      durationSeconds: 2,
      loop: false,
    });
    const m = soundRecipe('music', {
      prompt: 'p',
      durationSeconds: 30,
      loop: false,
    });
    expect(SoundAssetRecipeSchema.safeParse(s).success).toBe(true);
    expect(SoundAssetRecipeSchema.safeParse(m).success).toBe(true);
    expect(s).toMatchObject({
      provider: 'wiro',
      kind: 'sfx',
      model: 'stabilityai/stable-audio-3-small-sfx',
    });
    expect(m).toMatchObject({
      provider: 'fal',
      kind: 'music',
      model: 'fal-ai/stable-audio-3/small/music/text-to-audio',
    });
  });

  it('music loop goes into the prompt', async () => {
    const on = soundRecipe('music', {
      prompt: 'calm',
      durationSeconds: 30,
      loop: true,
    });
    expect(on.prompt).toBe('calm, seamless loop');
    expect(on.loop).toBe(false);
    const off = soundRecipe('music', {
      prompt: 'calm',
      durationSeconds: 30,
      loop: false,
    });
    expect(off.prompt).toBe('calm');
    const request = ops({
      soundAssetQuote: () => quote(0.2),
      soundAssetSubmit: () => job('completed', { asset: DONE, costUsd: 0.2 }),
    });
    const { ctx } = await setup(request);
    const out = await generateSound(
      ctx,
      'music',
      ma({ loop: true }),
      sig(),
      fast,
    );
    expect(out.ok && out.note).toMatch(/not.*natively|cannot loop natively/);
  });

  it('submit carries maxCostUsd from the remaining budget and the session budgetKey', async () => {
    const request = ops({
      soundAssetQuote: () => quote(0.2),
      soundAssetSubmit: () => job('completed', { asset: DONE, costUsd: 0.2 }),
    });
    const { ctx } = await setup(request);
    await generateSound(ctx, 'sound', sa(), sig(), fast);
    const call = request.mock.calls.find((c) => c[0] === 'soundAssetSubmit');
    expect(call?.[1]).toMatchObject({
      quoteToken: 'qt',
      idempotencyKey: 'id1',
      maxCostUsd: 1,
      budgetKey: 'ugly-code:s1',
    });
    // cap $5, nothing spent, 0.2 reserved by itself: remaining 5 -> capped to 1; limit passed.
    expect(call?.[1]).toMatchObject({ budgetLimitUsd: 5 });
  });

  it('completed job downloads, writes and settles costUsd', async () => {
    const request = ops({
      soundAssetQuote: () => quote(0.2),
      soundAssetSubmit: () => job('queued'),
      soundAssetStatus: () => job('completed', { asset: DONE, costUsd: 0.17 }),
    });
    const { ctx, budget } = await setup(request, new Uint8Array([9, 8]));
    const out = await generateSound(ctx, 'sound', sa(), sig(), fast);
    const p = `${repo}/audio/hit.mp3`;
    expect(out).toMatchObject({
      ok: true,
      path: p,
      costUsd: 0.17,
      estimated: false,
    });
    expect([...(await readFile(p))]).toEqual([9, 8]);
    expect(budget.view().spentUsd).toBeCloseTo(0.17);
    expect(budget.view().entries[0]).toMatchObject({
      kind: 'sound',
      path: p,
      ok: true,
    });
    expect(budget.wasWritten(p)).toBe(true);
    expect(budget.view().running).toEqual([]);
  });

  it('uses the extension of the returned audio', async () => {
    const request = ops({
      soundAssetQuote: () => quote(0.2),
      soundAssetSubmit: () =>
        job('completed', {
          asset: { ...DONE, mimeType: 'audio/wav' },
          costUsd: 0.2,
        }),
    });
    const { ctx } = await setup(request);
    const out = await generateSound(ctx, 'sound', sa(), sig(), fast);
    expect(out).toMatchObject({ ok: true, path: `${repo}/audio/hit.wav` });
  });

  it('failed job with costUsd is recorded', async () => {
    const request = ops({
      soundAssetQuote: () => quote(0.2),
      soundAssetSubmit: () => job('running'),
      soundAssetStatus: () =>
        job('failed', { costUsd: 0.05, error: 'provider died' }),
    });
    const { ctx, budget } = await setup(request);
    const out = await generateSound(ctx, 'sound', sa(), sig(), fast);
    expect(out.ok).toBe(false);
    expect(!out.ok && out.message).toContain('provider died');
    const v = budget.view();
    expect(v.spentUsd).toBeCloseTo(0.05);
    expect(v.entries[0]).toMatchObject({
      ok: false,
      costUsd: 0.05,
      estimated: false,
    });
  });

  it('a failed job with no charge costs nothing', async () => {
    const request = ops({
      soundAssetQuote: () => quote(0.2),
      soundAssetSubmit: () => job('failed', { error: 'nope' }),
    });
    const { ctx, budget } = await setup(request);
    await generateSound(ctx, 'sound', sa(), sig(), fast);
    expect(budget.view().spentUsd).toBe(0);
    expect(budget.view().entries).toEqual([]);
  });

  it('budget_rejected says so plainly', async () => {
    const request = ops({
      soundAssetQuote: () => quote(0.2),
      soundAssetSubmit: () => job('budget_rejected'),
    });
    const { ctx } = await setup(request);
    const out = await generateSound(ctx, 'sound', sa(), sig(), fast);
    expect(!out.ok && out.message).toMatch(/spending limit/);
  });

  it('refuses a quote above the $1 submit cap before reserving', async () => {
    const request = ops({ soundAssetQuote: () => quote(1.5) });
    const { ctx } = await setup(request);
    const out = await generateSound(ctx, 'music', ma(), sig(), fast);
    expect(out).toEqual({
      ok: false,
      message:
        'Not generated: this music track costs more than $1 per job; ask for a shorter duration.',
    });
  });

  it('abort cancels the job', async () => {
    const ac = new AbortController();
    const request = ops({
      soundAssetQuote: () => quote(0.2),
      soundAssetSubmit: () => job('running'),
      soundAssetStatus: () => {
        ac.abort();
        return job('running');
      },
      soundAssetCancel: () => ({ costUsd: 0.03 }),
    });
    const { ctx, budget } = await setup(request);
    const out = await generateSound(ctx, 'sound', sa(), ac.signal, fast);
    expect(out.ok).toBe(false);
    const cancel = request.mock.calls.find((c) => c[0] === 'soundAssetCancel');
    expect(cancel?.[1]).toEqual({ jobId: 'j1', discard: true });
    expect(budget.view().spentUsd).toBeCloseTo(0.03);
  });

  it('a timeout cancels and releases when nothing was charged', async () => {
    const request = ops({
      soundAssetQuote: () => quote(0.2),
      soundAssetSubmit: () => job('running'),
      soundAssetStatus: () => job('running'),
      soundAssetCancel: () => ({}),
    });
    const { ctx, budget } = await setup(request);
    const out = await generateSound(ctx, 'sound', sa(), sig(), {
      pollMs: 1,
      timeoutMs: 20,
    });
    expect(!out.ok && out.message).toMatch(/too long/);
    expect(request.mock.calls.some((c) => c[0] === 'soundAssetCancel')).toBe(
      true,
    );
    expect(budget.view().spentUsd).toBe(0);
  });

  it('quote_asset sound and music use soundAssetQuote', async () => {
    const request = ops({ soundAssetQuote: () => quote(0.33) });
    const { ctx } = await setup(request);
    for (const kind of ['sound', 'music'] as const) {
      const out = await quoteAsset(
        ctx,
        { kind, model: 'seedream', aspectRatio: 'square' },
        sig(),
      );
      expect(out).toEqual({ ok: true, quote: { usd: 0.33, exact: true } });
    }
    expect(request.mock.calls.every((c) => c[0] === 'soundAssetQuote')).toBe(
      true,
    );
  });

  it('an abort during submit cancels by idempotencyKey and records the charge', async () => {
    const ac = new AbortController();
    const request = ops({
      soundAssetQuote: () => quote(0.2),
      soundAssetSubmit: () => {
        ac.abort();
        throw new Error('aborted');
      },
      soundAssetCancel: () => ({ costUsd: 0.04 }),
    });
    const { ctx, budget } = await setup(request);
    const out = await generateSound(ctx, 'sound', sa(), ac.signal, fast);
    expect(out.ok).toBe(false);
    const cancel = request.mock.calls.find((c) => c[0] === 'soundAssetCancel');
    expect(cancel?.[1]).toEqual({ idempotencyKey: 'id1', discard: true });
    expect(budget.view().spentUsd).toBeCloseTo(0.04);
    expect(budget.view().entries[0]).toMatchObject({
      ok: false,
      costUsd: 0.04,
    });
  });

  describe('hung calls', () => {
    afterEach(() => {
      vi.useRealTimers();
    });
    // Like the native facade: rejects when its signal aborts, never answers otherwise.
    const hang = (signal?: AbortSignal): Promise<never> =>
      new Promise((_, reject) => {
        signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });

    // Spend-file I/O runs on real ticks before submit. Start advancing
    // simulated time only once the operation under test has begun.
    async function runFake(
      submitted: () => boolean,
      timeout: number,
    ): Promise<void> {
      for (let i = 0; i < 2000 && !submitted(); i++) {
        await new Promise<void>((r) => setImmediate(r));
      }
      expect(submitted()).toBe(true);
      await vi.advanceTimersByTimeAsync(timeout);
    }

    it('a hung cancel returns after SOUND_CANCEL_TIMEOUT_MS', async () => {
      const ac = new AbortController();
      const request = vi.fn(
        async (op: string, _i: unknown, s?: AbortSignal) => {
          if (op === 'soundAssetQuote') return quote(0.2);
          if (op === 'soundAssetSubmit') {
            ac.abort();
            throw new Error('aborted');
          }
          return hang(s);
        },
      );
      const { ctx, budget } = await setup(request);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const start = Date.now();
      let end = 0;
      const p = generateSound(ctx, 'sound', sa(), ac.signal, fast).then((o) => {
        end = Date.now();
        return o;
      });
      await runFake(
        () => request.mock.calls.some(([op]) => op === 'soundAssetSubmit'),
        SOUND_CANCEL_TIMEOUT_MS,
      );
      expect((await p).ok).toBe(false);
      // Not before the bound, and not long after it.
      expect(end - start).toBeGreaterThanOrEqual(SOUND_CANCEL_TIMEOUT_MS);
      expect(end - start).toBeLessThan(SOUND_CANCEL_TIMEOUT_MS + 2000);
      expect(budget.view().spentUsd).toBe(0);
    });

    it('a hung status does not overrun the deadline', async () => {
      const timeoutMs = 5000;
      const request = vi.fn(
        async (op: string, _i: unknown, s?: AbortSignal) => {
          if (op === 'soundAssetQuote') return quote(0.2);
          if (op === 'soundAssetSubmit') return job('running');
          if (op === 'soundAssetCancel') return {};
          return hang(s);
        },
      );
      const { ctx } = await setup(request);
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const p = generateSound(ctx, 'sound', sa(), sig(), {
        pollMs: 10,
        timeoutMs,
      });
      const start = Date.now();
      let end = 0;
      void p.then(() => {
        end = Date.now();
      });
      await runFake(
        () => request.mock.calls.some(([op]) => op === 'soundAssetSubmit'),
        timeoutMs,
      );
      const out = await p;
      expect(end - start).toBeLessThan(timeoutMs + 2000);
      expect(!out.ok && out.message).toMatch(/too long/);
    });
  });
});
