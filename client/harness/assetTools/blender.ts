// blender_run: run a Python script in a system-installed Blender (background mode, factory
// settings). Unlike the other asset tools it is not auto-allowed: it runs code, so it goes
// through canUseTool and is approved like Bash. The script is written to a private temp
// file and Blender is started with an argv array (no shell); it is killed on timeout and
// on abort, and the temp folder is always removed.
import { spawn } from 'node:child_process';
import { access, constants, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { resolveInput } from './media';
import type { AssetToolContext } from './outcome';

export const BLENDER_CANDIDATES = [
  '/Applications/Blender.app/Contents/MacOS/Blender',
];
export const BLENDER_MISSING =
  'Blender is not installed. Install it from blender.org (or put blender on PATH) and try again.';

/** Most of Blender's output handed back to the agent (the end of it). */
export const BLENDER_OUTPUT_CHARS = 8_000;

export const BlenderArgs = {
  script: z
    .string()
    .min(1)
    .max(50_000)
    .describe(
      'Python (bpy) to run in Blender, in background mode with factory settings. It runs with the project folder as the working directory and may write files anywhere in the project; print what you want to see.',
    ),
  file: z
    .string()
    .optional()
    .describe(
      'A .blend file (or other file Blender opens) in the project to load first, relative to the project folder.',
    ),
  timeoutSeconds: z
    .number()
    .int()
    .min(10)
    .max(1800)
    .default(300)
    .describe('Kill Blender after this many seconds (default 300).'),
};
export type BlenderArgsT = z.infer<z.ZodObject<typeof BlenderArgs>>;

export type BlenderResult =
  { ok: true; output: string } | { ok: false; message: string };

/** The app bundle first, then `blender` on PATH. */
export async function findBlender(
  exists: (p: string) => Promise<boolean>,
  which: (n: string) => Promise<string | null>,
): Promise<string | null> {
  for (const c of BLENDER_CANDIDATES) if (await exists(c)) return c;
  return which('blender');
}

export interface BlenderRun {
  code: number;
  /** The last BLENDER_OUTPUT_CHARS of stdout and stderr together. */
  output: string;
  timedOut: boolean;
  aborted: boolean;
}

/** How blender_run finds and runs Blender (faked in tests). */
export interface BlenderRunner {
  find(): Promise<string | null>;
  run(
    bin: string,
    argv: string[],
    o: { cwd: string; timeoutMs: number; signal: AbortSignal },
  ): Promise<BlenderRun>;
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await access(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function whichOnPath(name: string): Promise<string | null> {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', ''] : [''];
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir === '') continue;
    for (const e of exts) {
      const p = join(dir, name + e);
      if (await fileExists(p)) return p;
    }
  }
  return null;
}

/** Spawn with an argv array; SIGKILL on timeout or abort. Resolves (never rejects) once the process is gone. */
export function runBlenderProcess(
  bin: string,
  argv: string[],
  o: { cwd: string; timeoutMs: number; signal: AbortSignal },
): Promise<BlenderRun> {
  return new Promise((resolve) => {
    let tail = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;
    const keep = (b: Buffer): void => {
      tail = (tail + b.toString('utf8')).slice(-BLENDER_OUTPUT_CHARS);
    };
    const done = (code: number): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      o.signal.removeEventListener('abort', onAbort);
      resolve({ code, output: tail, timedOut, aborted });
    };
    const child = spawn(bin, argv, {
      cwd: o.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const onAbort = (): void => {
      aborted = true;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, o.timeoutMs);
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (e) => {
      tail = `${tail}${e.message}`.slice(-BLENDER_OUTPUT_CHARS);
      done(1);
    });
    child.on('close', (code) => {
      done(code ?? 1);
    });
    if (o.signal.aborted) onAbort();
    else o.signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function nodeBlenderRunner(): BlenderRunner {
  return {
    find: () => findBlender(fileExists, whichOnPath),
    run: runBlenderProcess,
  };
}

/** blender -b [file] --factory-startup --python-exit-code 1 --python <script>: a Python error then exits non-zero. */
export function buildBlenderArgv(
  file: string | null,
  script: string,
): string[] {
  return [
    '-b',
    ...(file !== null ? [file] : []),
    '--factory-startup',
    '--python-exit-code',
    '1',
    '--python',
    script,
  ];
}

export async function blenderRun(
  ctx: AssetToolContext,
  a: BlenderArgsT,
  signal: AbortSignal,
): Promise<BlenderResult> {
  const fail = (message: string): BlenderResult => ({
    ok: false,
    message: `Blender did not run: ${message}`,
  });
  const runner = ctx.blender;
  if (runner === undefined) return { ok: false, message: BLENDER_MISSING };
  const bin = await runner.find();
  if (bin === null) return { ok: false, message: BLENDER_MISSING };
  let file: string | null = null;
  if (a.file !== undefined) {
    const r = await resolveInput(ctx, a.file);
    if (!r.ok) return fail(r.message);
    file = r.real;
  }
  // The script may change any file in the project: the turn's snapshot comes first.
  await ctx.beforeWrite(signal);
  if (signal.aborted) return fail('the turn was stopped.');
  const dir = await mkdtemp(join(tmpdir(), 'ugly-code-blender-'));
  try {
    const scriptPath = join(dir, 'script.py');
    await writeFile(scriptPath, a.script, { mode: 0o600 });
    ctx.progress('Running Blender', 0.1);
    const run = await runner.run(bin, buildBlenderArgv(file, scriptPath), {
      cwd: ctx.cwd,
      timeoutMs: a.timeoutSeconds * 1000,
      signal,
    });
    const tail =
      run.output === ''
        ? ''
        : `\nLast output:\n${run.output.slice(-BLENDER_OUTPUT_CHARS)}`;
    if (run.aborted)
      return {
        ok: false,
        message: `Blender was killed because the turn was stopped. Files the script already wrote may be partial.${tail}`,
      };
    if (run.timedOut)
      return {
        ok: false,
        message: `Blender was killed after ${String(a.timeoutSeconds)} seconds (timeout). Files the script already wrote may be partial.${tail}`,
      };
    if (run.code !== 0)
      return {
        ok: false,
        message: `Blender failed (exit ${String(run.code)}).${tail}`,
      };
    return { ok: true, output: run.output };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
