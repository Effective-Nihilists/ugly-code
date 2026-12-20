// generate_image: one picture from ugly.bot imageGen at a fixed reserved price, settled
// to the charge ugly.bot reports (or the fixed price, marked estimated, until it does).
import { z } from 'zod';
import { ImageResultSchema } from './opSchemas';
import { runJob, type AssetToolContext, type ToolOutcome } from './outcome';
import { IMAGE_MODELS, SIZES } from './imageOptions';
import {
  magickConvert,
  magickIsOpaque,
  MEDIA_MISSING,
  sniffRaster,
} from './mediaBin';
import { formatUsd } from './prices';
import { quoteImage } from './quote';
import { uploadReferences } from './references';
import { AssetOpError, callOp } from './uglybot';
import {
  checkRequestedPath,
  isEexist,
  resolveWriteTarget,
} from './writeTarget';

/** Tries at a free name when parallel calls keep taking it first. */
const WRITE_ATTEMPTS = 20;

export { IMAGE_MODELS, SIZES };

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
  references: z
    .array(z.string().min(1))
    .max(4)
    .optional()
    .describe(
      'Up to 4 project images (PNG, JPEG or WebP, paths relative to the project folder) the picture should follow: a character, a style, a layout.',
    ),
  transparent: z
    .boolean()
    .default(false)
    .describe(
      'A transparent background (a sprite, an icon). Always saved as .png.',
    ),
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
  return withExtension(path, jpeg);
}

/** The requested path as .png (or .jpg for a JPEG), with a note when that changed it. */
function withExtension(
  path: string,
  jpeg: boolean,
  why?: string,
): { path: string; note?: string } {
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
    note: `Saved as .${ext} because ${why ?? `ugly.bot returned a ${jpeg ? 'JPEG' : 'PNG'} image`}${has ? `, not .${cur}` : ''}. Use the .${ext} name when you reference it.`,
  };
}

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The suffix that makes a picture easy to key out; the key colour is removed afterwards. */
export const MAGENTA_SUFFIX = ', isolated on a flat solid #FF00FF background';

/** What one imageGen call makes; the caller has checked the path and uploaded the references. */
export interface ImageSpec {
  path: string;
  prompt: string;
  model: (typeof IMAGE_MODELS)[number];
  aspectRatio: (typeof SIZES)[number];
  overwrite: boolean;
  /** http(s) reference URLs (already uploaded). */
  images: string[];
  /** The magick binary when the magenta background is to be keyed out. */
  keyOutWith?: string;
  label: string;
}

/** The checks every picture tool runs before it can cost anything: the path, and magick when needed. */
export function precheckImage(
  ctx: AssetToolContext,
  path: string,
  needsMagick: boolean,
): { ok: true; magick?: string } | { ok: false; message: string } {
  const checked = checkRequestedPath(path, ctx.cwd);
  if (!checked.ok) return checked;
  if (!needsMagick) return { ok: true };
  const magick = ctx.media?.find('magick') ?? null;
  if (magick === null)
    return {
      ok: false,
      message: `Not generated, nothing was charged: ${MEDIA_MISSING} Tell the user; do not make the asset by hand instead.`,
    };
  return { ok: true, magick };
}

export async function generateImage(
  ctx: AssetToolContext,
  args: ImageArgsT,
  signal: AbortSignal,
): Promise<ToolOutcome> {
  // A path outside the project, or a missing tool, is refused before it can cost anything.
  const refs = args.references ?? [];
  const pre = precheckImage(
    ctx,
    args.path,
    args.transparent || refs.length > 0,
  );
  if (!pre.ok) return pre;
  // References are uploaded before anything is reserved: a failed upload spends nothing.
  let images: string[] = [];
  if (refs.length > 0) {
    const up = await uploadReferences(ctx, refs, signal);
    if (!up.ok) return up;
    images = up.urls;
  }
  return renderImage(
    ctx,
    {
      path: args.path,
      prompt: args.transparent ? args.prompt + MAGENTA_SUFFIX : args.prompt,
      model: args.model,
      aspectRatio: args.aspectRatio,
      overwrite: args.overwrite,
      images,
      ...(args.transparent && pre.magick !== undefined
        ? { keyOutWith: pre.magick }
        : {}),
      label: args.prompt,
    },
    signal,
  );
}

/** Quote, reserve, imageGen, (key out), write, settle. */
export async function renderImage(
  ctx: AssetToolContext,
  args: ImageSpec,
  signal: AbortSignal,
): Promise<ToolOutcome> {
  // Reserve what ugly.bot says it costs (the fixed price when it cannot say).
  const price = (await quoteImage(ctx, args, signal)).usd;
  const r = await ctx.budget.reserve(
    { kind: 'image', priceUsd: price, label: args.label },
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

  return runJob(ctx, r, args.label, async (progress) => {
    progress('Generating the picture');
    // Read through a call: the awaits below can change it after this first check.
    const stopped = (): boolean => signal.aborted;
    // Stopped before the request left: nothing reached ugly.bot.
    if (stopped()) {
      ctx.budget.release(r);
      return {
        ok: false,
        message:
          'Not generated: the turn was stopped before the picture was requested. Nothing was charged.',
      };
    }
    let result: z.infer<typeof ImageResultSchema>;
    try {
      result = await callOp(
        ctx.request,
        'imageGen',
        {
          model: args.model,
          prompt: args.prompt,
          options: {
            aspectRatio: args.aspectRatio,
            ...(args.images.length > 0 ? { images: args.images } : {}),
          },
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
      // Stopped while ugly.bot was working: the local wait ends, but ugly.bot still
      // finishes the picture and bills it. Record the reserved price as an estimate.
      if (stopped()) {
        await ctx.budget.settle(r, {
          costUsd: price,
          estimated: true,
          ok: false,
          provider,
        });
        return {
          ok: false,
          message: `Not saved: the turn was stopped while the picture was being generated. It may have been charged, so about ${formatUsd(price)} is recorded as an estimate.`,
        };
      }
      // ugly.bot answered with an error: imageGen charges only for a delivered picture.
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
    let want = withRealExtension(args.path, result.mime);
    if (args.keyOutWith !== undefined) {
      if (ctx.media === undefined) return charged(MEDIA_MISSING);
      progress('Removing the background', 0.8);
      const jpeg = result.mime === 'image/jpeg' || result.mime === 'image/jpg';
      try {
        bytes = await magickConvert(
          ctx.media,
          args.keyOutWith,
          { bytes, format: sniffRaster(bytes) ?? (jpeg ? 'jpeg' : 'png') },
          ['-fuzz', '12%', '-transparent', '#FF00FF'],
          'png',
          signal,
        );
      } catch (e) {
        return charged(
          `its magenta background could not be removed: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
      want = withExtension(
        args.path,
        false,
        'a transparent picture is always a PNG',
      );
      // The model does not always draw the flat magenta it was asked for (seen live: a pink
      // gradient with a shadow), and then nothing is keyed out. Say so instead of claiming
      // a transparent picture.
      const opaque = await magickIsOpaque(
        ctx.media,
        args.keyOutWith,
        bytes,
        signal,
      ).catch(() => null);
      if (opaque === true)
        want = {
          ...want,
          note: `${want.note === undefined ? '' : `${want.note} `}The background could not be removed: the picture did not come back on a flat magenta background, so it is saved opaque. Tell the user; do not cut it out by hand instead.`,
        };
    }
    progress('Saving the picture', 0.9);
    // A turn Claude started by itself is snapshotted before any of its files change.
    await ctx.beforeWrite(signal);
    if (stopped())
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
