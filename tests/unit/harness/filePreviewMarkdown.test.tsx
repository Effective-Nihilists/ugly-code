import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PreviewBody } from '../../../client/harness/ui/FilePreview';
import { isMarkdownPath } from '../../../client/harness/ui/fileViewMode';

const text = (t: string) => ({
  type: 'text' as const,
  text: t,
  truncated: false,
});

describe('hover preview of a markdown file', () => {
  it('renders formatted markdown, not raw text', () => {
    const out = renderToStaticMarkup(
      <PreviewBody
        path="/repo/docs/spec.md"
        pv={text('# Title\n\n- **bold** item\n')}
        lines={12}
      />,
    );
    expect(out).toContain('data-id="file-preview-markdown"');
    expect(out).toContain('<h1>Title</h1>');
    expect(out).toContain('<strong>bold</strong>');
    expect(out).not.toContain('data-id="file-preview-text"');
    expect(out).not.toContain('**');
  });

  it('keeps other text files as raw text', () => {
    const out = renderToStaticMarkup(
      <PreviewBody path="/repo/a.ts" pv={text('# not a heading')} lines={12} />,
    );
    expect(out).toContain('data-id="file-preview-text"');
    expect(out).toContain('# not a heading');
  });
});

describe('isMarkdownPath', () => {
  it('matches .md, .markdown and .mdx in any case', () => {
    for (const p of ['/a/x.md', '/a/X.MD', '/a/x.markdown', '/a/x.mdx'])
      expect(isMarkdownPath(p)).toBe(true);
    for (const p of ['/a/x.txt', '/a/md', '/a/.md', '/a/x.mdown.ts'])
      expect(isMarkdownPath(p)).toBe(false);
  });
});
