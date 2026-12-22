import { z } from 'zod';

export const OutputBlockSchema = z.object({
  kind: z.enum(['text', 'json', 'image', 'audio', 'resource', 'notice']),
  text: z.string(),
  href: z.string().optional(),
  mime: z.string().optional(),
  ref: z.string().optional(),
});
export type OutputBlock = z.infer<typeof OutputBlockSchema>;
export const OutputRequest = z.object({
  ref: z.uuid(),
  offset: z.number().int().nonnegative(),
});
export const OutputChunk = z.object({
  data: z.string().min(1),
  size: z
    .number()
    .positive()
    .int()
    .max(10 * 1024 * 1024),
});

const secretKey =
  /(?:password|passwd|secret|token|api[_-]?key|authorization|cookie|signature|private[_-]?key|credential)/i;
export function scrub(text: string): string {
  return text
    .replace(
      /-----BEGIN [^\r\n-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n-]*PRIVATE KEY-----|$)/g,
      '[redacted]',
    )
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
    .replace(
      /((?:\b[\w-]{0,64}(?:password|passwd|secret|token|api[_-]?key|authorization|cookie|signature|private[_-]?key|credential)[\w-]{0,64})["']?\s*[:=]\s*["']?)(?:bearer\s+|basic\s+)?[^\s,"'&]+/gi,
      '$1[redacted]',
    )
    .replace(
      /(--(?:api[-_]key|token|password|secret)\s+)(?:"[^"]*"|'[^']*'|\S+)/gi,
      '$1[redacted]',
    )
    .replace(/\b(Bearer|Basic)\s+[^\s,"']+/gi, '$1 [redacted]')
    .replace(
      /\b(?:sk-[\w-]{16,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|AKIA[A-Z0-9]{16})\b/g,
      '[redacted]',
    )
    .replace(/data:[^\s,]+;base64,[\w+/=]+/gi, '[inline data]');
}
export function cleanInput(
  obj: Record<string, unknown>,
): Record<string, unknown> {
  function clean(v: unknown, depth: number): unknown {
    if (depth > 24) return '[nested value omitted]';
    if (typeof v === 'string') return scrub(v);
    if (Array.isArray(v)) return v.map((x) => clean(x, depth + 1));
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [
          k,
          secretKey.test(k) ? '[redacted]' : clean(x, depth + 1),
        ]),
      );
    return v;
  }
  return clean(obj, 0) as Record<string, unknown>;
}
export function destinations(text: string): string[] {
  return [
    ...new Set(
      Array.from(text.matchAll(/https?:\/\/[^\s<>"'\x60]+/gi), (m) =>
        m[0]
          .replace(/[.,;:!?]+$/, '')
          .replace(/\)+$/, (tail) => (m[0].includes('(') ? tail : '')),
      ).filter((x) => !x.includes('[redacted]')),
    ),
  ];
}
