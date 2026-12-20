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

/** The price of one picture. Any error (or an unknown op on an older ugly.bot) is the fixed price, not exact. */
export async function quoteImage(
  ctx: AssetToolContext,
  a: { model: string; aspectRatio: string },
  signal: AbortSignal,
): Promise<PriceQuote> {
  try {
    const q = await callOp(
      ctx.request,
      'imageGenQuote',
      { model: a.model, aspectRatio: a.aspectRatio },
      QuoteSchema,
      signal,
    );
    return { usd: q.userCostUsd, exact: q.exact };
  } catch (e) {
    console.warn('asset tools: imageGenQuote failed, using the fixed price', e);
    return { usd: FIXED_PRICE_USD.image, exact: false };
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
