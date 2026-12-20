import { expect, test } from '@playwright/test';
import { authenticateAs, testAccount } from 'ugly-app/playwright';

// Studio's phone apps are native shells (platform ios/android) with no fs,
// process or task of their own: those reach a desktop only through a host. With
// no computer reachable the IDE Home used to call `task.enum` anyway and print
// `[UglyNative] channel "task.enum" requires a native shell`, a "SeStatus"
// header mash and "0 B of session data on this computer". A phone shell gets
// the phone Home instead: a calm empty state that says what to do, and no
// desktop channel calls at all.

const PHONE = {
  viewport: { width: 428, height: 926 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 3,
};

test('the Studio phone app with no computer shows the phone Home, not native errors', async ({
  browser,
  browserName,
}, info) => {
  test.skip(browserName !== 'chromium', 'one engine is enough');
  const acct = await testAccount('ugly-code-phone-shell');
  const ctx = await browser.newContext(PHONE);
  const page = await ctx.newPage();
  // The phone shell's UglyNative, as the iOS app installs it with no host
  // picked: every desktop channel rejects the way the proxy does.
  await page.addInitScript(() => {
    const calls: string[] = [];
    const w = window as unknown as Record<string, unknown>;
    w['__nativeCalls'] = calls;
    w['UglyNative'] = {
      platform: 'ios',
      subscribe: () => () => undefined,
      invoke: (channel: string) => {
        calls.push(channel);
        if (/^(task|fs|process|permissions)\./.test(channel))
          return Promise.reject(
            new Error(
              `[UglyNative] channel "${channel}" requires a native shell`,
            ),
          );
        return Promise.resolve(undefined);
      },
    };
  });
  await authenticateAs(page, acct);
  await page.goto('/');

  await expect(page.locator('[data-id="remote-home"]')).toBeVisible();
  await expect(page.locator('[data-id="harness-home"]')).toHaveCount(0);
  const empty = page.locator('[data-id="remote-home-empty"]');
  await expect(empty).toContainText('Open Ugly Studio on your computer');
  await expect(empty).toContainText('turn on Phone access');
  await expect(page.locator('[data-id="remote-home-error"]')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('native shell');
  await expect(page.locator('body')).not.toContainText(
    'session data on this computer',
  );
  await page.screenshot({ path: info.outputPath('phone-shell-empty.png') });

  const calls = (await page.evaluate(
    () => (window as unknown as { __nativeCalls: string[] }).__nativeCalls,
  )) as string[];
  expect(calls.filter((c) => /^(task|fs|process)\./.test(c))).toEqual([]);
  await ctx.close();
});
