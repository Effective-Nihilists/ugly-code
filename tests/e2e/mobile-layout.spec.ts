import { expect, test, type Page } from '@playwright/test';
import { loadDevAuth } from './helpers/auth';
import { enterStudioShell, openProject } from './helpers/studio';

const auth = loadDevAuth();
const PHONE = { width: 390, height: 844 };

/**
 * Elements that stick out past the left or right edge of the viewport.
 *
 * `scrollWidth - clientWidth` on the document is not enough: these pages
 * scroll inside their own container, and the landing page's ScrollView sets
 * `overflow-x: hidden`, so content wider than the phone is silently CUT OFF
 * while the document still reports zero overflow. Content inside a deliberate
 * horizontal scroller (`overflow-x: auto | scroll`, e.g. a code block) is
 * allowed to extend. Returns a short description of each outermost offender.
 */
async function offscreenElements(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out = (r: DOMRect) =>
      r.width > 0 && (r.right > vw + 1 || r.left < -1);
    const inHorizontalScroller = (el: Element) => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === 'auto' || ox === 'scroll') {
          // A page-level scroller (as wide as the screen) is not a deliberate
          // horizontal scroller; only narrower ones are.
          if (p.getBoundingClientRect().width < vw - 1) return true;
        }
      }
      return false;
    };
    return [...document.querySelectorAll('body *')]
      .filter((el) => {
        if (!out(el.getBoundingClientRect())) return false;
        const parent = el.parentElement;
        if (parent && out(parent.getBoundingClientRect())) return false; // report outermost only
        return !inHorizontalScroller(el);
      })
      .map((el) => {
        const r = el.getBoundingClientRect();
        const text = (el.textContent ?? '').trim().slice(0, 40);
        return `<${el.tagName.toLowerCase()}> "${text}" spans ${Math.round(r.left)}..${Math.round(r.right)} (viewport ${vw})`;
      });
  });
}

