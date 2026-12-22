import { constants, realpathSync } from 'node:fs';
import {
  mkdir,
  open,
  realpath,
  rename,
  stat as fileStat,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { basename, join } from 'node:path';
import {
  CHUNK_BYTES,
  FileSession,
  FileChunk,
  ChatFile,
  attachmentName,
  MAX_CHAT_BYTES,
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

// The remote host resolves the source inside the session before staging it.
// Copy on that computer, without transferring the file through the phone.
export async function attachDesktopFile(session: string, path: string) {
  const source = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await source.stat();
    if (!stat.isFile() || !stat.size || stat.size > MAX_CHAT_BYTES)
      throw new Error('Choose a non-empty file up to 64 MiB.');
    const file = ChatFile.parse({
      id: randomUUID(),
      name: attachmentName(basename(path)),
      size: stat.size,
    });
    const dir = uploadDirectory(session, file);
    await mkdir(join(dir, '..'), { recursive: true, mode: 0o700 });
    await mkdir(dir, { mode: 0o700 });
    if ((await realpath(dir)) !== dir)
      throw new Error('Invalid attachment folder.');
    const dest = await open(join(dir, file.name), 'wx', 0o600);
    try {
      await pipeline(
        source.createReadStream({ end: file.size - 1 }),
        dest.createWriteStream(),
      );
      if ((await fileStat(join(dir, file.name))).size !== file.size)
        throw new Error('File changed. Please try again.');
    } finally {
      await dest.close();
    }
    return file;
  } finally {
    await source.close();
  }
}
