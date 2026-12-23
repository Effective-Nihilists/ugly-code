// How a text file opens in the file popup: Markdown in the rich editor, HTML rendered with
// Source beside it, JSON as a tree with Source beside it, everything else as Source (the editor).
// JSON that does not parse falls back to Source with a note.
export type FileView = 'markdown' | 'preview' | 'tree' | 'source';

export interface FileViews {
  views: FileView[];
  initial: FileView;
  note?: string;
}

function ext(path: string): string {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase();
}

export type JsonParse =
  { ok: true; value: unknown } | { ok: false; error: string };

export function parseJson(text: string): JsonParse {
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function isHtmlPath(path: string): boolean {
  const e = ext(path);
  return e === 'html' || e === 'htm';
}

/** .md, .markdown and .mdx: rendered with the chat's markdown renderer. */
export function isMarkdownPath(path: string): boolean {
  const e = ext(path);
  return e === 'md' || e === 'markdown' || e === 'mdx';
}

// Open diagrams in the same reader as chat. The visual editor can normalize
// unsupported nodes (notably raw SVG) even before the first edit.
export function preferMarkdownPreview(text: string): boolean {
  return /^ {0,3}(?:<svg[\s>]|(?:`{3,}|~{3,})[ \t]*(?:mermaid|mmd|svg|dot|graphviz|math|latex|katex|tex)\b)/im.test(
    text,
  );
}

export function fileViews(path: string, text: string): FileViews {
  if (isMarkdownPath(path))
    return {
      views: ['markdown', 'source', 'preview'],
      initial: preferMarkdownPreview(text) ? 'preview' : 'markdown',
    };
  if (isHtmlPath(path))
    return { views: ['preview', 'source'], initial: 'preview' };
  if (ext(path) === 'json') {
    const r = parseJson(text);
    if (r.ok) return { views: ['tree', 'source'], initial: 'tree' };
    return {
      views: ['source'],
      initial: 'source',
      note: `This JSON does not parse, so it opens as source: ${r.error}`,
    };
  }
  return { views: ['source'], initial: 'source' };
}

export const VIEW_LABEL: Record<FileView, string> = {
  markdown: 'Markdown',
  preview: 'Preview',
  tree: 'Tree',
  source: 'Source',
};
