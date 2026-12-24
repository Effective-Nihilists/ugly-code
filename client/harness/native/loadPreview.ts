import { MEDIA_CAP_BYTES, mediaKindForPath } from './mediaKind';
// Read a bounded preview of a file through the native fs facade. The facade has no
// range read, so we stat first and refuse anything over the size caps rather than
// pulling a large file into memory.
import { native } from 'ugly-app/native';
import type { AssetKind } from '../assets/sessionAssets';

export type Preview =
  | { type: 'text'; text: string; truncated: boolean }
  | { type: 'image'; url: string }
  | { type: 'video'; url: string }
  | { type: 'audio'; url: string }
  | { type: 'model3d'; size: number }
  | { type: 'none'; reason: string };

export const MAX_TEXT_FILE = 5 * 1024 * 1024;
export const MAX_IMAGE_FILE = 10 * 1024 * 1024;
export const MAX_AUDIO_FILE = 20 * 1024 * 1024;

const AUDIO_MIME: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
};

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
};

function mimeFor(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return IMAGE_MIME[ext] ?? 'application/octet-stream';
}

export async function loadPreview(
  path: string,
  kind: AssetKind,
  maxBytes = 65536,
  maxImageBytes = MAX_IMAGE_FILE,
): Promise<Preview> {
  try {
    const st = await native.fs.stat(path);
    if (!st.isFile) return { type: 'none', reason: 'not a file' };
    if (kind === 'video') {
      const media = mediaKindForPath(path);
      if (media?.kind !== 'video')
        return { type: 'none', reason: 'no preview' };
      if (st.size > MEDIA_CAP_BYTES.video)
        return { type: 'none', reason: 'too large' };
      const data = await native.fs.readFileBytes(path);
      return {
        type: 'video',
        url: URL.createObjectURL(
          new Blob([data.slice().buffer], { type: media.mime }),
        ),
      };
    }
    if (kind === 'pdf') return { type: 'none', reason: 'no preview' };
    // No viewer (three.js rendering is banned): a size line and Open in Studio.
    if (kind === 'model3d') return { type: 'model3d', size: st.size };
    if (kind === 'audio') {
      if (st.size > MAX_AUDIO_FILE)
        return { type: 'none', reason: 'too large' };
      const data = await native.fs.readFileBytes(path);
      const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
      const blob = new Blob([data.slice().buffer], {
        type: AUDIO_MIME[ext] ?? 'audio/mpeg',
      });
      return { type: 'audio', url: URL.createObjectURL(blob) };
    }
    if (kind === 'image') {
      if (st.size > maxImageBytes) return { type: 'none', reason: 'too large' };
      const data = await native.fs.readFileBytes(path);
      const blob = new Blob([data.slice().buffer], { type: mimeFor(path) });
      return { type: 'image', url: URL.createObjectURL(blob) };
    }
    if (st.size > MAX_TEXT_FILE) return { type: 'none', reason: 'too large' };
    const all = await native.fs.readFileBytes(path);
    const head = all.subarray(0, maxBytes + 1);
    if (head.includes(0)) return { type: 'none', reason: 'binary' };
    const truncated = head.length > maxBytes;
    let text = new TextDecoder().decode(head.subarray(0, maxBytes));
    // A cut inside a multi-byte character decodes to U+FFFD at the end; drop it.
    if (truncated && text.endsWith('\uFFFD')) text = text.slice(0, -1);
    return { type: 'text', text, truncated };
  } catch {
    return { type: 'none', reason: 'unreadable' };
  }
}
