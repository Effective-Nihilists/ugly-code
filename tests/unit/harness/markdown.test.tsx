import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown, resolveMdRef } from '../../../client/harness/ui/Markdown';

const html = (text: string, linkify = false): string =>
  renderToStaticMarkup(<Markdown text={text} cwd="/repo" linkify={linkify} />);

describe('assistant markdown', () => {
  it('renders emphasis, headings and lists instead of raw markers', () => {
    const out = html(
      '## Plan\n\n- **Five builders:** Fold and *Dye*\n- second\n\n1. one\n2. two',
    );
    expect(out).toContain('<h2>Plan</h2>');
    expect(out).toContain('<strong>Five builders:</strong>');
    expect(out).toContain('<em>Dye</em>');
    expect(out).toMatch(/<ul><li>.*<\/li><li>second<\/li><\/ul>/);
    expect(out).toContain('<ol><li>one</li><li>two</li></ol>');
    expect(out).not.toContain('**');
  });

  it('renders inline code, highlighted fences, tables and safe links', () => {
    const out = html(
      'Run `pnpm test`.\n\n```ts\nconst a = 1;\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n[docs](https://example.com) [bad](javascript:alert(1))',
    );
    expect(out).toContain('<code class="h-md-inline">pnpm test</code>');
    expect(out).toContain('class="hljs-keyword">const</span>');
    expect(out).toContain('<th>A</th>');
    expect(out).toContain('<td>2</td>');
    expect(out).toContain('href="https://example.com"');
    expect(out).not.toContain('href="javascript:');
    expect(out).toContain('bad (javascript:alert(1))');
  });

  it('keeps references, empty labels, image links and unsupported destinations visible', () => {
    const out = html(
      '[**Docs**][ref] [](https://empty.dev) [Call](tel:123) [custom](example:abc) [jump](#here) [![icon](https://example.dev/icon)](https://example.dev) ![image][ref]\n\n[ref]: //example.dev/docs',
    );
    expect(out.match(/href="https:\/\/example.dev\/docs"/g)).toHaveLength(2);
    expect(out).toContain('<strong>Docs</strong>');
    expect(out).toContain('>https://empty.dev</a>');
    expect(out).toContain('href="tel:123"');
    expect(out).toContain('custom (example:abc)');
    expect(out).toContain('jump (#here)');
    expect(out).toContain('>icon</a>');
    expect(out).not.toContain('href="https://example.dev/icon"');
  });
  it('escapes html and code it cannot highlight', () => {
    const out = html('<script>x()</script>\n\n```nolang\n<b>hi</b>\n```');
    expect(out).not.toContain('<script>');
    expect(out).toContain('&lt;b&gt;hi&lt;/b&gt;');
  });

  it('repairs an unclosed fence while streaming', () => {
    const out = renderToStaticMarkup(
      <Markdown
        text={'Here:\n```js\nlet x'}
        cwd="/repo"
        linkify={false}
        streaming
      />,
    );
    expect(out).toContain('<pre');
    expect(out).not.toContain('```');
  });
});

describe('relative references in a markdown file', () => {
  it('resolve against the file folder, without query or fragment', () => {
    expect(resolveMdRef('guide.md', '/repo/docs')).toBe('/repo/docs/guide.md');
    expect(resolveMdRef('./img/a%20b.png', '/repo/docs')).toBe(
      '/repo/docs/img/a b.png',
    );
    expect(resolveMdRef('../README.md#usage', '/repo/docs')).toBe(
      '/repo/README.md',
    );
    expect(resolveMdRef('/abs/x.md?raw=1', '/repo/docs')).toBe('/abs/x.md');
  });

  it('leave web links, anchors and other schemes alone', () => {
    for (const u of [
      'https://x.dev/a.png',
      'mailto:a@b.c',
      '#top',
      'javascript:alert(1)',
      'data:image/png;base64,AA',
      '',
    ])
      expect(resolveMdRef(u, '/repo/docs')).toBeNull();
  });

  it('show images from the file folder and show remote ones as links without fetching them', () => {
    const out = renderToStaticMarkup(
      <Markdown
        text={'![logo](img/logo.svg) ![badge](https://x.dev/b.svg)'}
        cwd="/repo"
        base="/repo/docs"
        linkify={false}
      />,
    );
    expect(out).toContain('data-id="md-image-/repo/docs/img/logo.svg"');
    expect(out).toContain('badge');
    expect(out).toContain('href="https://x.dev/b.svg"');
    expect(out).not.toContain('src="https://x.dev/b.svg"');
  });
});

