// The bundled media tools (ffmpeg, ImageMagick) Studio installs under ~/.ugly-studio/binaries
// once a page asks for them (useMediaTools). Located with ugly-app's findTool, run with
// execFile and an argv array: never through a shell.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BINARIES_ROOT, findTool } from 'ugly-app/native/server/binaries';

export type MediaTool = 'ffmpeg' | 'magick';

export const MEDIA_MISSING =
  'Media tools are still installing in Ugly Studio. Try again in a minute.';

/** Longest one ImageMagick run may take. */
export const MAGICK_TIMEOUT_MS = 60_000;
/** Most a tool may print before it is cut off. */
const MAX_OUTPUT = 4 * 1024 * 1024;

export function findMediaTool(
  t: MediaTool,
  find: typeof findTool = findTool,
): string | null {
  return t === 'ffmpeg'
    ? find(BINARIES_ROOT, 'ffmpeg')
    : find(BINARIES_ROOT, 'imagemagick', 'magick');
}

export interface ToolRun {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run a binary with an argv array (no shell). A non-zero exit, a timeout or an abort resolves with a non-zero code. */
export function runTool(
  bin: string,
  argv: string[],
  o: { cwd: string; timeoutMs: number; signal: AbortSignal },
): Promise<ToolRun> {
  return new Promise((resolve) => {
    execFile(
      bin,
      argv,
      {
        cwd: o.cwd,
        timeout: o.timeoutMs,
        signal: o.signal,
        maxBuffer: MAX_OUTPUT,
        windowsHide: true,
        encoding: 'utf8',
      },
      (err, stdout, stderr) => {
        if (err === null) {
          resolve({ code: 0, stdout, stderr });
          return;
        }
        const code =
          typeof err.code === 'number' && err.code !== 0 ? err.code : 1;
        resolve({ code, stdout, stderr: stderr || err.message });
      },
    );
  });
}

/** How the asset tools find and run media binaries (faked in tests). */
export interface MediaRunner {
  find(t: MediaTool): string | null;
  run: typeof runTool;
}

export function nodeMediaRunner(): MediaRunner {
  return { find: (t) => findMediaTool(t), run: runTool };
}

export type RasterFormat = 'png' | 'jpeg' | 'webp';

export const RASTER_EXT: Record<RasterFormat, string> = {
  png: 'png',
  jpeg: 'jpg',
  webp: 'webp',
};

export const RASTER_MIME: Record<RasterFormat, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

/** The format the bytes really are (by signature), or null when not PNG, JPEG or WebP. */
export function sniffRaster(b: Uint8Array): RasterFormat | null {
  const at = (i: number, ...xs: number[]): boolean =>
    xs.every((x, j) => b[i + j] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'jpeg';
  // "RIFF" .... "WEBP"
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50))
    return 'webp';
  return null;
}

/**
 * Run ImageMagick on bytes: they are written to a private temp folder, converted with
 * `ops`, and the output read back. Formats are named explicitly on both sides
 * (`png:in.png`), so magick never guesses a coder from the content. Throws on failure.
 */
/** Whether a PNG has no transparent pixel at all (ImageMagick's %[opaque]). Null when it cannot tell. */
export async function magickIsOpaque(
  media: MediaRunner,
  bin: string,
  png: Uint8Array,
  signal: AbortSignal,
): Promise<boolean | null> {
  const dir = await mkdtemp(join(tmpdir(), 'ugly-code-media-'));
  try {
    const src = join(dir, 'in.png');
    await writeFile(src, png);
    const r = await media.run(
      bin,
      [`png:${src}`, '-format', '%[opaque]', 'info:'],
      { cwd: dir, timeoutMs: MAGICK_TIMEOUT_MS, signal },
    );
    if (r.code !== 0) return null;
    const v = r.stdout.trim().toLowerCase();
    return v === 'true' ? true : v === 'false' ? false : null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function magickConvert(
  media: MediaRunner,
  bin: string,
  input: { bytes: Uint8Array; format: RasterFormat },
  ops: string[],
  out: RasterFormat,
  signal: AbortSignal,
  timeoutMs = MAGICK_TIMEOUT_MS,
): Promise<Uint8Array> {
  const dir = await mkdtemp(join(tmpdir(), 'ugly-code-media-'));
  try {
    const src = join(dir, `in.${RASTER_EXT[input.format]}`);
    const dst = join(dir, `out.${RASTER_EXT[out]}`);
    await writeFile(src, input.bytes);
    const r = await media.run(
      bin,
      [`${input.format}:${src}`, ...ops, `${out}:${dst}`],
      { cwd: dir, timeoutMs, signal },
    );
    if (r.code !== 0) {
      const why = r.stderr.trim().split('\n').slice(-3).join(' ').slice(0, 300);
      throw new Error(
        `ImageMagick failed (exit ${String(r.code)})${why === '' ? '' : `: ${why}`}`,
      );
    }
    return new Uint8Array(await readFile(dst));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
