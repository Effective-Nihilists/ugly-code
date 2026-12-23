import { expect, type Page } from '@playwright/test';
import { expectClean, inspectMark, inspectRead } from 'ugly-app/playwright';

// The message list intentionally scrolls behind the header and composer.
// Check both ends of each reported overlap so collisions within the controls,
// the sidebar, or the chat itself still fail.
export async function expectSessionLayout(
  page: Page,
  allowSafeAreaViolations = false,
): Promise<void> {
  const layers = await page.evaluate(() => {
    const header = document.querySelector(
      '.session-top.overlay:has(+ .session-chat-body)',
    );
    const chat = document.querySelector('[data-id="chat-list"]');
    if (!chat) return null;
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
    const dock = document.querySelector('.chat-dock');
    const badge = dock?.querySelector(
      '.turn-actions [data-id="working-indicator"]',
    );
    return {
      header:
        header &&
        chat.getBoundingClientRect().top < header.getBoundingClientRect().bottom
          ? selectors(header)
          : [],
      // The compact spinner is a non-interactive badge on Stop.
      stopBadge: !!badge && getComputedStyle(badge).pointerEvents === 'none',
      chat: selectors(chat),
      dock: dock ? selectors(dock) : [],
    };
  });
  if (!layers) return expectClean(page, { allowSafeAreaViolations });
  const report = await inspectRead(page, await inspectMark(page));
  expect(
    report.overlaps.filter(
      ({ a, b }) =>
        !(
          layers.header.includes(a.selector) && layers.chat.includes(b.selector)
        ) &&
        !(
          layers.stopBadge &&
          [a.selector, b.selector].includes('[data-id=working-indicator]') &&
          [a.selector, b.selector].includes('[data-id=composer-stop]')
        ) &&
        !(layers.chat.includes(a.selector) && layers.dock.includes(b.selector)),
    ),
  ).toEqual([]);
  await expectClean(page, { allowOverlaps: true, allowSafeAreaViolations });
}
