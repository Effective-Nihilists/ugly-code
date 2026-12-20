// Reference images: a project file the agent names, sent to a provider as an http(s) URL
// (ugly.bot only forwards http(s) references). Read with the same containment as writes,
// PNG / JPEG / WebP only, shrunk to what providers accept and stripped of metadata, then
// PUT to the app's authenticated /_upload route, which keeps it under temp/<userId>/ and
// deletes it after 7 days. Runs before anything is reserved, so a failure spends nothing.
import { z } from 'zod';
import { bounded } from './generateSound';
import {
  magickConvert,
  MEDIA_MISSING,
  RASTER_EXT,
  RASTER_MIME,
  sniffRaster,
} from './mediaBin';
import type { AssetToolContext } from './outcome';
import { checkRequestedPath } from './writeTarget';
import { resolveInside } from '../native/containment';

/** Longest edge a reference is sent at (providers reject huge inputs). */
export const REF_MAX_EDGE = 2048;
/** Largest reference sent, after resizing. */
export const REF_MAX_BYTES = 10_000_000;
/** Largest source file read at all. */
export const REF_MAX_READ_BYTES = 100_000_000;
/** Longest one upload may take. */
export const REF_UPLOAD_TIMEOUT_MS = 60_000;

/** A reference that cannot be used; `message` is for the agent and spends nothing. */
export class ReferenceRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReferenceRefused';
  }
}

const UploadReplySchema = z.object({
  key: z.string(),
  url: z.string().regex(/^https?:\/\//i),
  size: z.number(),
  contentType: z.string(),
});

const NOT_SIGNED_IN =
  'Reference images need this session to be signed in to Ugly Code, and it was started without a sign-in. Close and reopen the session in Ugly Studio, then try again.';

/** Every reference needs these: check them before reading or uploading anything. */
export function referencePrereqs(
  ctx: AssetToolContext,
): { ok: true; magick: string } | { ok: false; message: string } {
  if (ctx.app === undefined) return { ok: false, message: NOT_SIGNED_IN };
  const magick = ctx.media?.find('magick') ?? null;
  if (magick === null) return { ok: false, message: MEDIA_MISSING };
  return { ok: true, magick };
}

/** The reference's bytes, contained in the project, as PNG / JPEG / WebP, shrunk and stripped. */
async function prepare(
  ctx: AssetToolContext,
  magick: string,
  repoPath: string,
  signal: AbortSignal,
): Promise<{ bytes: Uint8Array; format: 'png' | 'jpeg' | 'webp' }> {
  const checked = checkRequestedPath(repoPath, ctx.cwd);
  const outside = new ReferenceRefused(
    `${repoPath} is outside the project folder (${ctx.cwd}). Use an image inside it.`,
  );
  if (!checked.ok) throw outside;
  const real = await resolveInside(checked.abs, ctx.cwd, ctx.target.realpath);
  if (real === null) {
    // resolveInside is null for a missing file too: say which.
    if (!(await ctx.target.exists(checked.abs)))
      throw new ReferenceRefused(`${repoPath} does not exist.`);
    throw outside;
  }
  if (ctx.readFile === undefined)
    throw new ReferenceRefused('files cannot be read here.');
  let raw: Uint8Array;
  try {
    raw = await ctx.readFile(real, REF_MAX_READ_BYTES);
  } catch (e) {
    throw new ReferenceRefused(
      `${repoPath} could not be read: ${e instanceof Error ? e.message : String(e)}.`,
    );
  }
  const format = sniffRaster(raw);
  if (format === null)
    throw new ReferenceRefused(`${repoPath} is not a PNG, JPEG or WebP image.`);
  if (ctx.media === undefined) throw new ReferenceRefused(MEDIA_MISSING);
  let bytes: Uint8Array;
  try {
    bytes = await magickConvert(
      ctx.media,
      magick,
      { bytes: raw, format },
      [
        '-auto-orient',
        '-strip',
        '-resize',
        `${String(REF_MAX_EDGE)}x${String(REF_MAX_EDGE)}>`,
      ],
      format,
      signal,
    );
  } catch (e) {
    throw new ReferenceRefused(
      `${repoPath} could not be prepared: ${e instanceof Error ? e.message : String(e)}.`,
    );
  }
  if (bytes.byteLength > REF_MAX_BYTES)
    throw new ReferenceRefused(
      `${repoPath} is still over ${String(REF_MAX_BYTES / 1_000_000)} MB at ${String(REF_MAX_EDGE)} px. Use a smaller or more compressed image.`,
    );
  return { bytes, format };
}

/** Upload a project image as a reference; resolves to its http(s) URL. Throws ReferenceRefused. */
export async function uploadReference(
  ctx: AssetToolContext,
  repoPath: string,
  signal: AbortSignal,
): Promise<string> {
  const pre = referencePrereqs(ctx);
  if (!pre.ok) throw new ReferenceRefused(pre.message);
  const app = ctx.app;
  if (app === undefined) throw new ReferenceRefused(NOT_SIGNED_IN);
  const { bytes, format } = await prepare(ctx, pre.magick, repoPath, signal);
  const call = bounded(REF_UPLOAD_TIMEOUT_MS, signal);
  // The token rides only the Authorization header; no message below ever includes it.
  let res: Response;
  try {
    res = await app.fetch(
      `${app.origin.replace(/\/$/, '')}/_upload?name=ref.${RASTER_EXT[format]}`,
      {
        method: 'PUT',
        headers: {
          'Authorization': `Bearer ${app.token}`,
          'Content-Type': RASTER_MIME[format],
        },
        body: new Blob([bytes.slice()], { type: RASTER_MIME[format] }),
        signal: call.signal,
      },
    );
  } catch (e) {
    throw new ReferenceRefused(
      `uploading ${repoPath} failed: ${signal.aborted ? 'the turn was stopped' : e instanceof Error && e.name !== 'AbortError' ? e.message : 'it timed out'}.`,
    );
  } finally {
    call.stop();
  }
  if (res.status === 401)
    throw new ReferenceRefused(
      `uploading ${repoPath} failed: the sign-in was not accepted. Close and reopen the session in Ugly Studio, then try again.`,
    );
  if (!res.ok)
    throw new ReferenceRefused(
      `uploading ${repoPath} failed (HTTP ${String(res.status)}).`,
    );
  const parsed = UploadReplySchema.safeParse(
    await res.json().catch(() => undefined),
  );
  if (!parsed.success) {
    console.error(
      'asset tools: _upload returned an unexpected shape',
      parsed.error.issues,
    );
    throw new ReferenceRefused(
      `uploading ${repoPath} failed: the server's reply could not be read.`,
    );
  }
  return parsed.data.url;
}

/** Upload several references in order; a refusal names the reference and spends nothing. */
export async function uploadReferences(
  ctx: AssetToolContext,
  paths: readonly string[],
  signal: AbortSignal,
): Promise<{ ok: true; urls: string[] } | { ok: false; message: string }> {
  const pre = referencePrereqs(ctx);
  if (!pre.ok) return { ok: false, message: refusal(pre.message) };
  const urls: string[] = [];
  for (const p of paths) {
    try {
      urls.push(await uploadReference(ctx, p, signal));
    } catch (e) {
      if (e instanceof ReferenceRefused)
        return { ok: false, message: refusal(e.message) };
      throw e;
    }
  }
  return { ok: true, urls };
}

/** The agent-facing refusal for a reference problem. */
export function refusal(why: string): string {
  return `Not generated, nothing was charged: reference image: ${why} Tell the user; do not make the asset by hand instead.`;
}
