import { open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { imageMime } from '../../../shared/harness/chatFiles';
import { isInside, normalize } from '../../../shared/harness/paths';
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
  return readChunk(path, offset);
}

// Beyond the session folder, allow only the exact raster image linked in
// an assistant message. This grants no directory, editor or write access.
export async function readChatPreview(
  path: string,
  cwd: string,
  offset: number,
  messages: () => Promise<readonly { kind: string; text?: string }[]>,
) {
  if (
    !imageMime(path) ||
    !path.startsWith('/') ||
    path !== normalize(path) ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  )
    throw new Error('Invalid image request.');
  if (!isInside(path, cwd)) {
    for (const item of await messages()) {
      if (item.kind !== 'assistant' || !item.text) continue;
      for (const link of item.text.matchAll(
        /\]\((?:<([^>]+)>|([^\s)]+))(?=[\s)])/g,
      )) {
        let ref = (link.at(1) ?? link.at(2) ?? '')
          .replace(/^file:\/\/(?:localhost)?(?=\/)/i, '')
          .replace(/[?#].*$/, '');
        try {
          ref = decodeURIComponent(ref);
        } catch {
          continue;
        }
        if (normalize(ref.startsWith('/') ? ref : cwd + '/' + ref) !== path)
          continue;
        // A link written relative to a child repo can also be opened
        // from a session rooted at its parent workspace.
        if (
          ref.startsWith('../') &&
          !(await realpath(path).catch(() => null))
        ) {
          const local = normalize(cwd + '/' + ref.slice(3));
          if (isInside(local, cwd)) return readChunk(local, offset);
        }
        return readChunk(path, offset);
      }
    }
    throw new Error('Image is not linked in this session.');
  }
  return readChunk(path, offset);
}

async function readChunk(path: string, offset: number) {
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
