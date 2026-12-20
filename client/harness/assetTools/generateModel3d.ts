// generate_3d_model: Meshy text-to-3D (or image-to-3D) through ugly.bot. The op is resumable: each call
// polls inside ugly.bot for about a minute and answers `pending` with progress, a stage
// and resume ids; only the delivery carries costUsd, so nothing is billed while pending.
// Quote, reserve, loop the op carrying the ids, download, write, settle to the charge.
import { z } from 'zod';
import { bounded, sleep } from './generateSound';
import { runJob, type AssetToolContext, type ToolOutcome } from './outcome';
import { MeshyResultSchema } from './opSchemas';
import { formatUsd } from './prices';
import { quoteModel3d } from './quote';
import { uploadReferences } from './references';
import { AssetOpError, callOp } from './uglybot';
import {
  checkRequestedPath,
  isEexist,
  resolveWriteTarget,
} from './writeTarget';

export const MODEL3D_POLL_MS = 2000;
export const MODEL3D_TIMEOUT_MS = 20 * 60_000;
/** Longest one meshyTextTo3d round may take (ugly.bot itself answers within about a minute). */
export const MODEL3D_CALL_TIMEOUT_MS = 3 * 60_000;
/** Longest the .glb download may take once the model was delivered and charged. */
export const MODEL3D_DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const WRITE_ATTEMPTS = 20;
/** Rounds that may fail in a row before the job is given up on. */
const CALL_FAILURES = 3;

export const Model3dArgs = {
  path: z
    .string()
    .min(1)
    .describe(
      'Where to save it, relative to the project folder (e.g. client/public/models/ship.glb). The file is always .glb.',
    ),
  prompt: z
    .string()
    .min(1)
    .max(800, 'Meshy accepts a prompt of at most 800 characters.')
    .optional()
    .describe(
      'What the model is (at most 800 characters). Pass exactly one of prompt or image.',
    ),
  image: z
    .string()
    .min(1)
    .optional()
    .describe(
      'Build the model from this project picture instead (PNG, JPEG or WebP, relative to the project folder). Pass exactly one of prompt or image.',
    ),
  texture: z
    .boolean()
    .default(true)
    .describe('Textured (default) or untextured geometry, which is cheaper.'),
  artStyle: z.enum(['realistic', 'sculpture']).optional(),
  previewId: z
    .string()
    .optional()
    .describe(
      'Resume a task that timed out: the previewId a failed call reported.',
    ),
  refineId: z
    .string()
    .optional()
    .describe(
      'Resume a task that timed out: the refineId a failed call reported.',
    ),
  taskId: z
    .string()
    .optional()
    .describe(
      'Resume an image task that timed out: the taskId a failed call reported (with the same image).',
    ),
  overwrite: z
    .boolean()
    .default(false)
    .describe(
      'Replace the file if this session generated it before. Any other existing file is never replaced; a new name like ship-2.glb is used.',
    ),
};
export type Model3dArgsT = z.infer<z.ZodObject<typeof Model3dArgs>>;

export interface Model3dOptions {
  pollMs?: number;
  timeoutMs?: number;
  callTimeoutMs?: number;
  downloadTimeoutMs?: number;
}

/** Meshy reports integer percent 0-100; the spend view and MCP progress take 0-1. */
function fraction(p: number | undefined): number | undefined {
  if (p === undefined || !Number.isFinite(p)) return undefined;
  return Math.min(1, Math.max(0, p / 100));
}

/** The requested path forced to .glb, with a note when that changed it. */
function asGlb(p: string): { path: string; note?: string } {
  const slash = p.lastIndexOf('/');
  const dot = p.lastIndexOf('.');
  const has = dot > slash + 1;
  const cur = has ? p.slice(dot + 1).toLowerCase() : '';
  if (cur === 'glb') return { path: p };
  return {
    path: `${has ? p.slice(0, dot) : p}.glb`,
    note: 'Saved as .glb because Meshy returns binary glTF. Use the .glb name when you reference it.',
  };
}

