// The HTML preview renders through srcdoc in a sandboxed iframe, which cannot load
// files from disk. So relative scripts, stylesheets and images that sit next to the
// file (or below its folder) are read and inlined as data URLs; `./support.js` works.
// References that leave the file's folder, absolute paths and remote URLs are left
// as they are: a page can never pull an unrelated file off the disk into itself.
import { normalize } from '../../../shared/harness/paths';

export const MAX_INLINE_ASSETS = 40;
export const MAX_INLINE_BYTES = 4 * 1024 * 1024;

const MIME: Record<string, string> = {
  js: 'text/javascript',
  mjs: 'text/javascript',
  css: 'text/css',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
};

function mimeOf(path: string): string | null {
  const q = path.split(/[?#]/)[0];
  const dot = q.lastIndexOf('.');
  return dot < 0 ? null : (MIME[q.slice(dot + 1).toLowerCase()] ?? null);
}

function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Tag attributes that load an asset: script src, link href, img/source src. */
const REF =
  /<(script|link|img|source)\b([^>]*?)\s(src|href)\s*=\s*(["'])([^"']*)\4/gi;

export async function inlineHtmlAssets(
  html: string,
  filePath: string,
  read: (abs: string) => Promise<Uint8Array | null>,
): Promise<string> {
  const dir = filePath.slice(0, filePath.lastIndexOf('/'));
  const refs: { rel: string; abs: string }[] = [];
  for (const m of html.matchAll(REF)) {
    const rel = m[5];
    if (
      rel === '' ||
      /^[a-z][a-z0-9+.-]*:/i.test(rel) ||
      rel.startsWith('/') ||
      rel.startsWith('#')
    )
      continue;
    if (mimeOf(rel) === null) continue;
    const abs = normalize(`${dir}/${rel.split(/[?#]/)[0]}`);
    if (!abs.startsWith(`${dir}/`)) continue;
    if (!refs.some((r) => r.rel === rel)) refs.push({ rel, abs });
    if (refs.length >= MAX_INLINE_ASSETS) break;
  }
  const urls = new Map<string, string>();
  let budget = MAX_INLINE_BYTES;
  for (const r of refs) {
    const bytes = await read(r.abs).catch(() => null);
    if (bytes === null || bytes.length > budget) continue;
    budget -= bytes.length;
    urls.set(
      r.rel,
      `data:${mimeOf(r.rel) ?? 'application/octet-stream'};base64,${base64(bytes)}`,
    );
  }
  if (urls.size === 0) return html;
  return html.replace(
    REF,
    (
      all: string,
      tag: string,
      mid: string,
      attr: string,
      q: string,
      rel: string,
    ) => {
      const url = urls.get(rel);
      return url === undefined ? all : `<${tag}${mid} ${attr}=${q}${url}${q}`;
    },
  );
}
