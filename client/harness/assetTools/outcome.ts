// What an asset tool returns, and what it runs with. No SDK imports here, so tools stay
// testable without an MCP server.
import type { BlenderRunner } from './blender';
import type { AssetBudget, Reservation } from './budget';
import type { MediaRunner } from './mediaBin';
import type { WriteMode } from './nodeFs';
import type { UglyBotRequest } from './uglybot';
import type { resolveWriteTarget } from './writeTarget';

export type ToolOutcome =
  | {
      ok: true;
      path: string;
      costUsd: number;
      estimated: boolean;
      provider: string;
      note?: string;
    }
  | { ok: false; message: string };

/**
 * The app server (code.ugly.bot, or the dev server) with the user's session token,
 * for reference image uploads. Absent when the task was started without them.
 * The token is a secret: never log it or put it in a message.
 */
export interface AppLink {
  origin: string;
  token: string;
  fetch: typeof fetch;
}

export interface AssetToolContext {
  cwd: string;
  budget: AssetBudget;
  request: UglyBotRequest;
  fetchBytes(url: string, signal: AbortSignal): Promise<Uint8Array>;
  /** 'new' must fail with EEXIST when the name is taken (O_EXCL); 'replace' swaps the file in by rename. */
  writeFile(path: string, bytes: Uint8Array, mode: WriteMode): Promise<void>;
  target: Omit<
    Parameters<typeof resolveWriteTarget>[2],
    'overwrite' | 'wasWritten'
  >;
  /** Resolves once the current turn's snapshot is taken (or at once when `signal` aborts); awaited before any file is written. */
  beforeWrite(signal: AbortSignal): Promise<void>;
  progress(message: string, pct?: number): void;
  /** Reads a file the caller already resolved inside the project; rejects one over maxBytes or not a regular file. */
  readFile?(path: string, maxBytes: number): Promise<Uint8Array>;
  /** Bundled ffmpeg / ImageMagick; absent where none can run. */
  media?: MediaRunner;
  /** A system Blender for blender_run; absent where none can run. */
  blender?: BlenderRunner;
  app?: AppLink;
  /** True while the session is in plan mode: nothing may be spent or written then. */
  planMode?(): boolean;
}

/**
 * Run `fn` as a running job on the spend view: its progress updates the job and goes to
 * ctx.progress (the MCP progress notification); the job ends however `fn` ends.
 */
export async function runJob<T>(
  ctx: AssetToolContext,
  r: Reservation,
  label: string,
  fn: (progress: (message: string, pct?: number) => void) => Promise<T>,
): Promise<T> {
  ctx.budget.jobStart({ id: r.id, kind: r.kind, label: label.slice(0, 200) });
  const progress = (message: string, pct?: number): void => {
    ctx.budget.jobUpdate(r.id, {
      stage: message,
      ...(pct !== undefined ? { progress: pct } : {}),
    });
    ctx.progress(message, pct);
  };
  try {
    return await fn(progress);
  } finally {
    ctx.budget.jobEnd(r.id);
  }
}
