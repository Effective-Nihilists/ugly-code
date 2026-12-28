import { z } from 'zod';

// Parse both ends independently. Never let a request path replace the host.
export function loopbackUrl(raw: string): URL | null {
  if (
    !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?=[/?#]|$)/i.test(
      raw,
    ) ||
    Array.from(raw).some((c) => c.charCodeAt(0) <= 32 || c === '\\')
  )
    return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.port === '0') return null;
    return url;
  } catch {
    return null;
  }
}

export const PREVIEW_SUFFIX = '-preview.ugly.bot';
export const PREVIEW_LIFETIME = 30 * 60_000;
export const PREVIEW_IDLE = 5 * 60_000;
export const PreviewGrant = z.object({ id: z.uuid(), ticket: z.uuid() });
export const HostGrant = PreviewGrant.extend({ hostKey: z.uuid() });
export type PreviewGrant = z.infer<typeof PreviewGrant>;
export const PreviewAction = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('start'),
    url: z.string().max(4096),
    approvedOrigin: z.string().max(128),
  }),
  z.object({ action: z.literal('desktop'), id: z.uuid() }),
  z.object({ action: z.literal('stop'), id: z.uuid() }),
]);
export type PreviewAction = z.infer<typeof PreviewAction>;

export const FilePart = z.object({
  data: z.string().max(80 * 1024),
  size: z
    .number()
    .int()
    .min(0)
    .max(32 * 1024 * 1024),
  mtime: z.number(),
});
export const ReadPart = z.object({
  path: z.string().min(1).max(4096),
  offset: z
    .number()
    .int()
    .min(0)
    .max(32 * 1024 * 1024),
});
export function previewOrigin(id: string) {
  return 'https://' + id + PREVIEW_SUFFIX;
}
export function sourceLocation(path: string) {
  const match =
    /(?:#L|:)([1-9]\d{0,7})(?:(?:C|:)([1-9]\d{0,7}))?(?:-L?\d+)?$/i.exec(path);
  return match
    ? {
        path: path.slice(0, match.index),
        line: Number(match[1]),
        column: match[2] ? Number(match[2]) : undefined,
      }
    : { path, line: undefined, column: undefined };
}

// Both ends of the relay apply this list. WASM apps read the declared
// same-origin endpoints from the module response before making API calls.
// Cookies, login grants and arbitrary local headers stay on the computer.
export const previewResponseHeaders = [
  'content-type',
  'content-range',
  'accept-ranges',
  'content-language',
  'last-modified',
  'etag',
  'content-disposition',
  'ugly-json-post',
  'ugly-binary-post',
  'ugly-long-requests',
] as const;

// Bounded messages on a separate, short-lived socket. Never put website
// traffic, cookies or form bodies on the session notification channel.
const seq = z.number().int().positive();
const headers = z.record(z.string(), z.string());
const data = z.string().max(384 * 1024);
const socketData = z.object({
  kind: z.literal('message'),
  seq,
  data,
  binary: z.boolean(),
});
const end = z.object({ kind: z.literal('end'), seq });
export const FromBrowser = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('request'),
    seq,
    path: z.string().max(8192),
    method: z.enum([
      'GET',
      'HEAD',
      'POST',
      'PUT',
      'DELETE',
      'PATCH',
      'OPTIONS',
    ]),
    headers,
    body: data.optional(),
  }),
  z.object({
    kind: z.literal('upgrade'),
    seq,
    path: z.string().max(8192),
    protocols: z.array(z.string()).max(12),
    headers,
  }),
  socketData,
  end,
]);
export const FromDesktop = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('response'),
    seq,
    status: z.number().int().min(200).max(599),
    headers,
  }),
  z.object({ kind: z.literal('chunk'), seq, data }),
  z.object({ kind: z.literal('upgraded'), seq, protocol: z.string() }),
  z.object({ kind: z.literal('failure'), seq }),
  socketData,
  end,
]);
export type FromDesktop = z.infer<typeof FromDesktop>;
export type FromBrowser = z.infer<typeof FromBrowser>;
export function encodeBytes(bytes: Uint8Array) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192)
    s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}
export function decodeBytes(data: string) {
  return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
}
