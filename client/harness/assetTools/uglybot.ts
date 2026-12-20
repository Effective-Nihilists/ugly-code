// ugly.bot ops over the host's shared, authenticated socket. Every response is
// zod-parsed; a rejected request or a response of the wrong shape is an AssetOpError.
import type { z } from 'zod';

export type UglyBotRequest = (
  op: string,
  input: unknown,
  signal?: AbortSignal,
) => Promise<unknown>;

export class AssetOpError extends Error {
  constructor(
    readonly op: string,
    message: string,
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
    throw new AssetOpError(op, e instanceof Error ? e.message : String(e));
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
    );
  }
  return r.data;
}
