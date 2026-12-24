import { beforeEach, describe, expect, it, vi } from 'vitest';

const fsMock = vi.hoisted(() => ({
  stat: vi.fn(),
  readFileBytes: vi.fn(),
}));
const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('ugly-app/native', () => ({
  native: { fs: fsMock },
  installUglyNative: () => ({ invoke: invokeMock }),
}));

import { openInStudioTab } from '../../../client/harness/native/openInStudio';
import { loadPreview } from '../../../client/harness/native/loadPreview';

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
const stat = (
  size: number,
): {
  size: number;
  isFile: boolean;
  isDirectory: boolean;
  mtimeMs: number;
} => ({
  size,
  isFile: true,
  isDirectory: false,
  mtimeMs: 1,
});

beforeEach(() => {
  fsMock.stat.mockReset();
  fsMock.readFileBytes.mockReset();
  invokeMock.mockReset();
});

describe('loadPreview', () => {
  it('text preview caps at maxBytes and flags truncated', async () => {
    const data = bytes('a'.repeat(100));
    fsMock.stat.mockResolvedValue(stat(100));
    fsMock.readFileBytes.mockResolvedValue(data);
    const r = await loadPreview('/r/a.ts', 'code', 40);
    expect(r).toEqual({ type: 'text', text: 'a'.repeat(40), truncated: true });
  });

  it('does not flag truncated when the file fits', async () => {
    fsMock.stat.mockResolvedValue(stat(5));
    fsMock.readFileBytes.mockResolvedValue(bytes('hello'));
    expect(await loadPreview('/r/a.ts', 'code', 40)).toEqual({
      type: 'text',
      text: 'hello',
      truncated: false,
    });
  });

  it("binary bytes in a code-kind file return none with reason 'binary'", async () => {
    fsMock.stat.mockResolvedValue(stat(4));
    fsMock.readFileBytes.mockResolvedValue(
      new Uint8Array([0x61, 0, 0x62, 0x63]),
    );
    expect(await loadPreview('/r/a.ts', 'code')).toEqual({
      type: 'none',
      reason: 'binary',
    });
  });

  it('refuses a text file over 5 MB without reading it', async () => {
    fsMock.stat.mockResolvedValue(stat(6 * 1024 * 1024));
    expect(await loadPreview('/r/big.log', 'other')).toEqual({
      type: 'none',
      reason: 'too large',
    });
    expect(fsMock.readFileBytes).not.toHaveBeenCalled();
  });

  it('image returns an object URL', async () => {
    fsMock.stat.mockResolvedValue(stat(8));
    fsMock.readFileBytes.mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x');
    const r = await loadPreview('/r/p.png', 'image');
    expect(r).toEqual({ type: 'image', url: 'blob:x' });
    expect(create).toHaveBeenCalledOnce();
    create.mockRestore();
  });

  it('audio preview returns an audio url', async () => {
    fsMock.stat.mockResolvedValue(stat(8));
    fsMock.readFileBytes.mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:a');
    expect(await loadPreview('/r/p.mp3', 'audio')).toEqual({
      type: 'audio',
      url: 'blob:a',
    });
    create.mockRestore();
  });

  it('a 3D model previews as its size, with no read', async () => {
    fsMock.stat.mockResolvedValue(stat(2048));
    expect(await loadPreview('/r/m.glb', 'model3d')).toEqual({
      type: 'model3d',
      size: 2048,
    });
    expect(fsMock.readFileBytes).not.toHaveBeenCalled();
  });

  it('refuses audio over 20 MB', async () => {
    fsMock.stat.mockResolvedValue(stat(21 * 1024 * 1024));
    expect(await loadPreview('/r/p.mp3', 'audio')).toEqual({
      type: 'none',
      reason: 'too large',
    });
  });

  it('refuses an image over 10 MB', async () => {
    fsMock.stat.mockResolvedValue(stat(11 * 1024 * 1024));
    expect(await loadPreview('/r/p.png', 'image')).toEqual({
      type: 'none',
      reason: 'too large',
    });
    expect(fsMock.readFileBytes).not.toHaveBeenCalled();
  });

  it('refuses an image over a caller-provided cap (thumbnails: 2 MB)', async () => {
    fsMock.stat.mockResolvedValue(stat(3 * 1024 * 1024));
    expect(await loadPreview('/r/p.png', 'image', 0, 2 * 1024 * 1024)).toEqual({
      type: 'none',
      reason: 'too large',
    });
    expect(fsMock.readFileBytes).not.toHaveBeenCalled();
  });

  it('returns none when the file cannot be read', async () => {
    fsMock.stat.mockRejectedValue(new Error('ENOENT'));
    expect(await loadPreview('/r/gone.ts', 'code')).toEqual({
      type: 'none',
      reason: 'unreadable',
    });
  });

  it('bounds video reads and supplies a playable object URL', async () => {
    fsMock.stat.mockResolvedValue(stat(101 * 1024 * 1024));
    expect(await loadPreview('/r/a.mp4', 'video')).toEqual({
      type: 'none',
      reason: 'too large',
    });
    expect(fsMock.readFileBytes).not.toHaveBeenCalled();
    fsMock.stat.mockResolvedValue(stat(10));
    fsMock.readFileBytes.mockResolvedValue(bytes('video'));
    const preview = await loadPreview('/r/a.mp4', 'video');
    expect(preview.type).toBe('video');
    if (preview.type === 'video') URL.revokeObjectURL(preview.url);
  });
  it('has no inline preview for pdf', async () => {
    fsMock.stat.mockResolvedValue(stat(10));
    expect(await loadPreview('/r/a.pdf', 'pdf')).toEqual({
      type: 'none',
      reason: 'no preview',
    });
  });
});

describe('openInStudioTab', () => {
  it('invokes studio.openPath and reports a tab', async () => {
    invokeMock.mockResolvedValue({ ok: true });
    expect(await openInStudioTab('/r/a.png')).toBe('tab');
    expect(invokeMock).toHaveBeenCalledWith('studio.openPath', {
      path: '/r/a.png',
    });
  });

  it('returns unsupported when the channel rejects', async () => {
    invokeMock.mockRejectedValue(new Error('unknown channel'));
    expect(await openInStudioTab('/r/a.png')).toBe('unsupported');
  });

  it('returns unsupported when there is no invoke', async () => {
    const mod = await import('ugly-app/native');
    void mod;
    invokeMock.mockImplementation(() => {
      throw new Error('no native');
    });
    expect(await openInStudioTab('/r/a.png')).toBe('unsupported');
  });
});
