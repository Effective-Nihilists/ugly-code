import {
  cleanInput,
  destinations,
  scrub,
  type OutputBlock,
} from '../../shared/harness/richOutput';

// Only the host task supplies a writer. Events, snapshots and logs carry opaque
// references, never binary bodies. Reducer tests may run without a host.
let store:
  | ((value: string, encoding: 'utf8' | 'base64') => string | undefined)
  | undefined;
export function installOutputStore(writer: NonNullable<typeof store>) {
  store = writer;
}
function record(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}
function str(...values: unknown[]) {
  return (
    values.find((v): v is string => typeof v === 'string' && v.length > 0) ?? ''
  );
}
function richBlock(raw: unknown): OutputBlock[] {
  if (typeof raw === 'string') return [{ kind: 'text', text: scrub(raw) }];
  const b = record(raw),
    src = record(b.source),
    resource = record(b.resource);
  const type = str(b.type);
  if (
    [
      'thinking',
      'redacted_thinking',
      'encrypted_content',
      'reasoning',
    ].includes(type)
  )
    return [];
  const label = scrub(
    str(
      b.name,
      b.title,
      b.filename,
      resource.name,
      b.document_title,
      b.tool_name,
    ),
  );
  const uri = str(
    b.url,
    b.uri,
    resource.uri,
    src.url,
    b.imageUrl,
    b.audioUrl,
    b.image_url,
    b.audio_url,
  );
  const dataUrl = /^data:([\w+./-]+);base64,/.exec(uri);
  const href = /^data:/i.test(uri) ? '' : scrub(uri);
  const data = dataUrl
    ? uri.slice(dataUrl[0].length)
    : str(src.data, b.data, resource.blob);
  const mime = str(
    src.media_type,
    b.mimeType,
    resource.mimeType,
    dataUrl?.[1],
  ).toLowerCase();
  if (data || /^(?:input_?)?(?:image|audio|document)$/i.test(type)) {
    const kind = /^image\/(png|jpeg|webp|gif|avif)$/.test(mime)
      ? 'image'
      : /^audio\/(mpeg|mp3|wav|ogg|webm|mp4|aac|flac)$/.test(mime)
        ? 'audio'
        : 'resource';
    const ref = data ? store?.(data, 'base64') : undefined;
    const name = (label || mime || type).slice(0, 512);
    return [
      {
        kind,
        text:
          name +
          (data && !ref
            ? ' (unavailable or over 10 MiB)'
            : !data && !href
              ? ' (unavailable)'
              : ''),
        ...(ref ? { ref } : {}),
        mime,
        ...(href ? { href } : {}),
      },
    ];
  }
  const text = str(b.text, resource.text, b.cited_text);
  const blocks: OutputBlock[] = [];
  if (text || href || label)
    blocks.push({
      kind: href ? 'resource' : 'text',
      text: scrub([label, text].filter(Boolean).join('\n') || href),
      ...(href ? { href } : {}),
    });
  if (Array.isArray(b.citations))
    blocks.push(
      ...b.citations.flatMap((c) =>
        richBlock({ ...record(c), citations: undefined }),
      ),
    );
  if (!blocks.length)
    blocks.push({
      kind: 'notice',
      text:
        'Unavailable ' +
        (type.replace(/[^\w-]/g, '').slice(0, 60) || 'content'),
    });
  return blocks;
}
export function toolOutput(
  content: unknown,
  structured?: unknown,
  tail = false,
) {
  const blocks = (
    Array.isArray(content) ? content : content == null ? [] : [content]
  ).flatMap(richBlock);
  if (structured != null)
    blocks.push({
      kind: 'json',
      text: JSON.stringify(cleanInput({ value: structured }).value, null, 2),
    });
  const links = [
    ...new Set(
      blocks.flatMap((b) => destinations(b.text + '\n' + (b.href ?? ''))),
    ),
  ];
  const text = blocks
    .filter((b) => b.kind === 'text')
    .map((b) => b.text)
    .join('\n');
  const preview =
    tail && text.length > 2000 ? '…' + text.slice(-1999) : text.slice(0, 2000);
  let remaining = 2000;
  for (const b of blocks) {
    if (b.text.length > remaining && b.mime === undefined) {
      const ref = store?.(b.text, 'utf8');
      b.text =
        (tail
          ? '…' + b.text.slice(-Math.max(1, remaining))
          : b.text.slice(0, remaining) + '…') +
        (ref ? '' : ' (full output unavailable)');
      if (ref) b.ref = ref;
    }
    remaining = Math.max(0, remaining - b.text.length);
  }
  return {
    ...(preview ? { resultText: preview } : {}),
    ...(links.length ? { links } : {}),
    ...(blocks.length &&
    !(
      blocks.length === 1 &&
      blocks[0].kind === 'text' &&
      !blocks[0].ref &&
      blocks[0].text === preview
    )
      ? { blocks }
      : {}),
  };
}
