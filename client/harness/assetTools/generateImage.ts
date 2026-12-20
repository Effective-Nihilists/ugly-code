// generate_image: one picture from ugly.bot imageGen at a fixed reserved price, settled
// to the charge ugly.bot reports (or the fixed price, marked estimated, until it does).
import { z } from 'zod';
import type { ImageGenSize } from 'ugly-app/shared';
import { ImageResultSchema } from './opSchemas';
import { runJob, type AssetToolContext, type ToolOutcome } from './outcome';
import { FIXED_PRICE_USD } from './prices';
import { AssetOpError, callOp } from './uglybot';
import {
  checkRequestedPath,
  isEexist,
  resolveWriteTarget,
} from './writeTarget';

/** Tries at a free name when parallel calls keep taking it first. */
const WRITE_ATTEMPTS = 20;

// ugly-app's imageGenSizes, spelled out so the task bundle does not pull ugly-app/shared
// in at runtime; `satisfies` keeps it in step with the type, a test with the values.
const SIZES = [
  'square',
  'portrait_4_3',
  'portrait_16_9',
  'portrait_21_9',
  'landscape_4_3',
  'landscape_16_9',
  'landscape_21_9',
] as const satisfies readonly ImageGenSize[];

export const IMAGE_MODELS = [
  'seedream',
  'seedream_5',
  'flux_2_pro',
  'z_image_turbo',
  'nano_banana',
] as const;

export const ImageArgs = {
  path: z
    .string()
    .min(1)
    .describe(
      'Where to save it, relative to the project folder (e.g. client/public/assets/hero.png). A bare file name goes to the project asset folder.',
    ),
  prompt: z.string().min(1).max(4000).describe('What the picture shows.'),
  aspectRatio: z.enum(SIZES).default('square'),
  // seedream by default: nano_banana_pro 402s while ugly.bot's Gemini credits are out.
  model: z.enum(IMAGE_MODELS).default('seedream'),
  overwrite: z
    .boolean()
    .default(false)
    .describe(
      'Replace the file if this session generated it before. Any other existing file is never replaced; a new name like hero-2.png is used.',
    ),
};
export type ImageArgsT = z.infer<z.ZodObject<typeof ImageArgs>>;

function failed(message: string): ToolOutcome {
  return {
    ok: false,
    message: `Not generated: image generation failed: ${message}. Tell the user; do not draw it by hand instead.`,
  };
}

/** The requested path with the extension the returned bytes really have, and a note when it changed. */
function withRealExtension(
  path: string,
  mime: string | undefined,
): { path: string; note?: string } {
  const jpeg = mime === 'image/jpeg' || mime === 'image/jpg';
  const ext = jpeg ? 'jpg' : 'png';
  const accepted = jpeg ? ['jpg', 'jpeg'] : ['png'];
  const slash = path.lastIndexOf('/');
  const dot = path.lastIndexOf('.');
  const has = dot > slash + 1;
  const cur = has ? path.slice(dot + 1).toLowerCase() : '';
  if (accepted.includes(cur)) return { path };
  const next = `${has ? path.slice(0, dot) : path}.${ext}`;
  return {
    path: next,
    note: `Saved as .${ext} because ugly.bot returned a ${jpeg ? 'JPEG' : 'PNG'} image${has ? `, not .${cur}` : ''}. Use the .${ext} name when you reference it.`,
  };
}

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function generateImage(
  ctx: AssetToolContext,
  args: ImageArgsT,
  signal: AbortSignal,
): Promise<ToolOutcome> {
  // A path outside the project is refused before it can cost anything.
  const checked = checkRequestedPath(args.path, ctx.cwd);
  if (!checked.ok) return checked;

  const price = FIXED_PRICE_USD.image;
  const r = await ctx.budget.reserve(
    { kind: 'image', priceUsd: price, label: args.prompt },
    signal,
  );
  if (!r.ok) return { ok: false, message: r.message };
  const provider = `ugly.bot imageGen ${args.model}`;
  const settleCharged = async (
    costUsd: number,
    estimated: boolean,
    message: string,
  ): Promise<ToolOutcome> => {
    await ctx.budget.settle(r, { costUsd, estimated, ok: false, provider });
    return {
      ok: false,
      message: `Not saved: the picture was generated (and charged) but ${message}. Tell the user; do not draw it by hand instead.`,
    };
  };

  return runJob(ctx, r, args.prompt, async (progress) => {
    progress('Generating the picture');
    let result: z.infer<typeof ImageResultSchema>;
    try {
      result = await callOp(
        ctx.request,
        'imageGen',
        {
          model: args.model,
          prompt: args.prompt,
          options: { aspectRatio: args.aspectRatio },
        },
        ImageResultSchema,
        signal,
      );
    } catch (e) {
      // A response that does not parse was almost certainly delivered, so charged.
      if (e instanceof AssetOpError && e.kind === 'shape')
        return settleCharged(
          price,
          true,
          "ugly.bot's response could not be read",
        );
      // A rejected request: imageGen charges only for a delivered picture.
      ctx.budget.release(r);
      return failed(e instanceof Error ? e.message : String(e));
    }
    const costUsd = result.costUsd ?? price;
    const estimated = result.costUsd === undefined;
    // From here the picture was charged: every outcome is recorded as spend.
    const charged = (message: string): Promise<ToolOutcome> =>
      settleCharged(costUsd, estimated, message);

    let bytes: Uint8Array;
    try {
      bytes = decodeBase64(result.base64);
    } catch {
      return charged('ugly.bot returned bytes that do not decode');
    }
    const want = withRealExtension(args.path, result.mime);
    progress('Saving the picture', 0.9);
    // A turn Claude started by itself is snapshotted before any of its files change.
    await ctx.beforeWrite(signal);
    if (signal.aborted)
      return charged('the turn was stopped before it was saved');
    let path: string | undefined;
    // A name taken between the check and the write (a parallel call) moves to the next suffix.
    for (
      let attempt = 0;
      attempt < WRITE_ATTEMPTS && path === undefined;
      attempt++
    ) {
      const target = await resolveWriteTarget(want.path, ctx.cwd, {
        ...ctx.target,
        overwrite: args.overwrite,
        wasWritten: (p) => ctx.budget.wasWritten(p),
      });
      if (!target.ok)
        return charged(`it could not be written: ${target.message}`);
      try {
        await ctx.writeFile(
          target.path,
          bytes,
          target.replace ? 'replace' : 'new',
        );
        path = target.path;
      } catch (e) {
        if (isEexist(e)) continue;
        return charged(
          `writing ${target.path} failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
    if (path === undefined)
      return charged(`no free name like ${want.path} could be taken`);
    // Settle first: the file exists and the money is spent whatever happens next.
    await ctx.budget.settle(r, {
      costUsd,
      estimated,
      ok: true,
      provider,
      path,
    });
    try {
      await ctx.budget.markWritten(path);
    } catch (e) {
      // Only overwrite is affected: a later overwrite gets a new name instead.
      console.error('asset tools: could not record the written file', e);
    }
    return {
      ok: true,
      path,
      costUsd,
      estimated,
      provider,
      ...(want.note !== undefined ? { note: want.note } : {}),
    };
  });
}
