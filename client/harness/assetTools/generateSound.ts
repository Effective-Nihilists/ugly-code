// generate_sound / generate_music: a Stable Audio job on ugly.bot. Quote, reserve, submit
// with a spending cap, poll the job, download, write, and settle to the charge ugly.bot
// reports. A job that ends failed or canceled but was still charged is recorded as spend.
import { z } from 'zod';
import { SoundAssetJobSchema, type SoundAssetJob } from 'ugly-app/shared';
import type { Reservation } from './budget';
import { runJob, type AssetToolContext, type ToolOutcome } from './outcome';
import { formatUsd } from './prices';
import { fetchSoundQuote } from './quote';
import { soundRecipe } from './soundRecipe';
import { AssetOpError, callOp } from './uglybot';
import {
  checkRequestedPath,
  isEexist,
  resolveWriteTarget,
} from './writeTarget';

export { soundRecipe };

export const SOUND_POLL_MS = 3000;
export const SOUND_TIMEOUT_MS = 10 * 60_000;
/** Longest a soundAssetCancel may take; the facade has no timeout of its own. */
export const SOUND_CANCEL_TIMEOUT_MS = 15_000;
/** Longest one soundAssetStatus call may take (less when the job deadline is nearer). */
export const SOUND_STATUS_TIMEOUT_MS = 30_000;
/** ugly.bot refuses a soundAssetSubmit above this. */
const SUBMIT_CAP_USD = 1;
/** ugly.bot refuses a budgetLimitUsd above this. */
const BUDGET_LIMIT_MAX_USD = 100;
const WRITE_ATTEMPTS = 20;
/** Status calls that may fail in a row before the job is given up on. */
const STATUS_FAILURES = 3;

const path = z
  .string()
  .min(1)
  .describe(
    'Where to save it, relative to the project folder (e.g. client/public/audio/hit.mp3). A bare file name goes to the project asset folder.',
  );
const overwrite = z
  .boolean()
  .default(false)
  .describe(
    'Replace the file if this session generated it before. Any other existing file is never replaced; a new name like hit-2.mp3 is used.',
  );

export const SoundArgs = {
  path,
  prompt: z.string().min(1).max(2000).describe('What the sound is.'),
  durationSeconds: z.number().min(0.5).max(30).default(2),
  overwrite,
};
export const MusicArgs = {
  path,
  prompt: z
    .string()
    .min(1)
    .max(2000)
    .describe('The style, mood and instruments of the track.'),
  durationSeconds: z.number().min(1).max(120).default(30),
  loop: z
    .boolean()
    .default(false)
    .describe(
      'Ask for a track that loops. The model cannot loop natively, so this only adds "seamless loop" to the prompt; the seam is not guaranteed.',
    ),
  overwrite,
};
export type SoundArgsT = z.infer<z.ZodObject<typeof SoundArgs>>;
export type MusicArgsT = z.infer<z.ZodObject<typeof MusicArgs>>;
interface Args {
  path: string;
  prompt: string;
  durationSeconds: number;
  loop?: boolean;
  overwrite: boolean;
}

const TERMINAL = new Set<SoundAssetJob['status']>([
  'completed',
  'failed',
  'canceled',
  'budget_rejected',
  'unknown',
]);

const EXT_BY_MIME: Record<string, string | undefined> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'm4a',
};

/** The requested path with the extension the returned audio really has, and a note when it changed. */
function withRealExtension(
  p: string,
  mime: string,
): { path: string; note?: string } {
  const ext = EXT_BY_MIME[mime.split(';')[0]?.trim().toLowerCase() ?? ''];
  if (ext === undefined) return { path: p };
  const slash = p.lastIndexOf('/');
  const dot = p.lastIndexOf('.');
  const has = dot > slash + 1;
  const cur = has ? p.slice(dot + 1).toLowerCase() : '';
  if (cur === ext) return { path: p };
  return {
    path: `${has ? p.slice(0, dot) : p}.${ext}`,
    note: `Saved as .${ext} because ugly.bot returned ${mime}${has ? `, not .${cur}` : ''}. Use the .${ext} name when you reference it.`,
  };
}

