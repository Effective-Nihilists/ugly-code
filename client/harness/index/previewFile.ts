import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { join, isAbsolute, normalize } from 'node:path';
import { homedir } from 'node:os';
import { isInside, samePath } from '../../../shared/harness/paths';
import { ReadPart, FilePart } from '../../../shared/harness/preview';
import { FileSession } from '../../../shared/harness/chatFiles';

// Only a workspace file, a private upload for this session, or the exact
// output of a successful write. A mention in prose never grants file access.
export async function readPreviewFile(
  sessionId: string,
  cwd: string,
  raw: unknown,
  writes: () => Promise<string[]>,
) {
  const { path, offset } = ReadPart.parse(raw);
  if (!isAbsolute(path) || normalize(path) !== path || path.includes('\0'))
    throw new Error('Invalid preview path.');
  const attachments = join(
    homedir(),
    '.ugly-code',
    'attachments',
    FileSession.parse(sessionId),
  );
  const root = isInside(path, cwd)
    ? cwd
    : isInside(path, attachments)
      ? attachments
      : null;
  if (!root && !(await writes()).some((p) => samePath(p, path)))
    throw new Error(
      'This file is outside the session. Ask the agent to save a copy in the project.',
    );
  const resolved = await realpath(path);
  // macOS exposes these system aliases. Never follow a replaced parent
  // directory of a recorded output to an unrelated location.
  const canonicalOutput =
    process.platform === 'darwin' && /^\/(tmp|var)\//.test(path)
      ? '/private' + path
      : path;

  if (
    root
      ? !isInside(resolved, await realpath(root))
      : !samePath(resolved, canonicalOutput)
  )
    throw new Error('This link points outside the permitted files.');
  const file = await open(
    resolved,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const st = await file.stat();
    if (!st.isFile() || st.size > 32 * 1024 * 1024 || offset > st.size)
      throw new Error('Preview requires a regular file up to 32 MB.');
    const buf = Buffer.alloc(Math.min(60 * 1024, st.size - offset));
    const { bytesRead } = await file.read(buf, 0, buf.length, offset);
    return FilePart.parse({
      size: st.size,
      mtime: st.mtimeMs,
      data: buf.toString('base64', 0, bytesRead),
    });
  } finally {
    await file.close();
  }
}