export async function generateModel3d(
  ctx: AssetToolContext,
  a: Model3dArgsT,
  signal: AbortSignal,
  opts: Model3dOptions = {},
): Promise<ToolOutcome> {
  const fail = (message: string): ToolOutcome => ({
    ok: false,
    message: `Not generated: 3D model generation failed: ${message}. Tell the user; do not model it by hand instead.`,
  });
  const checked = checkRequestedPath(a.path, ctx.cwd);
  if (!checked.ok) return checked;
  const refuse = (message: string): ToolOutcome => ({
    ok: false,
    message: `Not generated: ${message}`,
  });
  if ((a.prompt === undefined) === (a.image === undefined))
    return refuse(
      'pass exactly one of prompt (text-to-3D) or image (image-to-3D).',
    );
  if (
    a.image !== undefined &&
    (a.previewId !== undefined || a.refineId !== undefined)
  )
    return refuse(
      'previewId and refineId resume a prompt task; an image task resumes with taskId.',
    );
  if (a.image !== undefined && !a.texture)
    return refuse(
      'texture false applies to a prompt only; an image model is always textured.',
    );
  if (a.prompt !== undefined && a.taskId !== undefined)
    return refuse(
      'taskId resumes an image task; a prompt task resumes with previewId and refineId.',
    );
  if (a.refineId !== undefined && !a.texture)
    return {
      ok: false,
      message:
        'Not generated: refineId resumes a textured model, so it cannot be combined with texture false (it would be billed as a textured refine). Pass texture true, or drop refineId.',
    };
  // The picture is uploaded before anything is reserved: a failed upload spends nothing.
  let imageUrl: string | undefined;
  if (a.image !== undefined) {
    const up = await uploadReferences(ctx, [a.image], signal);
    if (!up.ok) return up;
    imageUrl = up.urls[0];
  }
  const fromImage = imageUrl !== undefined;
  const label = a.prompt ?? `3D model from ${a.image ?? 'an image'}`;
  const q = await quoteModel3d(
    ctx,
    { texture: a.texture, image: fromImage },
    signal,
  );
  const r = await ctx.budget.reserve(
    { kind: 'model3d', priceUsd: q.usd, label },
    signal,
  );
  if (!r.ok) return { ok: false, message: r.message };
  const provider = fromImage
    ? 'ugly.bot meshy image-to-3d'
    : 'ugly.bot meshy text-to-3d';
  const op = fromImage ? 'meshyImageTo3d' : 'meshyTextTo3d';
  const want = asGlb(a.path);

  return runJob(ctx, r, label, async (progress) => {
    // A Meshy job is billed once whatever the number of calls: key its entry on the job's
    // first id, so a resume replaces the entry instead of adding a second charge.
    const jobKey = (): string | undefined => {
      const id = fromImage ? taskId : previewId;
      return id !== undefined ? `meshy:${id}` : undefined;
    };
    const settleSpent = (
      costUsd: number,
      estimated: boolean,
      ok: boolean,
      p?: string,
    ): Promise<void> => {
      const key = jobKey();
      return ctx.budget.settle(r, {
        costUsd,
        estimated,
        ok,
        provider,
        ...(p !== undefined ? { path: p } : {}),
        ...(key !== undefined ? { key } : {}),
      });
    };

    // --- loop until delivered ---
    const pollMs = opts.pollMs ?? MODEL3D_POLL_MS;
    const deadline = Date.now() + (opts.timeoutMs ?? MODEL3D_TIMEOUT_MS);
    let previewId = a.previewId;
    let refineId = a.refineId;
    let taskId = a.taskId;
    let bad = 0;
    // A round cut off in flight (Stop, its timeout) or answered unreadably may have been the
    // delivery, billed without us seeing it. A round ugly.bot answered with an error was not.
    let uncertain = false;
    let giveUp = '';
    let last = '';
    const stopped = (): boolean => signal.aborted;
    let result: z.infer<typeof MeshyResultSchema> | undefined;
    progress('3D model: starting', 0);
    for (;;) {
      if (signal.aborted) {
        giveUp = 'the turn was stopped';
        break;
      }
      // Never start a round that the deadline would cut off; a started round runs to its own timeout.
      const roundMs = opts.callTimeoutMs ?? MODEL3D_CALL_TIMEOUT_MS;
      if (deadline - Date.now() < roundMs) {
        giveUp = 'it took too long';
        break;
      }
      const call = bounded(roundMs, signal);
      try {
        const input =
          imageUrl !== undefined
            ? { imageUrl, ...(taskId !== undefined ? { taskId } : {}) }
            : {
                prompt: a.prompt,
                ...(a.artStyle !== undefined ? { artStyle: a.artStyle } : {}),
                texture: a.texture,
                ...(previewId !== undefined ? { previewId } : {}),
                ...(refineId !== undefined ? { refineId } : {}),
              };
        const res = await callOp(
          ctx.request,
          op,
          input,
          MeshyResultSchema,
          call.signal,
        );
        bad = 0;
        if (fromImage) taskId = res.taskId;
        else {
          previewId = res.previewId ?? previewId;
          refineId = res.refineId ?? refineId;
        }
        if (res.pending !== true) {
          result = res;
          break;
        }
        last = res.stage ?? last;
        progress(`3D model: ${res.stage ?? 'working'}`, fraction(res.progress));
      } catch (e) {
        if (
          call.signal.aborted ||
          (e instanceof AssetOpError && e.kind === 'shape')
        )
          uncertain = true;
        if (stopped()) continue;
        bad++;
        console.warn(`asset tools: ${op} failed`, e);
        // Without ids a retry would submit a new task: allow that once only.
        const resumable = fromImage
          ? taskId !== undefined
          : previewId !== undefined;
        const limit = resumable ? CALL_FAILURES : 2;
        if (bad >= limit) {
          giveUp =
            e instanceof AssetOpError && e.kind === 'shape'
              ? "ugly.bot's response could not be read"
              : `ugly.bot kept failing (${e instanceof Error ? e.message : String(e)})`;
          break;
        }
      } finally {
        call.stop();
      }
      await sleep(pollMs, signal);
    }
    if (result === undefined) {
      // Pending bills nothing: free the reservation, and hand back the ids to resume. A
      // round that may have been the delivery is recorded at the quote, as an estimate.
      if (uncertain) await settleSpent(q.usd, true, false);
      else ctx.budget.release(r);
      const ids = (
        fromImage
          ? [taskId !== undefined ? `taskId ${taskId}` : undefined]
          : [
              previewId !== undefined ? `previewId ${previewId}` : undefined,
              refineId !== undefined ? `refineId ${refineId}` : undefined,
            ]
      ).filter((x): x is string => x !== undefined);
      const none = uncertain
        ? ` A round in flight may have been charged, so about ${formatUsd(q.usd)} is recorded as an estimate.`
        : ' Nothing was charged.';
      const resume =
        ids.length > 0
          ? `${none} Meshy may still be working (${last === '' ? 'stage unknown' : last}); call generate_3d_model again with the same ${fromImage ? 'image' : 'prompt'} and ${ids.join(' and ')} to resume it (resuming with these ids will not charge again${uncertain ? ', and its real charge replaces the estimate' : ''}).`
          : none;
      const base = fail(giveUp);
      return base.ok ? base : { ok: false, message: base.message + resume };
    }

    // --- delivered: from here the model was charged ---
    if (fromImage) taskId = result.taskId;
    const costUsd = result.costUsd ?? q.usd;
    const estimated = result.costUsd === undefined;
    const { glbUrl } = result;
    const doneTask = result.taskId;
    const charged = async (message: string): Promise<ToolOutcome> => {
      await settleSpent(costUsd, estimated, false);
      return {
        ok: false,
        message: `Not saved: the 3D model was generated (and charged ${formatUsd(costUsd)}) but ${message}. Tell the user; do not model it by hand instead.${glbUrl !== undefined ? ` Meshy task ${doneTask} can be downloaded from ${glbUrl}.` : ''}`,
      };
    };
    if (result.glbUrl === undefined) {
      if (result.costUsd !== undefined && result.costUsd > 0)
        return charged('Meshy returned no model file');
      ctx.budget.release(r);
      return fail('Meshy returned no model file');
    }
    let bytes: Uint8Array;
    const dl = bounded(
      opts.downloadTimeoutMs ?? MODEL3D_DOWNLOAD_TIMEOUT_MS,
      signal,
    );
    try {
      bytes = await ctx.fetchBytes(result.glbUrl, dl.signal);
    } catch (e) {
      return await charged(
        `it could not be downloaded: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      dl.stop();
    }
    progress('3D model: saving', 0.95);
    await ctx.beforeWrite(signal);
    if (signal.aborted)
      return charged('the turn was stopped before it was saved');
    let written: string | undefined;
    for (
      let attempt = 0;
      attempt < WRITE_ATTEMPTS && written === undefined;
      attempt++
    ) {
      const target = await resolveWriteTarget(want.path, ctx.cwd, {
        ...ctx.target,
        overwrite: a.overwrite,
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
        written = target.path;
      } catch (e) {
        if (isEexist(e)) continue;
        return charged(
          `writing ${target.path} failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
    if (written === undefined)
      return charged(`no free name like ${want.path} could be taken`);
    await settleSpent(costUsd, estimated, true, written);
    try {
      await ctx.budget.markWritten(written);
    } catch (e) {
      console.error('asset tools: could not record the written file', e);
    }
    return {
      ok: true,
      path: written,
      costUsd,
      estimated,
      provider,
      ...(want.note !== undefined ? { note: want.note } : {}),
    };
  });
}
