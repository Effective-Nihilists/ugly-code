import { describe, expect, it, vi } from 'vitest';
import {
  fileUri,
  findRoot,
  languageIdForPath,
  ROOT_MARKERS,
  SERVER_LABEL,
  serverForPath,
  uriToPath,
} from '../../../../client/harness/lsp/catalog';

const io = (dirs: Record<string, string[]>) => ({
  readdir: (p: string): Promise<string[]> => {
    const e = dirs[p];
    return e ? Promise.resolve(e) : Promise.reject(new Error('ENOENT'));
  },
});

describe('serverForPath', () => {
  it('maps by extension, case-insensitive', () => {
    expect(serverForPath('/a/B.TSX')).toBe('typescript');
    expect(serverForPath('/a/x.mjs')).toBe('typescript');
    expect(serverForPath('/a/x.pyi')).toBe('pyright');
    expect(serverForPath('/a/x.scss')).toBe('css');
    expect(serverForPath('/a/x.htm')).toBe('html');
    expect(serverForPath('/a/x.jsonc')).toBe('json');
    expect(serverForPath('/a/x.cs')).toBe('csharp');
    expect(serverForPath('/a/x.go')).toBe('gopls');
    expect(serverForPath('/a/x.rs')).toBe('rust-analyzer');
    expect(serverForPath('/a/x.hpp')).toBe('clangd');
    expect(serverForPath('/a/x.swift')).toBe('sourcekit');
  });
  it('returns null for unknown or extensionless files', () => {
    expect(serverForPath('/a/x.rb')).toBeNull();
    expect(serverForPath('/a/Makefile')).toBeNull();
    expect(serverForPath('/a.b/Makefile')).toBeNull();
  });
});

describe('languageIdForPath', () => {
  it('gives LSP language ids', () => {
    expect(languageIdForPath('/a/x.tsx')).toBe('typescriptreact');
    expect(languageIdForPath('/a/x.jsx')).toBe('javascriptreact');
    expect(languageIdForPath('/a/x.cjs')).toBe('javascript');
    expect(languageIdForPath('/a/x.cc')).toBe('cpp');
    expect(languageIdForPath('/a/x.h')).toBe('c');
    expect(languageIdForPath('/a/x.rs')).toBe('rust');
    expect(languageIdForPath('/a/x.rb')).toBe('');
  });
});

describe('labels and markers', () => {
  it('has a label for every server', () => {
    expect(SERVER_LABEL.clangd).toBe('C/C++');
    expect(SERVER_LABEL.csharp).toBe('C#');
    expect(ROOT_MARKERS.csharp).toEqual(['*.csproj', '*.sln']);
    expect(ROOT_MARKERS.css).toEqual([]);
  });
});

describe('findRoot', () => {
  it('finds the nearest marker folder', async () => {
    const r = await findRoot(
      io({
        '/s/pkg/src': ['a.ts'],
        '/s/pkg': ['package.json', 'src'],
        '/s': ['pkg'],
      }),
      '/s/pkg/src/a.ts',
      '/s',
      'typescript',
    );
    expect(r).toBe('/s/pkg');
  });
  it('ignores markers above the session root', async () => {
    const r = await findRoot(
      io({
        '/s/pkg/src': ['a.ts'],
        '/s/pkg': ['src'],
        '/s': ['pkg'],
        '/': ['package.json'],
      }),
      '/s/pkg/src/a.ts',
      '/s',
      'typescript',
    );
    expect(r).toBe('/s');
  });
  it('matches glob markers by suffix', async () => {
    const r = await findRoot(
      io({ '/s/app': ['App.csproj', 'x.cs'], '/s': [] }),
      '/s/app/x.cs',
      '/s',
      'csharp',
    );
    expect(r).toBe('/s/app');
  });
  it('treats .git as a marker for every server', async () => {
    const r = await findRoot(
      io({ '/s/r/a': ['x.css'], '/s/r': ['.git'], '/s': [] }),
      '/s/r/a/x.css',
      '/s/',
      'css',
    );
    expect(r).toBe('/s/r');
  });
  it('survives unreadable folders and trailing slashes', async () => {
    const r = await findRoot(io({ '/s': [] }), '/s/a/b.go', '/s/', 'gopls');
    expect(r).toBe('/s');
  });
  it('works with backslash paths', async () => {
    const r = await findRoot(
      io({ 'C:\\s\\p\\src': [], 'C:\\s\\p': ['go.mod'], 'C:\\s': [] }),
      'C:\\s\\p\\src\\a.go',
      'C:\\s\\',
      'gopls',
    );
    expect(r).toBe('C:\\s\\p');
  });
  it.each([
    ['C:/s/p/src/a.go', 'C:\\s'],
    ['C:\\s\\p/src\\a.go', 'C:/s/'],
    ['c:\\s\\p\\src\\a.go', 'C:\\s'],
  ])('finds %s in %s: mixed separators and drive case', async (file, root) => {
    const r = await findRoot(
      io({ 'C:\\s\\p\\src': [], 'C:\\s\\p': ['go.mod'], 'C:\\s': [] }),
      file,
      root,
      'gopls',
    );
    expect(r).toBe('C:\\s\\p');
  });
  it('walks up to a drive root and stops there', async () => {
    const readdir = vi.fn(() => Promise.resolve([] as string[]));
    const r = await findRoot({ readdir }, 'C:\\a\\b.go', 'C:\\', 'gopls');
    expect(r).toBe('C:\\');
    expect(readdir.mock.calls).toEqual([['C:\\a'], ['C:\\']]);
  });
  it('falls back to the session root for a file outside it', async () => {
    const r = await findRoot(io({}), '/other/a.ts', '/s', 'typescript');
    expect(r).toBe('/s');
  });
});

describe('fileUri / uriToPath', () => {
  it('encodes and round-trips', () => {
    expect(fileUri('/a b/c.ts')).toBe('file:///a%20b/c.ts');
    expect(uriToPath('file:///a%20b/c.ts')).toBe('/a b/c.ts');
    const odd = '/x/é#?%/f.ts';
    expect(uriToPath(fileUri(odd))).toBe(odd);
  });
  it('handles Windows paths', () => {
    expect(fileUri('C:\\a b')).toBe('file:///C:/a%20b');
    expect(uriToPath('file:///C:/a%20b')).toBe('C:\\a b');
  });
});
