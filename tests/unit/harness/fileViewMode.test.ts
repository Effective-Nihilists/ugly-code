import { preserveImagePaths } from '../../../client/harness/ui/markdownFileText';
import { describe, expect, it } from 'vitest';
import { fileViews, parseJson } from '../../../client/harness/ui/fileViewMode';
import { inlineHtmlAssets } from '../../../client/harness/ui/htmlInline';

describe('fileViews', () => {
  it('HTML opens rendered, with source as the other view', () => {
    for (const p of ['/a/x.html', '/a/x.htm', '/a/X.HTML']) {
      expect(fileViews(p, '<p>hi</p>')).toEqual({
        views: ['preview', 'source'],
        initial: 'preview',
      });
    }
  });
  it('valid JSON opens as a tree', () => {
    expect(fileViews('/a/x.json', '{"a":1}')).toEqual({
      views: ['tree', 'source'],
      initial: 'tree',
    });
    expect(fileViews('/a/x.JSON', '[1,2]').initial).toBe('tree');
  });
  it('invalid JSON falls back to source with a note', () => {
    const r = fileViews('/a/x.json', '{"a":');
    expect(r.views).toEqual(['source']);
    expect(r.initial).toBe('source');
    expect(r.note).toMatch(/^This JSON does not parse/);
  });
  it('markdown opens in the rich editor, with raw source and preview available', () => {
    for (const p of ['/a/x.md', '/a/X.MD', '/a/x.markdown', '/a/x.mdx']) {
      expect(fileViews(p, '# hi')).toEqual({
        views: ['markdown', 'source', 'preview'],
        initial: 'markdown',
      });
    }
  });
  it('anything else is source only', () => {
    expect(fileViews('/a/x.ts', 'const a = 1')).toEqual({
      views: ['source'],
      initial: 'source',
    });
    expect(fileViews('/a/jsonish', '{}')).toEqual({
      views: ['source'],
      initial: 'source',
    });
  });
});

describe('parseJson', () => {
  it('returns the value or the error message', () => {
    expect(parseJson('{"a":[1,true,null]}')).toEqual({
      ok: true,
      value: { a: [1, true, null] },
    });
    const bad = parseJson('nope');
    expect(bad.ok).toBe(false);
  });
});

describe('inlineHtmlAssets', () => {
  const files: Record<string, string> = {
    '/p/support.js': 'window.x = 1;',
    '/p/css/site.css': 'body{color:red}',
    '/p/img/a.png': 'PNG',
    '/secret.txt': 'secret',
  };
  const read = (abs: string): Promise<Uint8Array | null> =>
    Promise.resolve(abs in files ? new TextEncoder().encode(files[abs]) : null);

  it('inlines relative scripts, stylesheets and images next to the file as data URLs', async () => {
    const html =
      '<script src="./support.js"></script><link rel="stylesheet" href="css/site.css"><img src=\'img/a.png\'>';
    const out = await inlineHtmlAssets(html, '/p/index.html', read);
    expect(out).toContain(
      `src="data:text/javascript;base64,${btoa('window.x = 1;')}"`,
    );
    expect(out).toContain(
      `href="data:text/css;base64,${btoa('body{color:red}')}"`,
    );
    expect(out).toContain(`src='data:image/png;base64,${btoa('PNG')}'`);
  });

  it('leaves remote, absolute, missing and escaping references alone', async () => {
    const html =
      '<script src="https://cdn.x/a.js"></script><script src="/abs.js"></script><img src="missing.png"><script src="../secret.txt"></script><a href="other.html">x</a>';
    expect(await inlineHtmlAssets(html, '/p/index.html', read)).toBe(html);
  });
});

describe('Markdown image paths after a visual edit', () => {
  it('retains parent directories, fragments, and distinct relative paths even when their resolved URLs coincide', () => {
    const original = '![a](../img/a.png#left) and ![b](./img/a.png)';
    const exported = 'new ![a](/img/a.png) and ![b](/img/a.png)';
    expect(preserveImagePaths(original, exported)).toBe('new ' + original);
  });

  it('keeps code samples and changed destinations intact', () => {
    const original = '![x](./a.jpg)';
    const next = '\n~~~\n![x](/a.jpg)\n~~~\n\n![x](/b.jpg)\n';
    expect(preserveImagePaths(original, next)).toBe(next);
  });
});
