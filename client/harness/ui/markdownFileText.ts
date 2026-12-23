import { parseMarkdown, type MdastNode } from 'ugly-app/markdown/shared';

function images(text: string) {
  const result: Extract<MdastNode, { type: 'image' }>[] = [];
  function visit(node: MdastNode): void {
    if (node.type === 'image') result.push(node);
    if ('children' in node) node.children.forEach(visit);
  }
  visit(parseMarkdown(text));
  return result;
}

// The rich editor resolves image destinations against a synthetic web root.
// Preserve the actual relative path (including ../, query and fragment) on
// export. Operate on image nodes so examples in code fences stay literal.
export function preserveImagePaths(source: string, next: string): string {
  if (!source.includes('![') || !next.includes('![')) return next;
  const originals = new Map<string, string[]>();
  for (const image of images(source)) {
    if (!image.position || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(image.url))
      continue;
    const original = source.slice(
      image.position.start.offset,
      image.position.end.offset,
    );
    if (!original.startsWith('![')) continue;
    try {
      const url = new URL(image.url, 'https://example.org');
      const key = JSON.stringify([
        image.alt,
        image.title,
        url.pathname + url.search,
      ]);
      const list = originals.get(key) ?? [];
      list.push(original);
      originals.set(key, list);
    } catch {
      /* Malformed references are left as emitted. */
    }
  }
  if (!originals.size) return next;
  let cursor = 0;
  const parts: string[] = [];
  for (const image of images(next)) {
    if (!image.position) continue;
    const key = JSON.stringify([image.alt, image.title, image.url]);
    const original = originals.get(key)?.shift();
    const { start, end } = image.position;
    if (!original || !next.startsWith('![', start.offset)) continue;
    parts.push(next.slice(cursor, start.offset), original);
    cursor = end.offset;
  }
  return parts.join('') + next.slice(cursor);
}
