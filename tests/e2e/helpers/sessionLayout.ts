import { expect, type Page } from '@playwright/test';
import { expectClean, inspectMark, inspectRead } from 'ugly-app/playwright';

// The desktop message list intentionally scrolls behind the fixed header.
// Check both ends of each reported overlap so collisions within the controls,
// the sidebar, or the chat itself still fail.
export async function expectSessionLayout(page: Page): Promise<void> {
  const layers = await page.evaluate(() => {
    if (!window.matchMedia('(min-width: 1000px)').matches) return null;
    const header = document.querySelector(
      '[data-id="session-header"]:has(+ .session-chat-body)',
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
    return { header: selectors(header), chat: selectors(chat) };
  });
  if (!layers) return expectClean(page);
  const report = await inspectRead(page, await inspectMark(page));
  expect(
    report.overlaps.filter(
      ({ a, b }) =>
        !layers.header.includes(a.selector) ||
        !layers.chat.includes(b.selector),
    ),
  ).toEqual([]);
  await expectClean(page, { allowOverlaps: true });
}
