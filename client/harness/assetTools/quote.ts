// Quotes: what ugly.bot says a paid asset would cost, asked before anything is reserved.
// A quote is free, so quote_asset never touches the budget; a failed quote falls back to
// the conservative fixed price, marked not exact.
import { z } from 'zod';
import { IMAGE_MODELS, SIZES } from './imageOptions';
import { QuoteSchema } from './opSchemas';
import type { AssetToolContext, ToolOutcome } from './outcome';
import { FIXED_PRICE_USD } from './prices';
import { callOp } from './uglybot';

export interface PriceQuote {
  usd: number;
  exact: boolean;
}

/** How long a quote may take before the fixed price is used instead. */
export const QUOTE_TIMEOUT_MS = 10_000;

/** The price of one picture. An error, a timeout, or a quote that is not a positive number is the fixed price, not exact. */
export async function quoteImage(
  ctx: AssetToolContext,
  a: { model: string; aspectRatio: string },
  signal: AbortSignal,
): Promise<PriceQuote> {
  const fallback: PriceQuote = { usd: FIXED_PRICE_USD.image, exact: false };
  // The request is cut off by the caller's abort or the timeout, whichever comes first.
  const ac = new AbortController();
  const onAbort = (): void => {
    ac.abort();
  };
  if (signal.aborted) ac.abort();
  else signal.addEventListener('abort', onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<PriceQuote>((resolve) => {
    timer = setTimeout(() => {
      console.warn(
        'asset tools: imageGenQuote timed out, using the fixed price',
      );
      ac.abort();
      resolve(fallback);
    }, QUOTE_TIMEOUT_MS);
  });
  const ask = (async (): Promise<PriceQuote> => {
    try {
      const q = await callOp(
        ctx.request,
        'imageGenQuote',
        { model: a.model, aspectRatio: a.aspectRatio },
        QuoteSchema,
        ac.signal,
      );
      if (!Number.isFinite(q.userCostUsd) || q.userCostUsd <= 0) {
        console.warn('asset tools: imageGenQuote gave no usable price', q);
        return fallback;
      }
      return { usd: q.userCostUsd, exact: q.exact };
    } catch (e) {
      console.warn(
        'asset tools: imageGenQuote failed, using the fixed price',
        e,
      );
      return fallback;
    }
  })();
  try {
    // A response that arrives after the timeout loses the race and is ignored.
    return await Promise.race([ask, timeout]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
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
};
export type QuoteArgsT = z.infer<z.ZodObject<typeof QuoteArgs>>;

/** Free price check. Only images have a quote path so far; the other kinds return the fixed price, not exact. */
export async function quoteAsset(
  ctx: AssetToolContext,
  a: QuoteArgsT,
  signal: AbortSignal,
): Promise<ToolOutcome | { ok: true; quote: PriceQuote }> {
  if (a.kind === 'image')
    return { ok: true, quote: await quoteImage(ctx, a, signal) };
  return {
    ok: true,
    quote: { usd: FIXED_PRICE_USD[a.kind], exact: false },
  };
}
