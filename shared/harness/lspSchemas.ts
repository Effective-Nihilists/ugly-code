// Contract between the editor page and the harness-lsp Studio host task.
// Both sides safeParse. Key format: see lspKey.
import { z } from 'zod';

export const LSP_TASK_ID = 'harness-lsp';
export const LspServerIdSchema = z.enum([
  'typescript',
  'pyright',
  'css',
  'html',
  'json',
  'csharp',
  'gopls',
  'rust-analyzer',
  'clangd',
  'sourcekit',
]);
export const LspStateSchema = z.enum([
  'installing',
  'starting',
  'ready',
  'stopped',
  'error',
  'unavailable',
]);
export const LspOpenRequestSchema = z.object({
  serverId: LspServerIdSchema,
  root: z.string(),
  /** Restart the server even when it runs (Retry). */
  fresh: z.boolean().optional(),
  /** One page load. Each page gets its own server: an LSP server takes one client. */
  client: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});
export const LspOpenReplySchema = z.object({
  key: z.string(),
  state: LspStateSchema,
  detail: z.string().optional(),
});
export const LspSendRequestSchema = z.object({
  key: z.string(),
  message: z.string(),
});
export const LspOkReplySchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
});
/** Task event 'lsp'. */
export const LspMessageEventSchema = z.object({
  key: z.string(),
  message: z.string(),
});
/** Task event 'status'. */
export const LspStatusEventSchema = z.object({
  key: z.string(),
  serverId: LspServerIdSchema,
  state: LspStateSchema,
  detail: z.string().optional(),
});
export const LspStatusReplySchema = z.object({
  servers: z.array(LspStatusEventSchema),
  home: z.string(),
});

export type LspServerId = z.infer<typeof LspServerIdSchema>;
export type LspState = z.infer<typeof LspStateSchema>;
export type LspOpenRequest = z.infer<typeof LspOpenRequestSchema>;
export type LspOpenReply = z.infer<typeof LspOpenReplySchema>;
export type LspStatusEvent = z.infer<typeof LspStatusEventSchema>;

/** The key of a server: `${serverId}:${root}`, plus `#${client}` for a page's own. */
export function lspKey(
  req: Pick<LspOpenRequest, 'serverId' | 'root' | 'client'>,
): string {
  const own = req.client === undefined ? '' : `#${req.client}`;
  return `${req.serverId}:${req.root}${own}`;
}