/** A signal that aborts after `ms`, or when `parent` does; `stop` clears the timer and listener. */
export function bounded(
  ms: number,
  parent?: AbortSignal,
): { signal: AbortSignal; stop: () => void } {
  const ac = new AbortController();
  const abort = (): void => {
    ac.abort();
  };
  const t = setTimeout(abort, Math.max(1, ms));
  if (parent?.aborted === true) ac.abort();
  else parent?.addEventListener('abort', abort, { once: true });
  return {
    signal: ac.signal,
    stop: () => {
      clearTimeout(t);
      parent?.removeEventListener('abort', abort);
    },
  };
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const t = setTimeout(done, ms);
    function done(): void {
      clearTimeout(t);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

export interface SoundOptions {
  pollMs?: number;
  timeoutMs?: number;
}

export async function generateSound(
  ctx: AssetToolContext,
  kind: 'sound' | 'music',
  a: Args,
  signal: AbortSignal,
  opts: SoundOptions = {},
): Promise<ToolOutcome> {
  const noun = kind === 'sound' ? 'sound' : 'music track';
  const fail = (message: string): ToolOutcome => ({
    ok: false,
    message: `Not generated: ${noun} generation failed: ${message}. Tell the user; do not make the audio by hand instead.`,
  });
  const checked = checkRequestedPath(a.path, ctx.cwd);
  if (!checked.ok) return checked;

  const loop = a.loop === true;
  const recipe = soundRecipe(kind, {
    prompt: a.prompt,
    durationSeconds: a.durationSeconds,
    loop,
  });
  const quote = await fetchSoundQuote(ctx, recipe, signal);
  if (!quote?.configured)
    return fail(
      quote === undefined
        ? 'ugly.bot gave no quote'
        : 'ugly.bot has no provider set up for this model',
    );
  if (quote.userCostUsd > SUBMIT_CAP_USD)
    return {
      ok: false,
      message: `Not generated: this ${noun} costs more than $1 per job; ask for a shorter duration.`,
    };
  const price = quote.userCostUsd;

  const r = await ctx.budget.reserve(
    { kind, priceUsd: price, label: a.prompt },
    signal,
  );
  if (!r.ok) return { ok: false, message: r.message };
  const provider = `ugly.bot ${recipe.model}`;

  return runJob(ctx, r, a.prompt, (progress) =>
    runSoundJob({
      ctx,
      r,
      a,
      recipe,
      quoteToken: quote.quoteToken,
      price,
      provider,
      noun,
      loop,
      signal,
      progress,
      fail,
      opts,
    }),
  );
}

interface JobRun {
  ctx: AssetToolContext;
  r: Reservation;
  a: Args;
  recipe: ReturnType<typeof soundRecipe>;
  quoteToken: string;
  price: number;
  provider: string;
  noun: string;
  loop: boolean;
  signal: AbortSignal;
  progress: (message: string, pct?: number) => void;
  fail: (m: string) => ToolOutcome;
  opts: SoundOptions;
}

async function runSoundJob(j: JobRun): Promise<ToolOutcome> {
  const { ctx, r, a, signal, progress, provider } = j;
  const key = r.id;
  const settleSpent = (
    costUsd: number,
    estimated: boolean,
    ok: boolean,
    p?: string,
  ): Promise<void> =>
    ctx.budget.settle(r, {
      costUsd,
      estimated,
      ok,
      provider,
      ...(p !== undefined ? { path: p } : {}),
    });
  /** Settle a job that did not produce a file: spend when ugly.bot charged, else nothing. */
  const settleNoFile = async (costUsd: number | undefined): Promise<void> => {
    if (costUsd !== undefined && costUsd > 0)
      await settleSpent(costUsd, false, false);
    else ctx.budget.release(r);
  };

  // --- submit ---
  const limit = ctx.budget.capUsd();
  let job: SoundAssetJob;
  progress(`Submitting the ${j.noun}`);
  try {
    job = await callOp(
      ctx.request,
      'soundAssetSubmit',
      {
        recipe: j.recipe,
        quoteToken: j.quoteToken,
        idempotencyKey: key,
        maxCostUsd: Math.min(SUBMIT_CAP_USD, ctx.budget.maxCostUsd(r) ?? 1),
        budgetKey: `ugly-code:${ctx.budget.sessionId}`,
        ...(limit !== undefined && limit <= BUDGET_LIMIT_MAX_USD
          ? { budgetLimitUsd: limit }
          : {}),
      },
      SoundAssetJobSchema,
      signal,
    );
  } catch (e) {
    // Any submit error (an abort, a dropped connection, an unreadable answer) may have
    // left a job running on ugly.bot: cancel by key and record whatever it charged.
    const c = await cancelJob(ctx, { idempotencyKey: key });
    await settleNoFile(c);
    return j.fail(
      e instanceof AssetOpError && e.kind === 'shape'
        ? "ugly.bot's response could not be read"
        : e instanceof Error
          ? e.message
          : String(e),
    );
  }

  // --- poll ---
  const pollMs = j.opts.pollMs ?? SOUND_POLL_MS;
  const deadline = Date.now() + (j.opts.timeoutMs ?? SOUND_TIMEOUT_MS);
  let bad = 0;
  const stopped = (): boolean => signal.aborted;
  let giveUp = '';
  while (!TERMINAL.has(job.status)) {
    if (signal.aborted) {
      giveUp = 'the turn was stopped';
      break;
    }
    if (Date.now() >= deadline) {
      giveUp = 'it took too long';
      break;
    }
    progress(`The ${j.noun} is ${job.status.replace('_', ' ')}`);
    await sleep(pollMs, signal);
    if (stopped()) continue;
    // One hung call must not outlast the job deadline.
    const call = bounded(
      Math.min(SOUND_STATUS_TIMEOUT_MS, deadline - Date.now()),
      signal,
    );
    try {
      const next = await callOp(
        ctx.request,
        'soundAssetStatus',
        { jobId: job.jobId },
        SoundAssetJobSchema,
        call.signal,
      );
      bad = 0;
      job = { ...next, costUsd: next.costUsd ?? job.costUsd };
    } catch (e) {
      if (stopped()) continue;
      bad++;
      console.warn('asset tools: soundAssetStatus failed', e);
      if (bad >= STATUS_FAILURES) {
        giveUp = 'ugly.bot stopped answering';
        break;
      }
    } finally {
      call.stop();
    }
  }
  if (giveUp !== '') {
    const charged = await cancelJob(ctx, { jobId: job.jobId });
    await settleNoFile(charged ?? job.costUsd);
    return j.fail(`${giveUp}; the job was canceled`);
  }
  progress(`The ${j.noun} is ${job.status.replace('_', ' ')}`);

  // --- ended without audio ---
  if (job.status !== 'completed' || job.asset === undefined) {
    await settleNoFile(job.costUsd);
    const charge =
      job.costUsd !== undefined && job.costUsd > 0
        ? ` It was charged ${formatUsd(job.costUsd)}.`
        : '';
    const why =
      job.status === 'budget_rejected'
        ? "ugly.bot refused it: it would go over this session's spending limit"
        : job.status === 'canceled'
          ? 'the job was canceled'
          : job.status === 'unknown'
            ? 'ugly.bot lost track of the job'
            : (job.error ?? 'the job failed');
    const base = j.fail(why);
    return base.ok ? base : { ok: false, message: base.message + charge };
  }

  // --- completed: from here the track was charged ---
  const costUsd = job.costUsd ?? job.reservedUsd;
  const estimated = job.costUsd === undefined;
  const charged = async (message: string): Promise<ToolOutcome> => {
    await settleSpent(costUsd, estimated, false);
    return {
      ok: false,
      message: `Not saved: the ${j.noun} was generated (and charged) but ${message}. Tell the user; do not make the audio by hand instead.`,
    };
  };
  let bytes: Uint8Array;
  try {
    bytes = await ctx.fetchBytes(job.asset.url, signal);
  } catch (e) {
    return charged(
      `it could not be downloaded: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  const want = withRealExtension(a.path, job.asset.mimeType);
  progress(`Saving the ${j.noun}`, 0.9);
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
  const notes = [
    want.note,
    j.loop
      ? 'The music model cannot loop natively: "seamless loop" was added to the prompt, so the loop point is not guaranteed.'
      : undefined,
  ].filter((n): n is string => n !== undefined);
  return {
    ok: true,
    path: written,
    costUsd,
    estimated,
    provider,
    ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
  };
}

const CancelSchema = z.object({ costUsd: z.number().nonnegative().optional() });

/** Cancel and discard a job; the charge ugly.bot reports for it, if any. Best effort: never throws. */
async function cancelJob(
  ctx: AssetToolContext,
  ref: { jobId: string } | { idempotencyKey: string },
): Promise<number | undefined> {
  // Not tied to the turn's signal (already aborted on a stop), but bounded in time.
  const call = bounded(SOUND_CANCEL_TIMEOUT_MS);
  try {
    const out = await callOp(
      ctx.request,
      'soundAssetCancel',
      { ...ref, discard: true },
      CancelSchema,
      call.signal,
    );
    return out.costUsd;
  } catch (e) {
    console.warn('asset tools: soundAssetCancel failed', e);
    return undefined;
  } finally {
    call.stop();
  }
}
