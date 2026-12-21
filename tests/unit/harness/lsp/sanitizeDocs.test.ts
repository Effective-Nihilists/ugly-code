// @vitest-environment jsdom
// jsdom, not happy-dom: happy-dom's NodeIterator stops at a removed node, so DOMPurify
// lets everything after it through there. Browsers and jsdom follow the spec.
// Docs from a language server quote the comments of whatever repo is open, so their HTML
// is hostile until it went through the allow-list.
import { describe, expect, it } from 'vitest';
import { sanitizeDocs } from '../../../../client/harness/lsp/sanitizeDocs';

function clean(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = sanitizeDocs(html);
  return el;
}
const tags = (el: HTMLElement): string[] =>
  [...el.querySelectorAll('*')].map((e) => e.tagName.toLowerCase());
const attrs = (el: HTMLElement): string[] =>
  [...el.querySelectorAll('*')].flatMap((e) => e.getAttributeNames());

describe('sanitizeDocs', () => {
  it.each([
    ['img onerror', '<p>Docs <img src=x onerror="alert(1)"> end</p>'],
    ['script', '<p>Docs end</p><script>alert(1)</script>'],
    ['svg onload', '<p>Docs end</p><svg onload="alert(1)"><circle/></svg>'],
    [
      'math',
      '<p>Docs end</p><math><mi href="javascript:alert(1)">x</mi></math>',
    ],
    ['iframe', '<p>Docs end</p><iframe src="https://evil.test"></iframe>'],
    [
      'form',
      '<form action="https://evil.test"><p>Docs end</p><input><button>Go</button></form>',
    ],
    [
      'style tag',
      '<p>Docs end</p><style>@import "https://evil.test/a.css";</style>',
    ],
    [
      'link and base',
      '<link rel="stylesheet" href="https://evil.test/a.css"><base href="https://evil.test"><p>Docs end</p>',
    ],
    [
      'media',
      '<p>Docs end</p><video src="https://evil.test/v" poster="https://evil.test/p"></video><audio src="https://evil.test/a"></audio><picture><source srcset="https://evil.test/s"></picture>',
    ],
    [
      'event and style attributes',
      '<p onclick="alert(1)" style="background:url(https://evil.test/x)" id="root" data-id="save" background="https://evil.test/x">Docs end</p>',
    ],
  ])('%s: only the text stays', (_name, html) => {
    const el = clean(html);
    expect(el.textContent).toContain('Docs');
    expect(el.textContent).toContain('end');
    expect(el.textContent).not.toContain('alert');
    expect(tags(el)).toEqual(['p']);
    expect(attrs(el)).toEqual([]);
  });

  it.each([
    '<svg><style><img src=x onerror=alert(1)></style></svg>',
    '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=x onerror=alert(1)&gt;">',
    '<scr<script>ipt>alert(1)</scr</script>ipt>',
    '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
    '<template><img src=x onerror=alert(1)></template>',
    '<b><i><img/src=x/onerror=alert(1)></b></i>',
    '<a href="https://ok.test"><svg><a xlink:href="javascript:alert(1)">x</a></svg></a>',
  ])('nested or broken markup leaves nothing active: %s', (html) => {
    const el = clean(html);
    expect(
      el.querySelector('script,img,svg,math,style,iframe,template,noscript'),
    ).toBeNull();
    for (const name of attrs(el)) expect(name).toMatch(/^(href|target|rel)$/);
    // A second parse finds nothing new.
    expect(sanitizeDocs(el.innerHTML)).toBe(el.innerHTML);
  });

  it.each([
    'javascript:alert(1)',
    ' JaVaScRiPt:alert(1)',
    'java&#10;script:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'vbscript:x',
    '/x',
    'x',
    '#x',
    '?x=1',
    '//evil.test/x',
    // Without slashes a browser reads this one relative to the page.
    'https:x',
  ])('a link to %s loses its href', (href) => {
    const el = clean(`<a href="${href}">text</a>`);
    expect(el.textContent).toBe('text');
    expect(el.querySelector('[href]')).toBeNull();
  });

  it.each(['https://ok.test/a?b=1', 'http://ok.test/', 'mailto:a@ok.test'])(
    'a link to %s opens outside the page',
    (href) => {
      const a = clean(
        `<a href="${href}" target="_self" rel="opener" title="t">text</a>`,
      ).querySelector('a')!;
      expect(a.getAttribute('href')).toBe(href);
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noopener noreferrer');
      expect(a.hasAttribute('title')).toBe(false);
    },
  );

  it('keeps documentation markup and highlighted code', () => {
    const html =
      '<h3>Title</h3><p><strong>b</strong> <em>i</em> <code>c</code></p>' +
      '<pre><code class="language-ts"><span class="ͼb">const</span> x<br></code></pre>' +
      '<ul><li>one</li></ul><blockquote><p>q</p></blockquote><hr>' +
      '<table><thead><tr><th>h</th></tr></thead><tbody><tr><td>d</td></tr></tbody></table>';
    expect(sanitizeDocs(html)).toBe(html);
  });

  it('drops classes of the app itself, so docs cannot dress up as its UI', () => {
    const el = clean(
      '<span class="fixed ͼb inset-0">x</span><p class="modal">y</p>',
    );
    expect(el.innerHTML).toBe('<span class="ͼb">x</span><p>y</p>');
  });
});
