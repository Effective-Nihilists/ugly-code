import { v } from './theme';
export function binaryMime(name: string) {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const mime: Record<string, string> = {
    pdf: 'application/pdf',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mov: 'video/quicktime',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    svg: 'image/svg+xml',
    avif: 'image/avif',
  };
  return mime[ext] ?? 'application/octet-stream';
}
export function BinaryContent({
  url,
  name,
  type,
}: {
  url: string;
  name: string;
  type: string;
}) {
  return (
    <>
      <a
        data-id="preview-download"
        download={name}
        href={url}
        style={{ padding: 12, color: v('accent') }}
      >
        Download {name}
      </a>
      {type === 'application/pdf' ? (
        <iframe
          title={name}
          data-id="preview-pdf"
          src={url}
          style={{ border: 0, flex: 1 }}
        />
      ) : type.startsWith('image/') ? (
        <img
          alt={name}
          src={url}
          style={{ objectFit: 'contain', minHeight: 0, flex: 1 }}
        />
      ) : type.startsWith('video/') || type.startsWith('audio/') ? (
        <video
          controls
          playsInline
          src={url}
          style={{ minHeight: 0, flex: 1 }}
        />
      ) : null}
    </>
  );
}
