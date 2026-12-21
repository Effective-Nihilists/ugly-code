// @vitest-environment happy-dom
// An open image follows the file: the agent draws it again while the user looks.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const disk = vi.hoisted(() => ({ mtime: 1, reads: 0, gone: false }));
vi.mock('ugly-app/native', () => ({
  native: {
    fs: {
      stat: () =>
        disk.gone
          ? Promise.reject(new Error('ENOENT'))
          : Promise.resolve({ isFile: true, size: 3, mtimeMs: disk.mtime }),
      readFileBytes: () => {
        disk.reads++;
        return Promise.resolve(new Uint8Array([1, 2, 3]));
      },
    },
  },
}));
vi.mock('../../../client/router', () => ({ useRouter: () => ({}) }));
import { MediaViewer } from '../../../client/harness/ui/MediaViewer';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let n = 0;
const revoke = vi.fn();
beforeEach(() => {
  Object.assign(disk, { mtime: 1, reads: 0, gone: false });
  n = 0;
  revoke.mockReset();
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:x/${++n}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke);
  vi.useFakeTimers();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => {
    root.unmount();
  });
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});
const show = async (active: boolean): Promise<void> => {
  await act(async () => {
    root.render(
      <MediaViewer
        path="/s/a.png"
        kind="image"
        mime="image/png"
        local
        cwd="/s"
        active={active}
      />,
    );
    await vi.advanceTimersByTimeAsync(0);
  });
};
const tick = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const src = (): string | null | undefined =>
  document.querySelector('[data-id="code-media-image"]')?.getAttribute('src');

it('reloads when the mtime changes, and only then', async () => {
  await show(true);
  expect(src()).toBe('blob:x/1');
  await tick(6000);
  expect(disk.reads).toBe(1);
  disk.mtime = 2;
  await tick(2000);
  expect(src()).toBe('blob:x/2');
  expect(revoke).toHaveBeenCalledWith('blob:x/1');
  // The picture stays when the file goes.
  disk.gone = true;
  await tick(2000);
  expect(src()).toBe('blob:x/2');
});

it('does not poll while hidden, and checks at once when shown again', async () => {
  await show(true);
  await show(false);
  disk.mtime = 2;
  await tick(10_000);
  expect(src()).toBe('blob:x/1');
  await show(true);
  expect(src()).toBe('blob:x/2');
});

it('a file that cannot be read says so, and logs why', async () => {
  const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  disk.gone = true;
  await show(true);
  expect(
    document.querySelector('[data-id="code-media-failed"]'),
  ).not.toBeNull();
  expect(err).toHaveBeenCalledTimes(1);
});

it('an image that appears later shows', async () => {
  const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  disk.gone = true;
  await show(true);
  await tick(6000);
  // Looking again is quiet: one missing file is one line in the log.
  expect(err).toHaveBeenCalledTimes(1);
  disk.gone = false;
  await tick(2000);
  expect(src()).toBe('blob:x/1');
  await tick(6000);
  expect(disk.reads).toBe(1);
});
