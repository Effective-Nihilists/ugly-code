import { z } from 'zod';
import { ChatItemSchema } from './schemas';

export const HistoryRequest = z.object({
  before: z.string().min(1).max(1024),
  exact: z.boolean().optional(),
});
export const HistoryPage = z.object({
  items: z.array(ChatItemSchema),
  more: z.boolean(),
});
export type HistoryPage = z.infer<typeof HistoryPage>;
export const ChunkRequest = z.union([
  HistoryRequest.extend({ agent: z.string().min(1).max(200).optional() }),
  z.object({
    token: z.uuid(),
    offset: z.number().int().nonnegative(),
  }),
]);
export const HistoryChunk = z.object({
  token: z.string(),
  text: z.string(),
  done: z.boolean(),
});

export async function readChunks(
  call: (
    p: z.infer<typeof ChunkRequest>,
  ) => Promise<z.infer<typeof HistoryChunk>>,
  before: string,
  exact = false,
  agent?: string,
) {
  let chunk = await call({ before, exact, ...(agent ? { agent } : {}) });
  let json = chunk.text;
  while (!chunk.done) {
    if (!chunk.text.length || json.length > 32 * 1024 * 1024)
      throw new Error('History page too large. Open on the computer.');
    chunk = await call({ token: chunk.token, offset: json.length });
    json += chunk.text;
  }
  return HistoryPage.parse(JSON.parse(json));
}

/** One short-lived reader per session task or authorized computer link. */
export function pageTransfer() {
  const pages = new Map<
    string,
    { scope: string; json: string; expires: number }
  >();
  return async (
    req: z.infer<typeof ChunkRequest>,
    scope: string,
    read: (
      before: string,
      exact: boolean,
      agent?: string,
    ) => Promise<HistoryPage>,
  ) => {
    const now = Date.now();
    for (const [token, page] of pages)
      if (page.expires <= now) pages.delete(token);
    const token = 'token' in req ? req.token : globalThis.crypto.randomUUID();
    const offset = 'offset' in req ? req.offset : 0;
    const page =
      'before' in req
        ? {
            scope,
            json: JSON.stringify(
              await read(req.before, req.exact ?? false, req.agent),
            ),
            expires: now + 120000,
          }
        : pages.get(token);
    if (page?.scope !== scope) throw new Error('Page expired. Reload history.');
    const text = page.json.slice(offset, offset + 18000);
    const done = offset + text.length >= page.json.length;
    if (done) pages.delete(token);
    else if (!pages.has(token)) {
      if (page.json.length > 32 * 1024 * 1024)
        throw new Error('History page too large. Open on the computer.');
      if (pages.size >= 3) pages.delete([...pages.keys()][0] ?? '');
      pages.set(token, page);
    }
    return { text, done, token };
  };
}
