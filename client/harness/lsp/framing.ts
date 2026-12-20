// LSP base-protocol framing (task side): `Content-Length: <bytes>\r\n\r\n<json>`.
// Pure and byte-accurate: lengths count UTF-8 bytes, never characters.
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function encodeMessage(json: string): Uint8Array {
  const body = encoder.encode(json);
  const head = encoder.encode(`Content-Length: ${body.length}\r\n\r\n`);
  const out = new Uint8Array(head.length + body.length);
  out.set(head, 0);
  out.set(body, head.length);
  return out;
}

const SEPARATOR = [13, 10, 13, 10];

function headerEnd(buf: Uint8Array): number {
  for (let i = 0; i + 3 < buf.length; i++) {
    if (
      buf[i] === SEPARATOR[0] &&
      buf[i + 1] === SEPARATOR[1] &&
      buf[i + 2] === SEPARATOR[2] &&
      buf[i + 3] === SEPARATOR[3]
    ) {
      return i;
    }
  }
  return -1;
}

export class MessageReader {
  private buf: Uint8Array = new Uint8Array(0);

  /** Feed a stdout chunk; returns every complete message body it finished. */
  push(chunk: Uint8Array): string[] {
    if (chunk.length > 0) {
      const next = new Uint8Array(this.buf.length + chunk.length);
      next.set(this.buf, 0);
      next.set(chunk, this.buf.length);
      this.buf = next;
    }
    const out: string[] = [];
    for (;;) {
      const end = headerEnd(this.buf);
      if (end < 0) break;
      const header = decoder.decode(this.buf.subarray(0, end));
      const m = /^content-length:\s*(\d+)\s*$/im.exec(header);
      if (!m) {
        // No usable length: drop this header block and resync.
        this.buf = this.buf.slice(end + 4);
        continue;
      }
      const len = Number(m[1]);
      const start = end + 4;
      if (this.buf.length < start + len) break;
      out.push(decoder.decode(this.buf.subarray(start, start + len)));
      this.buf = this.buf.slice(start + len);
    }
    return out;
  }
}
