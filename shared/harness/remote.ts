// Phone access relay protocol. A phone calls a method on a computer (or on one of
// its sessions); the server checks the computer is the caller's and pushes the
// frame to that same user's sockets; the computer link answers with a reply, and
// streams session events while a phone holds a lease. Every frame is validated
// with these schemas on the server, on the desktop and on the phone.
import { z } from 'zod';
import { ApprovalDecisionSchema, ProxyEventSchema, ProxySnapshotSchema } from './schemas';
import type { ChatItem, ProxySnapshot } from './types';

export const RELAY_TAG = 'ugly-code/1';

/** Calls on the computer itself (no session). */
export const COMPUTER_METHODS = ['list', 'start'] as const;
/** Calls on one session's proxy. The phone can do nothing else. */
export const SESSION_METHODS = ['attach', 'send', 'answer', 'interrupt', 'ping'] as const;
export type ComputerMethod = (typeof COMPUTER_METHODS)[number];
export type SessionMethod = (typeof SESSION_METHODS)[number];

/** A call is small (a prompt, an answer); replies and events can carry a snapshot.
 *  Both stay under the Node dev server's 100 KB JSON body limit. */
export const MAX_CALL_BYTES = 48 * 1024;
export const MAX_FRAME_BYTES = 90 * 1024;

export const ComputerIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{2,63}$/);
export const SessionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
/** callId / viewerId: random UUIDs minted by the phone. */
export const RelayIdSchema = z.string().regex(/^[A-Za-z0-9-]{8,64}$/);
export const ComputerNameSchema = z.string().trim().min(1).max(60);

export const RemoteCallInputSchema = z.object({
  computerId: ComputerIdSchema,
  callId: RelayIdSchema,
  viewerId: RelayIdSchema,
  sessionId: SessionIdSchema.optional(),
  method: z.enum([...COMPUTER_METHODS, ...SESSION_METHODS]),
  payload: z.unknown().optional(),
});
export type RemoteCallInput = z.infer<typeof RemoteCallInputSchema>;

export const RemoteReplyInputSchema = z.object({
  computerId: ComputerIdSchema,
  callId: RelayIdSchema,
  viewerId: RelayIdSchema,
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.string().max(2000).optional(),
});
export type RemoteReplyInput = z.infer<typeof RemoteReplyInputSchema>;

export const RemoteEventInputSchema = z.object({
  computerId: ComputerIdSchema,
  sessionId: SessionIdSchema,
  seq: z.number().int().nonnegative(),
  event: ProxyEventSchema,
});
export type RemoteEventInput = z.infer<typeof RemoteEventInputSchema>;

export const RelayFrameSchema = z.discriminatedUnion('kind', [
  RemoteCallInputSchema.extend({ r: z.literal(RELAY_TAG), kind: z.literal('call') }),
  RemoteReplyInputSchema.extend({ r: z.literal(RELAY_TAG), kind: z.literal('reply') }),
  RemoteEventInputSchema.extend({ r: z.literal(RELAY_TAG), kind: z.literal('event') }),
]);
export type RelayFrame = z.infer<typeof RelayFrameSchema>;

// ---- method payloads and results ----

export const SendPayloadSchema = z.object({ text: z.string().min(1).max(16_000) });
export const AnswerPayloadSchema = z.object({ approvalId: z.string().min(1).max(200), decision: ApprovalDecisionSchema });
export const PingPayloadSchema = z.object({ visible: z.boolean() });
export const StartPayloadSchema = z.object({ sessionId: SessionIdSchema });

/** What a view tells the proxy about itself. */
export const ViewerPingSchema = z.object({
  viewerId: z.string().min(1).max(80),
  visible: z.boolean(),
  remote: z.boolean().optional(),
});
export type ViewerPing = z.infer<typeof ViewerPingSchema>;

export const RemoteSessionRowSchema = z.object({
  sessionId: SessionIdSchema,
  title: z.string(),
  repo: z.string(),
  lastActive: z.number(),
  status: z.enum(['needs_you', 'working', 'idle', 'not_running']),
  pending: z.number().int().nonnegative(),
});
export type RemoteSessionRow = z.infer<typeof RemoteSessionRowSchema>;

export const RemoteListResultSchema = z.object({
  computer: z.object({ id: ComputerIdSchema, name: z.string() }),
  sessions: z.array(RemoteSessionRowSchema),
});
export type RemoteListResult = z.infer<typeof RemoteListResultSchema>;

export const RemoteSnapshotSchema = z.object({
  snap: ProxySnapshotSchema,
  seq: z.number().int().nonnegative(),
  trimmed: z.boolean(),
});
export type RemoteSnapshot = z.infer<typeof RemoteSnapshotSchema>;

export const RemoteComputerSchema = z.object({
  computerId: ComputerIdSchema,
  name: z.string(),
  lastSeen: z.number(),
});
export type RemoteComputer = z.infer<typeof RemoteComputerSchema>;

// ---- helpers ----

/** Readable, stable computer id: hostname slug plus 8 random base32 characters. */
export function makeComputerId(hostname: string, random: () => string): string {
  const slug = hostname
    .toLowerCase()
    .replace(/\.local$/, '')
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  const suffix = random()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 8)
    .padEnd(8, '0');
  return slug === '' ? `computer-${suffix}` : `${slug}-${suffix}`;
}

/** A readable default computer name from the hostname. */
export function defaultComputerName(hostname: string): string {
  const n = hostname.replace(/\.local$/, '').replace(/-/g, ' ').trim();
  return n === '' ? 'My computer' : n.slice(0, 60);
}

function cut(s: string | undefined, max: number): string | undefined {
  if (s === undefined || s.length <= max) return s;
  return `${s.slice(0, max)}...`;
}

/** Keep a snapshot small enough for a phone: the newest items, long tool output cut. */
export function trimSnapshot(
  s: ProxySnapshot,
  maxItems = 150,
  maxText = 2000,
): { snap: ProxySnapshot; trimmed: boolean } {
  let trimmed = s.items.length > maxItems;
  const items: ChatItem[] = s.items.slice(-maxItems).map((it) => {
    if (it.kind !== 'tool' || it.resultText === undefined || it.resultText.length <= maxText) return it;
    trimmed = true;
    return { ...it, resultText: cut(it.resultText, maxText) ?? '' };
  });
  if (!trimmed) return { snap: s, trimmed: false };
  return { snap: { ...s, items }, trimmed: true };
}

/** Bytes of a value as JSON (UTF-8). */
export function jsonBytes(v: unknown): number {
  return new TextEncoder().encode(JSON.stringify(v === undefined ? null : v)).length;
}
