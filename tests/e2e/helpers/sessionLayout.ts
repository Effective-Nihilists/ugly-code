import { expect, type Page } from '@playwright/test';
import { expectClean, inspectMark, inspectRead } from 'ugly-app/playwright';

// The message list intentionally scrolls behind the header and composer.
// Check both ends of each reported overlap so collisions within the controls,
// the sidebar, or the chat itself still fail.
export async function expectSessionLayout(page: Page): Promise<void> {
  const layers = await page.evaluate(() => {
    const header = document.querySelector(
      '.session-top.overlay:has(+ .session-chat-body)',
    );
    const chat = document.querySelector(
      '.session-chat-body [data-id="chat-list"]',
    );
    if (
      !header ||
      !chat ||
      chat.getBoundingClientRect().top >= header.getBoundingClientRect().bottom
    )
      return null;
    const selectors = (root: Element) =>
      [
        root,
        ...root.querySelectorAll(
          '[data-id], [role], button, input, select, textarea, a[href]',
        ),
      ].map((el) => {
        const id = el.getAttribute('data-id');
        if (id) return `[data-id=${id}]`;
        const tag = el.tagName.toLowerCase();
        const role = el.getAttribute('role');
        if (el.id) return `${tag}#${el.id}`;
        return role ? `${tag}[role=${role}]` : tag;
      });
    const dock = document.querySelector('.session-chat-body .chat-dock');
    return {
      header: selectors(header),
      chat: selectors(chat),
      dock: dock ? selectors(dock) : [],
    };
  });
  if (!layers) return expectClean(page);
  const report = await inspectRead(page, await inspectMark(page));
  expect(
    report.overlaps.filter(
      ({ a, b }) =>
        !(
          layers.header.includes(a.selector) && layers.chat.includes(b.selector)
        ) &&
        !(layers.chat.includes(a.selector) && layers.dock.includes(b.selector)),
    ),
  ).toEqual([]);
  await expectClean(page, { allowOverlaps: true });
}