test.describe('Mobile workspace — nav drawer', () => {
  test.skip(
    !auth,
    'No ~/.ugly-bot/auth.json — run logged in to a real session',
  );

  test('drawer opens, switches view, and closes; no horizontal overflow', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await enterStudioShell(page, auth!);
    await openProject(page); // mounts StudioProjectPage + chat

    // Desktop chrome is hidden on a phone: the top segmented tab control is gone.
    await expect(page.locator('[data-id="tab-preview"]')).toHaveCount(0);

    // The hamburger is present; the drawer starts closed.
    const toggle = page.locator('[data-id="mobile-nav-toggle"]');
    await expect(toggle).toBeVisible();
    await expect(
      page.locator('[data-id="mobile-nav-drawer"]'),
    ).not.toBeVisible();

    // Open the drawer, switch to Preview, drawer closes and the pane is shown.
    await toggle.click();
    await expect(page.locator('[data-id="mobile-nav-drawer"]')).toBeVisible();
    await page.locator('[data-id="mobile-view-preview"]').click();
    await expect(
      page.locator('[data-id="mobile-nav-drawer"]'),
    ).not.toBeVisible();
    await expect(page.locator('[data-id="preview-panel"]')).toBeVisible();

    // Re-open and dismiss via the scrim.
    await toggle.click();
    await expect(page.locator('[data-id="mobile-nav-drawer"]')).toBeVisible();
    await page
      .locator('[data-id="mobile-nav-scrim"]')
      .click({ position: { x: 360, y: 400 } });
    await expect(
      page.locator('[data-id="mobile-nav-drawer"]'),
    ).not.toBeVisible();

    // No horizontal overflow of the document at phone width.
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1); // allow sub-pixel rounding
  });

  test('database pane does not overflow the viewport at phone width', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await enterStudioShell(page, auth!);
    await openProject(page);
    await page.locator('[data-id="mobile-nav-toggle"]').click();
    await page.locator('[data-id="mobile-view-database"]').click();
    await expect(
      page.locator('[data-id="mobile-nav-drawer"]'),
    ).not.toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test('respects safe-area insets (simulated notch) in the workspace', async ({
    page,
  }) => {
    const TOP = 44;
    const BOTTOM = 34;
    await page.setViewportSize(PHONE);
    await enterStudioShell(page, auth!);
    await openProject(page);

    // env(safe-area-inset-*) is 0 in a desktop browser, so simulate a notch by
    // overriding the CSS vars the layout reads (this style tag wins the cascade).
    await page.addStyleTag({
      content: `:root { --safe-area-inset-top: ${TOP}px; --safe-area-inset-bottom: ${BOTTOM}px; }`,
    });

    // The header content (hamburger) clears the top inset instead of hiding
    // under the status bar.
    const toggleBox = await page
      .locator('[data-id="mobile-nav-toggle"]')
      .boundingBox();
    expect(toggleBox).not.toBeNull();
    expect(toggleBox!.y).toBeGreaterThanOrEqual(TOP - 2);

    // The composer clears the home indicator (bottom inset) — its bottom edge
    // sits at least BOTTOM px above the viewport bottom.
    const inputBox = await page
      .locator('[data-id="home-prompt-input"]')
      .boundingBox();
    expect(inputBox).not.toBeNull();
    expect(inputBox!.y + inputBox!.height).toBeLessThanOrEqual(
      PHONE.height - BOTTOM + 2,
    );
  });

  test('project picker fits a phone with no horizontal overflow', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await enterStudioShell(page, auth!); // lands on the picker (no project opened)
    // The picker's first action is the "New Project" card; "Create Project →"
    // now only appears on the form that card opens.
    await expect(
      page.getByRole('button', { name: /New Project/ }).first(),
    ).toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    expect(await offscreenElements(page)).toEqual([]);

    // The floating Run eval button clears the manifesto footer, which wraps
    // to several lines at phone width.
    const footer = page.locator('footer').last();
    await expect(footer).toBeVisible();
    // The footer fades/slides up after a delay; measure it once it has landed.
    await footer.evaluate((el) =>
      Promise.all(
        (el.parentElement ?? el).getAnimations().map((a) => a.finished),
      ),
    );
    const btn = await page.locator('[data-id="run-eval-button"]').boundingBox();
    const foot = await footer.boundingBox();
    expect(btn).not.toBeNull();
    expect(foot).not.toBeNull();
    expect(btn!.y + btn!.height).toBeLessThanOrEqual(foot!.y);
  });

  test('project picker hero clears the top safe-area inset (simulated notch)', async ({
    page,
  }) => {
    const TOP = 44;
    await page.setViewportSize(PHONE);
    await enterStudioShell(page, auth!);
    const hero = page.getByText('Pick your poison', { exact: false }).first();
    await expect(hero).toBeVisible();
    await page.addStyleTag({
      content: `:root { --safe-area-inset-top: ${TOP}px; }`,
    });

    const heroBox = await hero.boundingBox();
    expect(heroBox).not.toBeNull();
    expect(heroBox!.y).toBeGreaterThanOrEqual(TOP - 2);
  });
});

// The landing page renders for non-native browsers, so this needs NO auth.
test.describe('Mobile landing page', () => {
  test('landing has no horizontal overflow at phone width', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await page.goto('/'); // non-native browser → landing page
    // The redesigned landing dropped the "Three layers." copy; wait on its
    // hero heading instead.
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    // ...and nothing is clipped by the page's own scroller either.
    expect(await offscreenElements(page)).toEqual([]);
  });

  test('nav bar respects the top safe-area inset (simulated notch)', async ({
    page,
  }) => {
    const TOP = 44;
    await page.setViewportSize(PHONE);
    await page.goto('/');
    // The redesigned landing dropped the "Three layers." copy; wait on its
    // hero heading instead.
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.addStyleTag({
      content: `:root { --safe-area-inset-top: ${TOP}px; }`,
    });

    // The logo (first nav link) clears the status bar instead of hiding under it.
    const logoBox = await page.locator('a[href="/"]').first().boundingBox();
    expect(logoBox).not.toBeNull();
    expect(logoBox!.y).toBeGreaterThanOrEqual(TOP - 2);
  });
});
