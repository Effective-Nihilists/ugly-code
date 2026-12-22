import { z } from 'zod';

// Base64 plus the request envelope must fit a 48 KiB phone call.
export const CHUNK_BYTES = 30 * 1024;
export const MAX_CHAT_BYTES = 64 * 1024 * 1024;
export const MAX_CHAT_FILES = 20;
// Bound encoded model input separately from streamed desktop storage.
export const NATIVE_BUDGET = 20 * 1024 * 1024;
export function nativeFiles(files: ChatFile[], modalities: readonly string[]) {
  let remaining = NATIVE_BUDGET;
  return files.map((file) => {
    const kind = imageMime(file.name)
      ? 'image'
      : /\.pdf$/i.test(file.name)
        ? 'document'
        : /\.(mp3|wav)$/i.test(file.name)
          ? 'audio'
          : undefined;
    if (
      !kind ||
      !modalities.includes(kind) ||
      file.size > remaining ||
      (kind === 'image' && file.size > 5 * 1024 * 1024)
    )
      return undefined;
    remaining -= file.size;
    return kind;
  });
}
export const FileSession = z.string().regex(/^[\w-]{1,128}$/);
export const ChatFile = z.object({
  id: z.uuid(),
  name: z
    .string()
    .regex(/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,99}$/u)
    .refine((s) => new TextEncoder().encode(s).length <= 220),
  size: z.number().int().positive().max(MAX_CHAT_BYTES),
});
export type ChatFile = z.infer<typeof ChatFile>;
export function attachmentName(name: string): string {
  return name
    .normalize()
    .replace(/[^\p{L}\p{N}_. -]/gu, '_')
    .replace(/^[. ]+/, '_');
}
export const FileChunk = ChatFile.extend({
  offset: z.number().int().nonnegative().max(MAX_CHAT_BYTES),
  data: z
    .string()
    .min(4)
    .max((CHUNK_BYTES * 4) / 3)
    .regex(/^[a-zA-Z0-9+/]+={0,2}$/),
});
export type FileChunk = z.infer<typeof FileChunk>;
export const FileAck = z.object({
  offset: z.number().int().positive().max(MAX_CHAT_BYTES),
});

export function imageMime(name: string) {
  switch (name.split('.').pop()?.toLowerCase()) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    default:
      return undefined;
  }
}

// A real path also works for providers without native document blocks.
// Keep the same string through the queue, provider echo and history replay.
export function fileMessage(text: string, session: string, files: ChatFile[]) {
  return [
    text.trim(),
    ...files.map(
      (f) =>
        `[Attached file: ~/.ugly-code/attachments/${session}/${f.id}/${f.name} (${f.size} bytes)]`,
    ),
  ]
    .filter(Boolean)
    .join('\n');
}

export function splitFiles(message: string) {
  const files: (ChatFile & { session: string })[] = [];
  const text = message.replace(
    /^\[Attached file: ~\/\.ugly-code\/attachments\/([\w-]{1,128})\/([\da-fA-F-]{36})\/([^/\n]{1,100}) \((\d{1,8}) bytes\)\]$/gm,
    (line: string, session: string, id: string, name: string, size: string) => {
      const parsed = ChatFile.safeParse({ id, name, size: Number(size) });
      if (!parsed.success) return line;
      files.push({ ...parsed.data, session });
      return '';
    },
  );
  return { text: files.length ? text.trim() : text, files };
}

// External clients may supply opaque provider IDs, inline base64 or file
// paths. Preserve the user-visible references without retaining binary data.
export const UserPart = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
  path: z.string().optional(),
  name: z.string().optional(),
  title: z.string().optional(),
  url: z.string().optional(),
});
export function userPartText(
  parts: z.infer<typeof UserPart>[],
  separator = '\n',
) {
  const text = parts
    .map((p) => p.text)
    .filter((s): s is string => s !== undefined)
    .join(separator);
  const { files } = splitFiles(text);
  const labels: string[] = [];
  for (const part of parts) {
    const type = part.type?.toLowerCase().replaceAll('_', '');
    if (!type || type === 'text' || type === 'inputtext') continue;
    const path =
      part.path ??
      (part.url && /^https?:\/\//.test(part.url) ? part.url : undefined);
    const label = part.name ?? part.title;
    if (type === 'skill' && label && text.split(/\s+/, 1)[0] === '$' + label)
      continue;
    if (type === 'skill' || type === 'mention') {
      labels.push(
        [type === 'skill' ? 'Skill' : 'Mention', label, path]
          .filter(Boolean)
          .join(' · '),
      );
      continue;
    }
    const kind = type.endsWith('image')
      ? 'Image'
      : type.endsWith('audio')
        ? 'Audio'
        : type === 'document'
          ? 'Document'
          : null;
    if (!kind) continue;
    const own = files.findIndex((f) =>
      kind === 'Image'
        ? imageMime(f.name)
        : kind === 'Document'
          ? /\.pdf$/i.test(f.name)
          : /\.(mp3|wav)$/i.test(f.name),
    );
    if (own >= 0) {
      files.splice(own, 1);
      continue;
    }
    labels.push(
      [kind, label, path ?? 'Preview unavailable'].filter(Boolean).join(' · '),
    );
  }
  return [text, ...labels].filter(Boolean).join('\n');
}
