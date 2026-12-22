import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { lstatSync, realpathSync, constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import {
  imageMime,
  nativeFiles,
  MAX_CHAT_FILES,
  splitFiles,
} from '../../../shared/harness/chatFiles';
import { uploadDirectory } from '../index/chatUploads';

function checkedFiles(text: string, session: string) {
  const { files } = splitFiles(text);
  if (files.length > MAX_CHAT_FILES)
    throw new Error(`Send up to ${MAX_CHAT_FILES} files at a time.`);
  return files.map((file) => {
    const path = join(uploadDirectory(session, file), file.name);
    try {
      if (file.session === session && realpathSync(path) === path) {
        const stat = lstatSync(path);
        if (stat.isFile() && stat.size === file.size) return { path, file };
      }
    } catch {
      /* Missing, moved or unreadable upload. */
    }
    throw new Error(`${file.name} is unavailable. Please attach it again.`);
  });
}

export function codexInput(
  text: string,
  session: string,
  modalities: readonly string[] = ['image'],
) {
  const input: (
    | { type: 'text'; text: string; text_elements: never[] }
    | { type: 'localAudio' | 'localImage'; path: string }
  )[] = [{ type: 'text', text, text_elements: [] }];
  const files = checkedFiles(text, session);
  const native = nativeFiles(
    files.map((f) => f.file),
    modalities,
  );
  for (const [i, { path }] of files.entries()) {
    if (native[i] === 'image') input.push({ type: 'localImage', path });
    else if (native[i] === 'audio') input.push({ type: 'localAudio', path });
  }
  return input;
}

export async function claudeContent(
  text: string,
  session: string,
): Promise<SDKUserMessage['message']['content']> {
  const files = checkedFiles(text, session);
  if (!files.length) return text;
  interface Encoded<M> {
    type: 'base64';
    media_type: M;
    data: string;
  }
  const blocks: (
    | { type: 'text'; text: string }
    | {
        type: 'image';
        source: Encoded<NonNullable<ReturnType<typeof imageMime>>>;
      }
    | { type: 'document'; title: string; source: Encoded<'application/pdf'> }
  )[] = [{ type: 'text', text }];
  const native = nativeFiles(
    files.map((f) => f.file),
    ['image', 'document'],
  );
  for (const [i, { path, file }] of files.entries()) {
    if (!native[i]) continue;
    const media = imageMime(file.name);
    if (!media && !/\.pdf$/i.test(file.name)) continue;
    const fd = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const bytes = Buffer.alloc(file.size);
      const { bytesRead } = await fd.read(bytes, 0, file.size, 0);
      if (bytesRead !== file.size)
        throw new Error(`${file.name} is incomplete.`);
      const data = bytes.toString('base64');
      if (media)
        blocks.push({
          type: 'image',
          source: { type: 'base64', media_type: media, data },
        });
      else
        blocks.push({
          type: 'document',
          title: file.name,
          source: { type: 'base64', media_type: 'application/pdf', data },
        });
    } finally {
      await fd.close();
    }
  }
  return blocks;
}
