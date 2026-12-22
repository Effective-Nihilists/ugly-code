import { test, expect } from '@playwright/test';
import { pathToFileURL } from 'node:url';

const url = pathToFileURL('docs/design/github-review.html').href;

for (const width of [1420, 390, 320]) {
  test(`GitHub design demo at ${width}px keeps edits private until review and gates merge`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width, height: 850 });
    await page.goto(url);
    const click = async (id: string) => {
      const scope = (await page.locator('dialog[open]').count())
        ? 'dialog '
        : '';
      await page.locator(`${scope}[data-do="${id}"]:visible`).first().click();
    };
    const showChat = async () => {
      if (width < 850) await click('pane:chat');
    };
    await click('git:pr:248');
    await showChat();
    await click('finding:1');
    await click('draft:1');
    await click('edit:0');
    await page.fill('#body', 'Keep the key stable, please.');
    await click('save');
    await showChat();
    await page.fill('#prompt', 'Draft feedback for this PR and send it');
    await click('ask');
    await expect(page.locator('textarea[data-index]')).toHaveCount(3);
    await click('short');
    await expect(page.locator('textarea[data-index="0"]')).toHaveValue(
      'Keep the key stable, please.',
    );
    await expect(page.locator('#verdict')).toHaveValue('Request changes');
    await click('post');
    await expect(page.locator('main')).toContainText(
      'Keep the key stable, please.',
    );
    await click('merge');
    await expect(page.locator('[data-do="land"]')).toHaveCount(0);
    await click('close');
    await click('update');
    await click('analyse');
    await click('review');
    await page.selectOption('#verdict', 'Approve');
    await click('post');
    await click('merge');
    await click('land');
    await expect(page.locator('main')).toContainText('Merged into main');
    if (width < 1161) await click('drawer');
    await click('rail:issue');
    await click('open:issue:245');
    await click('implement');
    await click('work');
    await click('create');
    await click('describe');
    await expect(page.locator('#body')).toHaveValue(/Closes #245/);
    await click('preview');
    await page.selectOption('#mode', 'Draft');
    await click('publish');
    await click('ready');
    await click('peer');
    await click('approved');
    await click('merge');
    await click('land');
    await expect(page.locator('main')).toContainText('Merged into main');
    expect(errors).toEqual([]);
  });
}

for (const width of [1420, 390]) {
  test(`Git library at ${width}px opens the exact checkout and scopes GitHub actions to the host`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.goto(url);
    const click = async (id: string) => {
      await page.locator(`[data-do="${id}"]:visible`).first().click();
    };
    const menu = async () => {
      if (width < 1161) await click('drawer');
    };
    const main = page.locator('main');
    const github = main.locator('[data-do="git:section:Pull requests"]');
    await click('git:page:sessions');
    await click('git:code:0');
    await click('git:codeTab:Chat');
    await page.fill('#sessionDraft', 'Keep my work');
    await click('git:codeTab:Code');
    await click('git:source:1');
    await click('git:fromCode');
    await expect(github).toBeVisible();
    await click('git:session');
    await expect(main).toContainText('expect(read(otherSession))');
    await click('git:codeTab:Chat');
    await expect(page.locator('#sessionDraft')).toHaveValue('Keep my work');
    await expect(page.locator('[data-do="git:page:git"]')).toHaveCount(0);
    await click('git:page:home');
    await click('git:page:git');
    await menu();
    await click('git:pick:1');
    await expect(main).toContainText('gitlab.com');
    await expect(github).toHaveCount(0);
    await click('git:add');
    await click('git:choose:2');
    await click('git:save');
    await expect(main).toContainText('Local only');
    await expect(github).toHaveCount(0);
    await click('git:clone');
    await page.fill('#url', 'git@example.org:team/experiments.git');
    await click('git:save');
    await expect(page.locator('#err')).toContainText('already');
    await page.selectOption('#machine', '1');
    await click('git:save');
    await expect(main).toContainText('Studio Mac');
    await expect(main).toContainText('example.org');
    await expect(github).toHaveCount(0);
    await click('git:clone');
    await page.selectOption('#picker', 'studio/atlas');
    await click('git:save');
    await expect(main).toContainText('atlas');
    await expect(github).toBeVisible();
    await click('create');
    await click('describe');
    await expect(page.locator('#body')).toHaveValue(/atlas/);
    await click('publish');
    await click('git:repo');
    await expect(main).toContainText('Document the development setup');
    await expect(main).not.toContainText('Retry failed webhook deliveries');
  });
}
