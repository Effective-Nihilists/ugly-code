import { open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { codexHomeDir } from './codexSessions';

// The phone supplies a leaf name, never a filesystem path. Keep the encoded
// reply below the relay's 90 KiB frame limit.
export async function readGeneratedImage(
  sessionId: string,
  name: string,
  offset: number,
) {
  if (
    !/^[\w-]+$/.test(sessionId) ||
    !/^[\w-]+\.png$/.test(name) ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  )
    throw new Error('Invalid image request.');
  const home = await realpath(codexHomeDir(process.env, homedir()));
  const path = join(home, 'generated_images', sessionId, name);
  if ((await realpath(path)) !== path) throw new Error('Invalid image path.');
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const st = await file.stat();
    if (!st.isFile() || st.size > 10 * 1024 * 1024 || offset >= st.size)
      throw new Error('Image unavailable.');
    const buffer = Buffer.alloc(Math.min(st.size - offset, 60 * 1024));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
    return { data: buffer.toString('base64', 0, bytesRead), size: st.size };
  } finally {
    await file.close();
  }
}
