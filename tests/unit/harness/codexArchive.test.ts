import { expect, it, vi } from 'vitest';
import { archiveCommand } from '../../../client/harness/index/codexArchive';
import type { AppServer } from '../../../client/harness/codex/appServer';
import { ArchiveRequest } from '../../../shared/harness/codexArchive';

const id = '12345678-1234-4321-8321-123456789012';
const session = {
  id,
  name: 'Notes',
  cwd: '/work',
  status: { type: 'notLoaded' },
  parentThreadId: null,
  forkedFromId: null,
  preview: 'private',
};
function fake(data: unknown[]) {
  const call = vi
    .fn()
    .mockResolvedValueOnce({ data, nextCursor: 'cursor' })
    .mockResolvedValue({ thread: { id } });
  return { app: { call } as unknown as AppServer, call };
}
const clear = async () => new Set<string>();
it('lists archived Codex threads without forwarding raw previews and supports pagination', async () => {
  const { app, call } = fake([session]);
  const result = await archiveCommand(
    app,
    { kind: 'list', cursor: 'start' },
    clear,
  );
  expect(call).toHaveBeenCalledWith(
    'thread/list',
    expect.objectContaining({ archived: true, cursor: 'start' }),
    expect.anything(),
  );
  expect(result).toEqual({
    rows: [{ id, title: 'Notes', cwd: '/work' }],
    nextCursor: 'cursor',
  });
});
it.each(['archive', 'restore'] as const)(
  'checks exact membership before %s',
  async (kind) => {
    const { app, call } = fake([session]);
    await archiveCommand(app, { kind, id }, clear);
    expect(call).toHaveBeenNthCalledWith(
      1,
      'thread/list',
      expect.objectContaining({
        archived: kind === 'restore',
        includedThreadIds: [id],
      }),
      expect.anything(),
    );
    expect(call).toHaveBeenNthCalledWith(
      2,
      kind === 'archive' ? 'thread/archive' : 'thread/unarchive',
      { threadId: id },
      expect.anything(),
    );
  },
);
it('refuses active, forked, missing or nested sessions without a write', async () => {
  expect(
    ArchiveRequest.safeParse({ kind: 'archive', id: '../path' }).success,
  ).toBe(false);
  for (const record of [
    session,
    { ...session, parentThreadId: 'parent' },
    { ...session, forkedFromId: 'parent' },
    { ...session, status: { type: 'active' } },
    { ...session, id: 'wrong' },
  ]) {
    const { app, call } = fake([record]);
    await expect(
      archiveCommand(
        app,
        { kind: 'archive', id },
        record === session ? async () => new Set([id]) : clear,
      ),
    ).rejects.toThrow('unavailable');
    expect(call).toHaveBeenCalledTimes(1);
  }
});
