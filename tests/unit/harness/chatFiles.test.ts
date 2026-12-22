import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeFile, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { queueStore } from '../../../client/harness/proxy/queueStore';
import { PendingQueue } from '../../../client/harness/proxy/pendingQueue';
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import {
  initialAdapterState,
  reduceSdkMessage,
} from '../../../client/harness/claude/adapter';
import {
  uploadChunk,
  attachDesktopFile,
  uploadDirectory,
} from '../../../client/harness/index/chatUploads';
import {
  claudeContent,
  codexInput,
} from '../../../client/harness/proxy/attachmentInputs';
import {
  CHUNK_BYTES,
  MAX_CHAT_BYTES,
  fileMessage,
  splitFiles,
  userPartText,
} from '../../../shared/harness/chatFiles';
import { MAX_CALL_BYTES } from '../../../shared/harness/remote';

let home: string;
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  homedir: () => home,
}));
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'chat-files-'));
});
afterEach(async () => rm(home, { recursive: true, force: true }));

describe('chat uploads', () => {
  it('copies a selected desktop file into the session attachment store', async () => {
    const path = join(home, 'receipt.pdf');
    await writeFile(path, 'abc');
    const file = await attachDesktopFile('session', path);
    await writeFile(path, 'changed');
    expect(file).toMatchObject({ name: 'receipt.pdf', size: 3 });
    expect(
      await readFile(join(uploadDirectory('session', file), file.name), 'utf8'),
    ).toBe('abc');
    await expect(attachDesktopFile('session', home)).rejects.toThrow();
  });
  it('preserves an attachment across disk queue reload, editing, and stop', async () => {
    const file = { id: randomUUID(), name: 'photo.png', size: 3 };
    await uploadChunk('session', { ...file, offset: 0, data: 'YWJj' });
    const storage = queueStore(home, 'codex');
    const first = new PendingQueue(storage, 'session');
    const original = fileMessage('', 'session', [file]);
    first.push(original);
    const reopened = new PendingQueue(storage, 'session');
    reopened.restore();
    const edited = fileMessage(
      'Look',
      'session',
      splitFiles(reopened.entries[0]).files,
    );
    reopened.edit({ index: 0, expected: [original], change: { text: edited } });
    const [stopped] = reopened.clear();
    expect(codexInput(stopped, 'session')).toMatchObject([
      { text: edited },
      { type: 'localImage' },
    ]);
    expect(storage.read('session')).toEqual([]);
  });
  it('keeps binary data off the relay message, queue and history and sends actual image blocks', async () => {
    const file = {
      id: randomUUID(),
      name: 'test 2.png',
      size: CHUNK_BYTES + 3,
    };
    const first = {
      ...file,
      offset: 0,
      data: Buffer.alloc(CHUNK_BYTES, 3).toString('base64'),
    };
    expect(JSON.stringify(first).length).toBeLessThan(MAX_CALL_BYTES);
    const message = fileMessage('', 'session', [file]);
    const { offset } = await uploadChunk('session', first);
    expect(() => codexInput(message, 'session')).toThrow(/unavailable/);
    await uploadChunk('session', { ...file, offset, data: 'YWJj' });
    const path = join(uploadDirectory('session', file), file.name);
    const data = (await readFile(path)).toString('base64');
    expect(data).toBe(first.data + 'YWJj');
    expect(splitFiles(message)).toEqual({
      text: '',
      files: [{ session: 'session', ...file }],
    });
    expect(codexInput(message, 'session')).toEqual([
      { type: 'text', text: message, text_elements: [] },
      { type: 'localImage', path },
    ]);
    expect(codexInput(message, 'session', ['text'])).toHaveLength(1);
    const content = await claudeContent(message, 'session');
    expect(content).toEqual([
      { type: 'text', text: message },
      {
        type: 'image',
        source: { type: 'base64', media_type: 'image/png', data },
      },
    ]);
    const s = reduceSdkMessage(initialAdapterState(), {
      type: 'user',
      uuid: 'u',
      message: { content },
    } as SDKMessage);
    expect(s.state.items.get('u')).toMatchObject({
      kind: 'user',
      text: message,
    });
    expect(() => codexInput(message, 'other')).toThrow(/unavailable/);
    await rm(path);
    await symlink(home, path);
    await expect(claudeContent(message, 'session')).rejects.toThrow(
      /unavailable/,
    );
  });
  it('supports PDFs, model-advertised audio, and ordinary file paths', async () => {
    const files = ['example.pdf', 'audio.wav', 'test.txt'].map((name) => ({
      id: randomUUID(),
      name,
      size: 3,
    }));
    for (const file of files)
      await uploadChunk('session', { ...file, offset: 0, data: 'YWJj' });
    const text = fileMessage('Look', 'session', files);
    expect(await claudeContent(text, 'session')).toMatchObject([
      { text },
      {
        type: 'document',
        source: { media_type: 'application/pdf', data: 'YWJj' },
      },
    ]);
    expect(codexInput(text, 'session', ['audio'])).toMatchObject([
      { text },
      { type: 'localAudio' },
    ]);
    expect(codexInput(text, 'session')).toHaveLength(1);
  });
  it('rejects traversal, duplicate uploads and invalid chunk sizes', async () => {
    const body = {
      id: randomUUID(),
      name: 'a.txt',
      size: 3,
      offset: 0,
      data: 'YWJj',
    };
    await expect(uploadChunk('../', body)).rejects.toThrow();
    for (const patch of [
      { name: '../x' },
      { id: '../x' },
      { size: MAX_CHAT_BYTES + 1 },
      { offset: 3 },
      { size: 4 },
    ]) {
      await expect(
        uploadChunk('session', { ...body, ...patch }),
      ).rejects.toThrow();
    }
    await uploadChunk('session', body);
    await expect(uploadChunk('session', body)).rejects.toThrow();
  });
  it('shows image-only and mixed messages from other clients without echoing binary data', () => {
    const content = [{ type: 'image', source: { data: 'private' } }];
    const s = reduceSdkMessage(initialAdapterState(), {
      type: 'user',
      uuid: 'u',
      message: { content },
    } as unknown as SDKMessage);
    expect(s.state.items.get('u')).toMatchObject({
      text: 'Image · Preview unavailable',
    });
    expect(
      userPartText([
        { type: 'text', text: 'hello' },
        { type: 'image', url: 'data:image/png;base64,private' },
        { type: 'skill', name: 'qa', path: '/QA' },
        { type: 'mention', name: 'tools' },
        { type: 'localAudio', path: '/audio.wav' },
      ]),
    ).toBe(
      'hello\nImage · Preview unavailable\nSkill · qa · /QA\nMention · tools\nAudio · /audio.wav',
    );
    expect(
      userPartText([
        { type: 'text', text: '$qa test' },
        { type: 'skill', name: 'qa', path: '/QA' },
      ]),
    ).toBe('$qa test');
  });
});

it('keeps large media as paths while still including later supported media', async () => {
  const { nativeFiles } = await import('../../../shared/harness/chatFiles');
  const files = [
    ['big.png', 6],
    ['deck.pdf', 19],
    ['extra.pdf', 2],
    ['small.png', 1],
  ].map(([name, size]) => ({
    id: randomUUID(),
    name: String(name),
    size: Number(size) * 1024 * 1024,
  }));
  expect(nativeFiles(files, ['image', 'document'])).toEqual([
    undefined,
    'document',
    undefined,
    'image',
  ]);
  expect(splitFiles(fileMessage('', 'session', files)).files).toHaveLength(4);
});
