import { expect, it, vi } from 'vitest';
import { htmlDocument } from '../../../client/harness/ui/htmlDocument';

const page = { path: '/repo/docs/start.html', hash: '' };
const bytes = (s: string) => new TextEncoder().encode(s);
it('limits navigation to local HTML documents under the preview folder', async () => {
  const read = vi.fn(async () => null);
  const refs = [
    '../private.html',
    '%2e%2e/private.html',
    '..%5cprivate.html',
    '/secret.html',
    'https://host/file.html',
    'file:///file.html',
    'data:text/html,secret.html',
    'notes.txt',
  ];
  for (const ref of refs) {
    const doc = await htmlDocument(
      page,
      `<script>location.replace('${ref}')</script><a href="${ref}">link</a>`,
      read,
    );
    expect(doc.links.size).toBe(0);
  }
  expect(read).not.toHaveBeenCalled();
});
it('resolves nested links against the forwarded document and keeps inline assets working', async () => {
  const read = vi.fn(async (path: string) =>
    path.endsWith('demo.html')
      ? bytes(
          '<a href="more%20info.htm#page">Details</a><script src="support.js"></script>',
        )
      : bytes('window.ready=true'),
  );
  const doc = await htmlDocument(
    page,
    `<script>location.replace('pages/demo.html#settings')</script>`,
    read,
  );
  expect(read.mock.calls.flat()).toEqual([
    '/repo/docs/pages/demo.html',
    '/repo/docs/pages/support.js',
  ]);
  expect(doc.html).toContain('location.hash="#settings"');
  expect(doc.links.get('more%20info.htm#page')).toEqual({
    path: '/repo/docs/pages/more info.htm',
    hash: '#page',
  });
});
it('terminates cyclic redirects and keeps fallback content', async () => {
  const source =
    '<script>location.replace("start.html")</script><p>fallback</p>';
  const doc = await htmlDocument(page, source, async () => bytes(source));
  expect(doc.html).toContain('<p>fallback</p>');
  expect(doc.html).not.toContain('location.replace');
});
