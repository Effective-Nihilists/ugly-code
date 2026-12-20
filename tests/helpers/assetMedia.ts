// Test doubles for the asset tools' media runner (magick) and the app server upload.
import { writeFile } from 'node:fs/promises';
import { vi } from 'vitest';
import type { MediaRunner } from '../../client/harness/assetTools/mediaBin';
import type { AppLink } from '../../client/harness/assetTools/outcome';

/** Real PNG / JPEG / WebP signatures, padded. */
export const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4,
]);
export const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

/**
 * A fake magick: records every argv and writes `output` (default: a small PNG) to the
 * last argument's path (`fmt:/path`), as the real one would. An `info:` run writes
 * nothing and prints `info` (default: "False", the answer for a picture with transparency).
 */
export function fakeMedia(
  o: {
    missing?: boolean;
    output?: Uint8Array;
    code?: number;
    info?: string;
  } = {},
): MediaRunner & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    find: () => (o.missing === true ? null : '/fake/magick'),
    run: vi.fn(async (_bin: string, argv: string[]) => {
      calls.push(argv);
      const last = argv[argv.length - 1] ?? '';
      if (last === 'info:')
        return { code: o.code ?? 0, stdout: o.info ?? 'False', stderr: '' };
      const out = last.slice(last.indexOf(':') + 1);
      if ((o.code ?? 0) === 0) await writeFile(out, o.output ?? PNG_BYTES);
      return { code: o.code ?? 0, stdout: '', stderr: o.code ? 'boom' : '' };
    }),
  };
}

export interface UploadCall {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  bytes: number;
}

/** A fake app server: PUT /_upload answers `{ key, url, size, contentType }`, or `status`. */
export function fakeApp(
  o: { status?: number; body?: unknown } = {},
): AppLink & { uploads: UploadCall[] } {
  const uploads: UploadCall[] = [];
  let n = 0;
  const f = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const body = init?.body;
    const bytes =
      body instanceof Uint8Array
        ? body.byteLength
        : body instanceof Blob
          ? body.size
          : 0;
    uploads.push({
      url: typeof input === 'string' ? input : input.toString(),
      method: init?.method,
      headers,
      bytes,
    });
    n++;
    const status = o.status ?? 200;
    const reply = o.body ?? {
      key: `u1/${String(n)}-ref.png`,
      url: `https://cdn.test/temp/u1/${String(n)}-ref.png`,
      size: bytes,
      contentType: headers['content-type'] ?? '',
    };
    return new Response(JSON.stringify(reply), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  return {
    origin: 'https://code.test',
    token: 'secret-token',
    fetch: f,
    uploads,
  };
}
