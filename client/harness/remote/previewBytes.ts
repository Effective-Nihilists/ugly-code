import { FilePart } from '../../../shared/harness/preview';
import { pageRelay } from './remoteClient';
export async function previewBytes(
  computerId: string,
  sessionId: string,
  path: string,
  signal?: AbortSignal,
  limit = 32 * 1024 * 1024,
) {
  let bytes: Uint8Array<ArrayBuffer> | undefined;
  let mtime = 0;
  let offset = 0;
  do {
    signal?.throwIfAborted();
    const part = await pageRelay().call(
      computerId,
      'previewFile',
      { sessionId, payload: { path, offset } },
      FilePart,
    );
    if (part.size > limit)
      throw new Error('File is too large for this preview.');
    if (!bytes) {
      bytes = new Uint8Array(part.size);
      mtime = part.mtime;
    }
    const chunk = Uint8Array.from(atob(part.data), (c) => c.charCodeAt(0));
    if (
      bytes.length !== part.size ||
      mtime !== part.mtime ||
      (!chunk.length && part.size) ||
      offset + chunk.length > bytes.length
    )
      throw new Error('The file changed. Reopen it to try again.');
    bytes.set(chunk, offset);
    offset += chunk.length;
  } while (offset < bytes.length);
  return { bytes, mtime };
}
