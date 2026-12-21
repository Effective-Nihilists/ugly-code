import { beforeEach, describe, expect, it, vi } from 'vitest';

const fsMock = vi.hoisted(() => ({
  stat: vi.fn(),
  readFileBytes: vi.fn(),
  realpath: vi.fn(),
  writeFile: vi.fn(),
}));
vi.mock('ugly-app/native', () => ({ native: { fs: fsMock } }));

import {
  LINK_OUT_NOTE,
  loadEditableFile,
  OUTSIDE_NOTE,
  saveEditableFile,
} from '../../../client/harness/native/editableFile';
import { LOCKED_NOTE } from '../../../client/harness/native/textDecode';
import {
  askCommitText,
  repoLabel,
} from '../../../client/harness/ui/ChangesView';

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

beforeEach(() => {
  for (const f of Object.values(fsMock)) f.mockReset();
  fsMock.stat.mockResolvedValue({
    size: 5,
    isFile: true,
    isDirectory: false,
    mtimeMs: 7,
  });
  fsMock.readFileBytes.mockResolvedValue(bytes('hello'));
  fsMock.realpath.mockImplementation((p: string) =>
    Promise.resolve(p.includes('/link') ? '/elsewhere/x' : p),
  );
});

describe('loadEditableFile', () => {
  it('a UTF-8 file inside the folder is editable', async () => {
    expect(await loadEditableFile('/w/a.ts', '/w')).toEqual({
      kind: 'text',
      text: 'hello',
      mtime: 7,
      editable: true,
      lockNote: null,
    });
  });
  it('a file outside the folder opens read-only with a reason', async () => {
    expect(await loadEditableFile('/tmp/a.md', '/w')).toMatchObject({
      kind: 'text',
      editable: false,
      lockNote: OUTSIDE_NOTE,
    });
  });
  it('a link that leads out opens read-only', async () => {
    expect(await loadEditableFile('/w/link/a.ts', '/w')).toMatchObject({
      editable: false,
      lockNote: LINK_OUT_NOTE,
    });
  });
  it('CRLF opens read-only, binary and large files are blocked', async () => {
    fsMock.readFileBytes.mockResolvedValue(bytes('a\r\nb'));
    expect(await loadEditableFile('/w/a.ts', '/w')).toMatchObject({
      editable: false,
      lockNote: LOCKED_NOTE,
    });
    fsMock.readFileBytes.mockResolvedValue(bytes('a\0b'));
    expect((await loadEditableFile('/w/a.ts', '/w')).kind).toBe('blocked');
    fsMock.stat.mockResolvedValue({
      size: 3 * 1024 * 1024,
      isFile: true,
      isDirectory: false,
      mtimeMs: 7,
    });
    expect((await loadEditableFile('/w/a.ts', '/w')).kind).toBe('blocked');
  });
});

describe('saveEditableFile', () => {
  it('writes inside the folder and returns the new mtime', async () => {
    fsMock.writeFile.mockResolvedValue(undefined);
    expect(await saveEditableFile('/w/a.ts', '/w', 'x')).toBe(7);
    expect(fsMock.writeFile).toHaveBeenCalledWith('/w/a.ts', 'x');
  });
  it('never writes outside the folder or through a link out', async () => {
    await expect(saveEditableFile('/tmp/a.md', '/w', 'x')).rejects.toThrow(
      /outside/,
    );
    await expect(saveEditableFile('/w/link/a.ts', '/w', 'x')).rejects.toThrow(
      /link/,
    );
    expect(fsMock.writeFile).not.toHaveBeenCalled();
  });
});

describe('Changes repo picker labels', () => {
  it('uses the folder name, with its parent when two repos share it', () => {
    expect(repoLabel('/w/app', ['/w/app', '/w/lib'])).toBe('app');
    expect(repoLabel('/w/app', ['/w/app', '/x/app'])).toBe('w/app');
  });
  it('names the repo in the commit request for a folder of repos', () => {
    expect(askCommitText(null)).toBe(
      'Commit these changes with a clear message.',
    );
    expect(askCommitText('/w/app')).toContain('/w/app');
  });
  it("asks for only the session's own files when This session is shown", () => {
    expect(askCommitText(null, true)).toBe(
      'Commit only the files you changed in this session, with a clear message.',
    );
    expect(askCommitText('/w/app', true)).toBe(
      'Commit only the files you changed in /w/app in this session, with a clear message.',
    );
  });
});
