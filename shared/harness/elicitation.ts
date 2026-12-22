import { z } from 'zod';

const field = z.object({
  title: z.string().optional(),
  description: z.string().optional(),
  type: z.enum(['string', 'integer', 'number', 'boolean', 'array']).optional(),
  format: z.string().optional(),
  writeOnly: z.boolean().optional(),
  enum: z.array(z.string()).optional(),
  oneOf: z
    .array(z.object({ const: z.string(), title: z.string().optional() }))
    .optional(),
  items: z
    .object({
      enum: z.array(z.string()).optional(),
      anyOf: z.array(z.object({ const: z.string() })).optional(),
    })
    .optional(),
  minimum: z.number().optional(),
  maximum: z.number().optional(),
  minLength: z.number().optional(),
  maxLength: z.number().optional(),
  minItems: z.number().optional(),
  maxItems: z.number().optional(),
  default: z
    .union([z.string(), z.boolean(), z.number(), z.array(z.string())])
    .optional(),
});
const form = z.object({
  properties: z.record(z.string(), field).default({}),
  required: z.array(z.string()).default([]),
});
export function fieldsFor(schema: unknown) {
  const parsed = form.safeParse(schema ?? {});
  if (!parsed.success) return null;
  const { properties, required } = parsed.data;
  if (required.some((k) => !Object.hasOwn(properties, k))) return null;
  return Object.entries(properties).map(([name, f]) => ({
    ...f,
    name,
    required: required.includes(name),
    secret:
      f.writeOnly === true ||
      f.format === 'password' ||
      /password|secret|token|api.?key/i.test(name),
    options:
      f.enum ??
      f.oneOf?.map((x) => x.const) ??
      f.items?.enum ??
      f.items?.anyOf?.map((x) => x.const) ??
      (f.type === 'boolean' ? ['true', 'false'] : undefined),
  }));
}
export function formContent(
  schema: unknown,
  answers: Record<string, string> = {},
) {
  const fields = fieldsFor(schema);
  if (!fields) return null;
  const values: Record<string, string | boolean | number | string[]> =
    Object.create(null) as Record<string, string | boolean | number | string[]>;
  for (const f of fields) {
    const s = Object.hasOwn(answers, f.name) ? answers[f.name] : undefined;
    if (s === undefined || s === '') {
      if (f.required) return null;
      continue;
    }
    if (f.type === 'array') {
      const a = s.split(',').map((v) => v.trim());
      if (
        a.some((v) => !f.options?.includes(v)) ||
        a.length < (f.minItems ?? 0) ||
        a.length > (f.maxItems ?? Infinity)
      )
        return null;
      values[f.name] = a;
      continue;
    }
    if (f.options && !f.options.includes(s)) return null;
    if (f.type === 'number' || f.type === 'integer') {
      const n = Number(s);
      if (
        !s.trim() ||
        !Number.isFinite(n) ||
        (f.type === 'integer' && !Number.isSafeInteger(n)) ||
        n < (f.minimum ?? -Infinity) ||
        n > (f.maximum ?? Infinity)
      )
        return null;
      values[f.name] = n;
    } else if (f.type === 'boolean') values[f.name] = s === 'true';
    else {
      if (s.length < (f.minLength ?? 0) || s.length > (f.maxLength ?? Infinity))
        return null;
      values[f.name] = s;
    }
  }
  return values;
}
export function safeAuthUrl(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  try {
    const u = new URL(value);
    if (u.protocol === 'https:' && !u.username && !u.password) return u.href;
  } catch {
    return;
  }
  return;
}
export { scrub as maskDetails } from './richOutput';
