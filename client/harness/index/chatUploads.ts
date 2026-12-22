import { constants, realpathSync } from 'node:fs';
import { mkdir, open, realpath, rename } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  CHUNK_BYTES,
  FileSession,
  FileChunk,
  type ChatFile,
} from '../../../shared/harness/chatFiles';

export function uploadDirectory(session: string, file: ChatFile) {
  return join(
    realpathSync(homedir()),
    '.ugly-code',
    'attachments',
    FileSession.parse(session),
    file.id,
  );
}

export async function uploadChunk(session: string, raw: unknown) {
  const part = FileChunk.parse(raw);
  const bytes = Buffer.from(part.data, 'base64');
  const offset = part.offset + bytes.length;
  if (
    bytes.length !== Math.min(CHUNK_BYTES, part.size - part.offset) ||
    !bytes.length ||
    part.offset % CHUNK_BYTES
  )
    throw new Error('Invalid upload size.');
  const dir = uploadDirectory(session, part);
  if (!part.offset) {
    await mkdir(join(dir, '..'), { recursive: true, mode: 0o700 });
    await mkdir(dir, { mode: 0o700 });
  }
  if ((await realpath(dir)) !== dir) throw new Error('Invalid upload folder.');
  const temp = join(dir, '.partial');
  const fd = await open(
    temp,
    constants.O_WRONLY |
      constants.O_NOFOLLOW |
      (part.offset ? 0 : constants.O_CREAT | constants.O_EXCL),
    0o600,
  );
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size !== part.offset)
      throw new Error('Upload interrupted. Please retry.');
    const { bytesWritten } = await fd.write(
      bytes,
      0,
      bytes.length,
      part.offset,
    );
    if (bytesWritten !== bytes.length) throw new Error('Incomplete upload.');
  } finally {
    await fd.close();
  }
  if (offset === part.size) await rename(temp, join(dir, part.name));
  return { offset };
}
