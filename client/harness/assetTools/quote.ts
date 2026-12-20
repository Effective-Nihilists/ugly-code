// Quotes: what ugly.bot says a paid asset would cost, asked before anything is reserved.
// A quote is free, so quote_asset never touches the budget; a failed quote falls back to
// the conservative fixed price, marked not exact.
import { z } from 'zod';
import {
  SoundAssetQuoteSchema,
  type SoundAssetQuote,
  type SoundAssetRecipe,
} from 'ugly-app/shared';
import { IMAGE_MODELS, SIZES } from './imageOptions';
import { QuoteSchema } from './opSchemas';
import type { AssetToolContext, ToolOutcome } from './outcome';
import { FIXED_PRICE_USD } from './prices';
import { soundRecipe } from './soundRecipe';
import { callOp } from './uglybot';

export interface PriceQuote {
  usd: number;
  exact: boolean;
}

/** How long a quote may take before the fixed price is used instead. */
export const QUOTE_TIMEOUT_MS = 10_000;

/**
 * Run a quote call under the caller's abort and QUOTE_TIMEOUT_MS; `fallback` on a timeout
 * or any failure. A response that arrives after the timeout loses the race and is ignored.
 */
async function raceQuote<T>(
  op: string,
  fallback: T,
  signal: AbortSignal,
  ask: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const ac = new AbortController();
  const onAbort = (): void => {
    ac.abort();
  };
  if (signal.aborted) ac.abort();
  else signal.addEventListener('abort', onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => {
      console.warn(`asset tools: ${op} timed out, using the fixed price`);
      ac.abort();
      resolve(fallback);
    }, QUOTE_TIMEOUT_MS);
  });
  const run = (async (): Promise<T> => {
    try {
      return await ask(ac.signal);
    } catch (e) {
      console.warn(`asset tools: ${op} failed, using the fixed price`, e);
      return fallback;
    }
  })();
  try {
    return await Promise.race([run, timeout]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

/** The price of one picture. An error, a timeout, or a quote that is not a positive number is the fixed price, not exact. */
export async function quoteImage(
  ctx: AssetToolContext,
  a: { model: string; aspectRatio: string },
  signal: AbortSignal,
): Promise<PriceQuote> {
  const fallback: PriceQuote = { usd: FIXED_PRICE_USD.image, exact: false };
  return raceQuote('imageGenQuote', fallback, signal, async (s) => {
    const q = await callOp(
      ctx.request,
      'imageGenQuote',
      { model: a.model, aspectRatio: a.aspectRatio },
      QuoteSchema,
      s,
    );
    if (!Number.isFinite(q.userCostUsd) || q.userCostUsd <= 0) {
      console.warn('asset tools: imageGenQuote gave no usable price', q);
      return fallback;
    }
    return { usd: q.userCostUsd, exact: q.exact };
  });
}

/** ugly.bot's quote for a sound recipe, or undefined when it cannot be had (error, timeout). */
export async function fetchSoundQuote(
  ctx: AssetToolContext,
  recipe: SoundAssetRecipe,
  signal: AbortSignal,
): Promise<SoundAssetQuote | undefined> {
  return raceQuote<SoundAssetQuote | undefined>(
    'soundAssetQuote',
    undefined,
    signal,
    (s) =>
      callOp(
        ctx.request,
        'soundAssetQuote',
        { recipe },
        SoundAssetQuoteSchema,
        s,
      ),
  );
}

/** The price of a sound or music track; the fixed price, not exact, when ugly.bot gives none. */
export async function quoteSound(
  ctx: AssetToolContext,
  kind: 'sound' | 'music',
  a: { prompt: string; durationSeconds: number },
  signal: AbortSignal,
): Promise<PriceQuote> {
  const q = await fetchSoundQuote(
    ctx,
    soundRecipe(kind, { ...a, loop: false }),
    signal,
  );
  if (
    q === undefined ||
    !q.configured ||
    !Number.isFinite(q.userCostUsd) ||
    q.userCostUsd <= 0
  )
    return { usd: FIXED_PRICE_USD[kind], exact: false };
  return { usd: q.userCostUsd, exact: true };
}

/** The price of one 3D model; the fixed price, not exact, when meshQuote gives none. */
export async function quoteModel3d(
  ctx: AssetToolContext,
  a: { texture: boolean; image?: boolean },
  signal: AbortSignal,
): Promise<PriceQuote> {
  const fallback: PriceQuote = { usd: FIXED_PRICE_USD.model3d, exact: false };
  return raceQuote('meshQuote', fallback, signal, async (s) => {
    const q = await callOp(
      ctx.request,
      'meshQuote',
      a.image === true
        ? { op: 'meshyImageTo3d' }
        : { op: 'meshyTextTo3d', texture: a.texture },
      QuoteSchema,
      s,
    );
    if (!Number.isFinite(q.userCostUsd) || q.userCostUsd <= 0) {
      console.warn('asset tools: meshQuote gave no usable price', q);
      return fallback;
    }
    return { usd: q.userCostUsd, exact: q.exact };
  });
}

export const QuoteArgs = {
  kind: z.enum(['image', 'model3d', 'sound', 'music']),
  prompt: z
    .string()
    .optional()
    .describe('What it would show; not needed to price it.'),
  model: z
    .enum(IMAGE_MODELS)
    .default('seedream')
    .describe('Image model (kind image).'),
  aspectRatio: z
    .enum(SIZES)
    .default('square')
    .describe('Image shape (kind image).'),
  durationSeconds: z
    .number()
    .min(0.5)
    .max(120)
    .optional()
    .describe('Length in seconds (kinds sound and music).'),
  texture: z
    .boolean()
    .default(true)
    .describe(
      'Textured model (default) or untextured geometry (kind model3d).',
    ),
};
export type QuoteArgsT = z.infer<z.ZodObject<typeof QuoteArgs>>;

/** Free price check. Every kind has a quote path; a failed quote returns the fixed price, not exact. */
export async function quoteAsset(
  ctx: AssetToolContext,
  a: QuoteArgsT,
  signal: AbortSignal,
): Promise<ToolOutcome | { ok: true; quote: PriceQuote }> {
  if (a.kind === 'image')
    return { ok: true, quote: await quoteImage(ctx, a, signal) };
  if (a.kind === 'sound' || a.kind === 'music') {
    const sound = a.kind === 'sound';
    const secs = a.durationSeconds ?? (sound ? 2 : 30);
    const durationSeconds = sound ? Math.min(30, secs) : Math.max(1, secs);
    return {
      ok: true,
      quote: await quoteSound(
        ctx,
        a.kind,
        { prompt: a.prompt ?? 'a sound', durationSeconds },
        signal,
      ),
    };
  }
  return {
    ok: true,
    quote: await quoteModel3d(ctx, { texture: a.texture }, signal),
  };
}