it('previews local diagrams automatically and keeps remote images opt-in', () => {
  const out = html(
    '![photo](https://example.net/photo.png)\n\n```mermaid\nflowchart LR\nA-->B\n```',
  );
  expect(out).toContain('href="https://example.net/photo.png"');
  expect(out).not.toContain('src="https://example.net/photo.png"');
  expect(out).toContain('Preview image');
  expect(out).toContain('Rendering diagram');
  expect(out).not.toContain('flowchart LR');
});

it('keeps code, prices, and ordinary HTML literal beside inline math', () => {
  const out = html(
    'Costs $10 and $20. `$raw$` and $x^2$ with \\(a_i\\) before $$b$$.\n\n<script>alert(1)</script>',
  );
  expect(out).toContain('Costs $10 and $20.');
  expect(out).toContain('>$raw$</code>');
  for (const expr of ['x^2', 'a_i', 'b'])
    expect(out).toContain('>' + expr + '</code>');
  expect(out).not.toContain('<script>');
});

it.each(['mermaid', 'MMD', 'dot', 'graphviz', 'SVG'])(
  'recognizes %s fences',
  (lang) => {
    expect(html('~~~' + lang + '\nexample\n~~~')).toContain(
      'Rendering diagram',
    );
  },
);

it.each(['math', 'tex', 'latex', 'KaTeX'])(
  'recognizes %s display math without highlighting its source',
  (lang) => {
    expect(html('~~~' + lang + '\nx^2\n~~~')).toContain('<code>x^2</code>');
  },
);

it('keeps oversized diagrams as readable code', () => {
  const out = html('~~~mermaid\n' + 'A-->B\n'.repeat(6000) + '~~~');
  expect(out).toContain('md-code-block');
  expect(out).not.toContain('Rendering diagram');
});

describe('streaming Markdown', () => {
  const render = (text: string) =>
    renderToStaticMarkup(
      <Markdown text={text} cwd="/repo" streaming linkify={false} />,
    );
  const intro = 'Results\n\n';
  const head = '| Item | Count |\n| :--- | ---: |\n';
  const row = '| Apples | 12 |';

  it('keeps the header stable and never paints a partial row or synthesized separator', () => {
    const before = render(intro);
    for (let i = 1; i < head.indexOf('---:'); i++)
      expect(render(intro + head.slice(0, i))).toBe(before);
    const header = render(intro + head);
    expect(header).toContain('<thead>');
    expect(header).not.toContain('<td');
    for (const earlier of ['', row + '\n', row + '\n' + row + '\n']) {
      const prefix = intro + head + earlier;
      const stable = render(prefix);
      for (let i = 1; i < row.length; i++)
        expect(render(prefix + row.slice(0, i))).toBe(stable);
      expect(render(prefix + row)).toBe(html(prefix + row));
      expect(render(prefix + row + '\n')).toBe(html(prefix + row));
    }
  });

  it('waits for newlines on rows without an outer pipe, and flushes the final row', () => {
    const prefix = 'Item | Count\n--- | ---\nA | 10\n';
    expect(render(prefix + 'B | 1')).toBe(render(prefix));
    expect(render(prefix + 'B | 12\n')).toBe(html(prefix + 'B | 12'));
    expect(html(prefix + 'B | 1')).toContain('>B</td>');
    expect(render(prefix + '\nNext paragraph')).toContain('Next paragraph');
  });

  it('respects escaped pipes, quoted tables and CRLF', () => {
    expect(render(head + '| A \\| B |')).toBe(render(head));
    expect(render(head + '| A | B \\|')).toBe(render(head));
    const quote = '> | A | B |\r\n> | - | - |\r\n> | first | row |\r\n';
    expect(render(quote + '> | next')).toBe(render(quote));
    expect(render(quote)).toContain('first');
  });

  it('streams literal code and prose, including pipe characters', () => {
    expect(render('Use a | b')).toContain('Use a | b');
    expect(render('~~~~txt\n' + head + '| pre')).toContain('| pre');
    expect(render('**Bold')).toContain('<strong>Bold</strong>');
    expect(render(intro + '##')).toBe(render(intro));
    expect(render(intro + '## Heading')).toContain('<h2>Heading</h2>');
  });

  it.each([
    ['```mermaid\nflowchart LR\nA-->B', '\n```'],
    ['~~~~dot\ndigraph { A -> B }\n~~~', '\n~~~~'],
    ['~~~math\nx^2', '\n~~~'],
    ['$$\nx^2', '\n$$'],
    ['\\[\nx^2', '\n\\]'],
    ['<svg width="10">\n<circle/>', '\n</svg>'],
  ])('waits for the actual end of a rich block %s', (partial, close) => {
    expect(render(intro + partial)).toBe(render(intro));
    expect(render(intro + partial + close)).toBe(html(intro + partial + close));
  });
});
