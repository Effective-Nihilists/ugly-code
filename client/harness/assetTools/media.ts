// convert_media and inspect_media: free tools on the bundled ffmpeg and ImageMagick.
// Nothing here touches the budget. Every input is read through the same containment as
// writes; the tools run with an argv array (no shell) whose only variable parts are
// contained absolute paths and numbers; the output is made in a private temp folder and
// then written into the project like any asset (O_EXCL, or a rename over a file this
// session wrote), after the turn's snapshot.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { resolveInside } from '../native/containment';
import { MEDIA_MISSING, type MediaTool } from './mediaBin';
import type { AssetToolContext, ToolOutcome } from './outcome';
import {
  checkRequestedPath,
  isEexist,
  resolveWriteTarget,
} from './writeTarget';

export const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tiff'];
export const AUDIO_EXTS = ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus'];
export const VIDEO_EXTS = ['mp4', 'webm', 'mov', 'mkv', 'avi'];

/** Longest an ffmpeg run may take. */
export const FFMPEG_TIMEOUT_MS = 10 * 60_000;
export const MAGICK_RUN_TIMEOUT_MS = 2 * 60_000;
/** Largest converted file written into the project. */
const MAX_OUTPUT_BYTES = 1_000_000_000;
/** Largest .glb read by inspect_media. */
const MAX_GLB_BYTES = 500_000_000;
/** Tries at a free name when parallel calls keep taking it first. */
const WRITE_ATTEMPTS = 20;
/** Characters a path may not contain: ImageMagick reads them as format prefixes, globs, escapes or file lists. */
const UNSAFE_PATH = /[:[\]*?%@{}<>|"'`$\\\n\r]/;

export const ConvertArgs = {
  input: z
    .string()
    .min(1)
    .describe(
      'The project file to convert, relative to the project folder. For a spritesheet it is ignored (use frames), but still give a file name.',
    ),
  output: z
    .string()
    .min(1)
    .describe(
      'Where to save the result, relative to the project folder. Its extension picks the format (png, jpg, webp, gif, mp3, wav, ogg, mp4, webm ...).',
    ),
  op: z
    .enum(['convert', 'resize', 'trim', 'compress', 'spritesheet'])
    .describe(
      'convert: change format. resize: width and/or height (images, video). trim: start and/or end in seconds (audio, video). compress: quality 1-100 (default 75). spritesheet: join frames (images) into one picture, columns wide.',
    ),
  width: z.number().int().positive().max(8192).optional(),
  height: z.number().int().positive().max(8192).optional(),
  start: z.number().nonnegative().optional().describe('Seconds, for trim.'),
  end: z.number().nonnegative().optional().describe('Seconds, for trim.'),
  quality: z.number().int().min(1).max(100).optional(),
  frames: z
    .array(z.string().min(1))
    .max(256)
    .optional()
    .describe('The images to join, in order, for spritesheet.'),
  columns: z
    .number()
    .int()
    .positive()
    .max(64)
    .optional()
    .describe('Pictures per row for spritesheet.'),
  overwrite: z
    .boolean()
    .default(false)
    .describe(
      'Replace the output if this session wrote it before. Any other existing file is never replaced; a new name is used.',
    ),
};
export type ConvertArgsT = z.infer<z.ZodObject<typeof ConvertArgs>>;

type Kind = 'image' | 'audio' | 'video';

function ext(p: string): string {
  const name = p.slice(p.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

function kindOf(p: string): Kind | null {
  const e = ext(p);
  if (IMAGE_EXTS.includes(e)) return 'image';
  if (AUDIO_EXTS.includes(e)) return 'audio';
  if (VIDEO_EXTS.includes(e)) return 'video';
  return null;
}

const n = (x: number): string => String(x);

/**
 * The tool and argv for one operation. Images go to ImageMagick, audio and video to
 * ffmpeg (`-y -hide_banner`). The only variable parts are the (already contained)
 * absolute paths and numbers.
 */
export function buildConvertArgv(
  a: Pick<
    ConvertArgsT,
    | 'op'
    | 'width'
    | 'height'
    | 'start'
    | 'end'
    | 'quality'
    | 'columns'
    | 'frames'
  >,
  absIn: string[],
  absOut: string,
): { tool: MediaTool; argv: string[] } | { error: string } {
  const outKind = kindOf(absOut);
  if (outKind === null)
    return {
      error: `${ext(absOut) === '' ? 'The output has no extension' : `.${ext(absOut)} is not a supported output format`}.`,
    };
  const first = absIn.at(0);
  if (first === undefined) return { error: 'There is nothing to convert.' };
  for (const p of [...absIn, absOut])
    if (UNSAFE_PATH.test(p))
      return {
        error: `${p} has a character media tools cannot take safely (one of : [ ] * ? % @ { } < > | quotes, backtick, $ or backslash). Rename it.`,
      };
  if (a.op === 'spritesheet') {
    if (outKind !== 'image')
      return { error: 'A spritesheet must be saved as a picture.' };
    if (absIn.some((p) => kindOf(p) !== 'image'))
      return { error: 'Every frame of a spritesheet must be a picture.' };
    const cols = a.columns ?? Math.min(absIn.length, 8);
    return {
      tool: 'magick',
      argv: [
        'montage',
        ...absIn,
        '-background',
        'none',
        '-geometry',
        '+0+0',
        '-tile',
        `${n(cols)}x`,
        absOut,
      ],
    };
  }
  const inKind = kindOf(first);
  if (inKind === null)
    return { error: `${first} is not a supported media file.` };
  if (inKind === 'image' ? outKind !== 'image' : outKind === 'image')
    return {
      error:
        'The output must be the same kind of file as the input (a picture, or audio/video).',
    };

  if (inKind === 'image') {
    const q = a.quality !== undefined ? ['-quality', n(a.quality)] : [];
    switch (a.op) {
      case 'convert':
        return { tool: 'magick', argv: [first, ...q, absOut] };
      case 'resize': {
        if (a.width === undefined && a.height === undefined)
          return { error: 'resize needs a width or a height.' };
        const geo = `${a.width !== undefined ? n(a.width) : ''}${a.height !== undefined ? `x${n(a.height)}` : 'x'}`;
        return {
          tool: 'magick',
          argv: [first, '-resize', geo, ...q, absOut],
        };
      }
      case 'compress':
        return {
          tool: 'magick',
          argv: [first, '-strip', '-quality', n(a.quality ?? 75), absOut],
        };
      default:
        return { error: 'trim is for audio and video, not pictures.' };
    }
  }

  const head = ['-y', '-hide_banner'];
  switch (a.op) {
    case 'convert':
      return { tool: 'ffmpeg', argv: [...head, '-i', first, absOut] };
    case 'resize': {
      if (inKind === 'audio')
        return { error: 'resize is for pictures and video, not audio.' };
      if (a.width === undefined && a.height === undefined)
        return { error: 'resize needs a width or a height.' };
      const w = a.width !== undefined ? n(a.width) : '-2';
      const h = a.height !== undefined ? n(a.height) : '-2';
      return {
        tool: 'ffmpeg',
        argv: [...head, '-i', first, '-vf', `scale=${w}:${h}`, absOut],
      };
    }
    case 'trim': {
      if (a.start === undefined && a.end === undefined)
        return { error: 'trim needs a start and/or an end (seconds).' };
      if (a.start !== undefined && a.end !== undefined && a.end <= a.start)
        return { error: 'trim: end must be after start.' };
      return {
        tool: 'ffmpeg',
        argv: [
          ...head,
          '-i',
          first,
          ...(a.start !== undefined ? ['-ss', n(a.start)] : []),
          ...(a.end !== undefined ? ['-to', n(a.end)] : []),
          absOut,
        ],
      };
    }
    case 'compress': {
      const q = a.quality ?? 75;
      // Audio: 32-320 kbit/s. Video: x264 CRF 51 (worst) to 18 (best).
      const rate =
        outKind === 'audio'
          ? ['-b:a', `${n(Math.round(32 + (q * 288) / 100))}k`]
          : ['-crf', n(Math.round(51 - (q * 33) / 100))];
      return { tool: 'ffmpeg', argv: [...head, '-i', first, ...rate, absOut] };
    }
    default:
      return { error: 'spritesheet is for pictures.' };
  }
}

function missing(): ToolOutcome {
  return { ok: false, message: `Not converted: ${MEDIA_MISSING}` };
}

/** A project file the agent names, contained by real path and existing. */
async function resolveInput(
  ctx: AssetToolContext,
  requested: string,
): Promise<{ ok: true; real: string } | { ok: false; message: string }> {
  const checked = checkRequestedPath(requested, ctx.cwd);
  if (!checked.ok) return { ok: false, message: checked.message };
  if (!(await ctx.target.exists(checked.abs)))
    return { ok: false, message: `${requested} does not exist.` };
  const real = await resolveInside(checked.abs, ctx.cwd, ctx.target.realpath);
  if (real === null)
    return {
      ok: false,
      message: `${requested} is outside the project folder (${ctx.cwd}).`,
    };
  return { ok: true, real };
}

export async function convertMedia(
  ctx: AssetToolContext,
  a: ConvertArgsT,
  signal: AbortSignal,
): Promise<ToolOutcome> {
  const fail = (message: string): ToolOutcome => ({
    ok: false,
    message: `Not converted: ${message}`,
  });
  const media = ctx.media;
  if (media === undefined) return missing();
  const stopped = (): boolean => signal.aborted;
  const wanted = a.op === 'spritesheet' ? (a.frames ?? []) : [a.input];
  if (wanted.length === 0)
    return fail('a spritesheet needs frames (the pictures to join).');
  const outChecked = checkRequestedPath(a.output, ctx.cwd);
  if (!outChecked.ok) return fail(outChecked.message);
  const ins: string[] = [];
  for (const w of wanted) {
    const r = await resolveInput(ctx, w);
    if (!r.ok) return fail(r.message);
    ins.push(r.real);
  }
  // Validate the operation with a stand-in output path before running anything.
  const dir = await mkdtemp(join(tmpdir(), 'ugly-code-convert-'));
  try {
    const outExt = ext(outChecked.abs);
    const tmpOut = join(dir, `out.${outExt}`);
    const built = buildConvertArgv(a, ins, tmpOut);
    if ('error' in built) return fail(built.error);
    const bin = media.find(built.tool);
    if (bin === null) return missing();
    ctx.progress('Converting', 0.1);
    const run = await media.run(bin, built.argv, {
      cwd: dir,
      timeoutMs:
        built.tool === 'ffmpeg' ? FFMPEG_TIMEOUT_MS : MAGICK_RUN_TIMEOUT_MS,
      signal,
    });
    if (stopped()) return fail('the turn was stopped.');
    if (run.code !== 0) {
      const why = run.stderr
        .trim()
        .split('\n')
        .slice(-3)
        .join(' ')
        .slice(0, 300);
      return fail(
        `${built.tool === 'ffmpeg' ? 'ffmpeg' : 'ImageMagick'} failed (exit ${n(run.code)})${why === '' ? '' : `: ${why}`}`,
      );
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await readFile(tmpOut));
    } catch {
      return fail('the tool produced no output file.');
    }
    if (bytes.byteLength > MAX_OUTPUT_BYTES)
      return fail('the result is too large to save.');
    // A turn Claude started by itself is snapshotted before any of its files change.
    await ctx.beforeWrite(signal);
    if (stopped()) return fail('the turn was stopped before it was saved.');
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
      const target = await resolveWriteTarget(a.output, ctx.cwd, {
        ...ctx.target,
        overwrite: a.overwrite,
        wasWritten: (p) => ctx.budget.wasWritten(p),
      });
      if (!target.ok) return fail(target.message);
      try {
        await ctx.writeFile(
          target.path,
          bytes,
          target.replace ? 'replace' : 'new',
        );
      } catch (e) {
        if (isEexist(e)) continue;
        return fail(
          `writing ${target.path} failed: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
      try {
        await ctx.budget.markWritten(target.path);
      } catch (e) {
        console.error('asset tools: could not record the written file', e);
      }
      return {
        ok: true,
        path: target.path,
        costUsd: 0,
        estimated: false,
        provider: built.tool === 'ffmpeg' ? 'ffmpeg' : 'imagemagick',
      };
    }
    return fail(`no free name like ${a.output} could be taken.`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export const InspectArgs = {
  path: z
    .string()
    .min(1)
    .describe(
      'The project file to read, relative to the project folder: a picture, audio, video or .glb model.',
    ),
};

export type InspectResult =
  | { ok: true; info: Record<string, string | number> }
  | { ok: false; message: string };

const GlbJson = z.object({
  meshes: z.array(z.unknown()).optional(),
  materials: z.array(z.unknown()).optional(),
  animations: z.array(z.unknown()).optional(),
  nodes: z.array(z.unknown()).optional(),
});

/** Counts from a .glb: the 12-byte header, then the JSON chunk. */
export function parseGlb(b: Uint8Array): InspectResult {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.byteLength < 20 || v.getUint32(0, true) !== 0x46546c67)
    return { ok: false, message: 'Not a .glb file (no glTF header).' };
  const jsonLen = v.getUint32(12, true);
  if (v.getUint32(16, true) !== 0x4e4f534a || 20 + jsonLen > b.byteLength)
    return { ok: false, message: 'The .glb has no readable JSON chunk.' };
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(b.subarray(20, 20 + jsonLen)));
  } catch {
    return { ok: false, message: 'The .glb JSON chunk is not valid JSON.' };
  }
  const g = GlbJson.safeParse(json);
  if (!g.success)
    return { ok: false, message: 'The .glb JSON chunk is not a glTF scene.' };
  return {
    ok: true,
    info: {
      format: 'glb',
      version: v.getUint32(4, true),
      meshes: g.data.meshes?.length ?? 0,
      materials: g.data.materials?.length ?? 0,
      animations: g.data.animations?.length ?? 0,
      nodes: g.data.nodes?.length ?? 0,
      bytes: b.byteLength,
    },
  };
}

/** Duration and stream facts from `ffmpeg -hide_banner -i` stderr. */
export function parseFfmpegInfo(stderr: string): InspectResult {
  if (!/^Input #0/m.test(stderr))
    return { ok: false, message: 'ffmpeg could not read this file.' };
  const info: Record<string, string | number> = {};
  const d = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  if (d !== null)
    info.durationSeconds =
      Math.round(
        (Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3])) * 100,
      ) / 100;
  const br = /bitrate: (\d+) kb\/s/.exec(stderr);
  if (br !== null) info.bitrateKbps = Number(br[1]);
  const fmt = /^Input #0, (.+?), from /m.exec(stderr);
  if (fmt !== null) info.container = fmt[1];
  for (const line of stderr.split('\n')) {
    const v =
      /Stream #\d+:\d+.*?: Video: (\w+)[^\n]*?, (\d{2,5})x(\d{2,5})/.exec(line);
    if (v !== null && !('videoCodec' in info)) {
      info.videoCodec = v[1];
      info.width = Number(v[2]);
      info.height = Number(v[3]);
      const fps = /(\d+(?:\.\d+)?) fps/.exec(line);
      if (fps !== null) info.fps = Number(fps[1]);
    }
    const au =
      /Stream #\d+:\d+.*?: Audio: (\w+)[^\n]*?, (\d+) Hz, ([^,\n]+)/.exec(line);
    if (au !== null && !('audioCodec' in info)) {
      info.audioCodec = au[1];
      info.sampleRateHz = Number(au[2]);
      info.channels = au[3].trim();
    }
  }
  return { ok: true, info };
}

export async function inspectMedia(
  ctx: AssetToolContext,
  a: { path: string },
  signal: AbortSignal,
): Promise<InspectResult> {
  const r = await resolveInput(ctx, a.path);
  if (!r.ok) return { ok: false, message: r.message };
  const e = ext(r.real);
  if (e === 'glb') {
    if (ctx.readFile === undefined)
      return { ok: false, message: 'Files cannot be read here.' };
    try {
      return parseGlb(await ctx.readFile(r.real, MAX_GLB_BYTES));
    } catch (err) {
      return {
        ok: false,
        message: `${a.path} could not be read: ${err instanceof Error ? err.message : String(err)}.`,
      };
    }
  }
  const kind = kindOf(r.real);
  if (kind === null)
    return {
      ok: false,
      message: `${a.path} is not a picture, audio, video or .glb file.`,
    };
  if (UNSAFE_PATH.test(r.real))
    return {
      ok: false,
      message: `${a.path} has a character media tools cannot take safely. Rename it.`,
    };
  const media = ctx.media;
  const tool: MediaTool = kind === 'image' ? 'magick' : 'ffmpeg';
  const bin = media?.find(tool) ?? null;
  if (media === undefined || bin === null)
    return { ok: false, message: MEDIA_MISSING };
  const run = await media.run(
    bin,
    kind === 'image'
      ? ['identify', '-format', '%w %h %m %[channels]', `${r.real}[0]`]
      : ['-hide_banner', '-i', r.real],
    { cwd: ctx.cwd, timeoutMs: MAGICK_RUN_TIMEOUT_MS, signal },
  );
  if (kind === 'video' || kind === 'audio') return parseFfmpegInfo(run.stderr);
  if (run.code !== 0)
    return { ok: false, message: `ImageMagick could not read ${a.path}.` };
  const m = /^(\d+) (\d+) (\S+) (.+)$/.exec(run.stdout.trim());
  if (m === null)
    return { ok: false, message: `ImageMagick could not read ${a.path}.` };
  return {
    ok: true,
    info: {
      width: Number(m[1]),
      height: Number(m[2]),
      format: m[3].toLowerCase(),
      channels: m[4],
    },
  };
}
