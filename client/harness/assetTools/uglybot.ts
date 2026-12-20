// ugly.bot ops over the host's shared, authenticated socket. Every response is
// zod-parsed; a rejected request or a response of the wrong shape is an AssetOpError.
import type { z } from 'zod';

export type UglyBotRequest = (
  op: string,
  input: unknown,
  signal?: AbortSignal,
) => Promise<unknown>;

/** rejected: the request itself failed. shape: it answered, but not in the expected shape (likely charged). */
export type AssetOpErrorKind = 'rejected' | 'shape';

export class AssetOpError extends Error {
  constructor(
    readonly op: string,
    message: string,
    readonly kind: AssetOpErrorKind = 'rejected',
  ) {
    super(message);
    this.name = 'AssetOpError';
  }
}

export async function callOp<S extends z.ZodType>(
  req: UglyBotRequest,
  op: string,
  input: unknown,
  schema: S,
  signal?: AbortSignal,
): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await req(op, input, signal);
  } catch (e) {
    throw new AssetOpError(
      op,
      e instanceof Error ? e.message : String(e),
      'rejected',
    );
  }
  const r = schema.safeParse(raw);
  if (!r.success) {
    console.error(
      `asset tools: ${op} returned an unexpected shape`,
      r.error.issues,
    );
    throw new AssetOpError(
      op,
      `ugly.bot ${op} returned an unexpected response`,
      'shape',
    );
  }
  return r.data;
}
