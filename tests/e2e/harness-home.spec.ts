import { expect, test, type Page } from '@playwright/test';
import { expectClean } from 'ugly-app/playwright';

// Home page against a scripted UglyNative (the same window.UglyNative seam the
// native-gate spec drives): the harness-index task answers `list`/`deleteSession`,
// and one harness proxy task reports a pending approval.
const NOW = Date.now();
const MB = 1024 * 1024;
const ROWS = [
  {
    sessionId: 'live-1',
    harness: 'claude',
    title: 'Lead form: dedupe Meta leads',
    cwd: '/w/overhaul',
    branch: 'main',
    lastActive: NOW - 4 * 60_000,
    diskBytes: 212 * MB,
    status: 'idle',
  },
  {
    sessionId: 'big-2',
    harness: 'claude',
    title: 'Voxel water shader pass',
    cwd: '/w/all-mine-sky',
    branch: 'main',
    lastActive: NOW - 5 * 86_400_000,
    diskBytes: 2200 * MB,
    status: 'not_running',
  },
  // Started outside ugly-code (a terminal): on disk, no proxy of ours.
  {
    sessionId: 'term-3',
    harness: 'claude',
    title: 'Studio sync conflicts',
    cwd: '/w/ugly-studio',
    lastActive: NOW - 60_000,
    diskBytes: 96 * MB,
    status: 'not_running',
  },
];

async function installScriptedNative(
  page: Page,
  deleteOk: boolean,
): Promise<void> {
  await page.addInitScript(
    ([rows, ok]) => {
      const w = window as unknown as Record<string, unknown>;
      w['__AUTH_TOKEN__'] =
        'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
      const started: {
        id: string;
        status: string;
        entry: string;
        kind: string;
      }[] = [];
      const calls: { channel: string; payload: unknown }[] = [];
      w['__nativeCalls'] = calls;
      const liveTask = {
        id: 'harness:claude:live-1',
        status: 'running',
        entry: 'x',
        kind: 'harness-proxy',
      };
      // A live Codex session that heard the account's rate-limit windows.
      const codexTask = {
        id: 'harness:codex:thr-9',
        status: 'running',
        entry: 'x',
        kind: 'harness-proxy',
      };
      w['UglyNative'] = {
        platform: 'desktop',
        subscribe: () => () => undefined,
        invoke: (
          channel: string,
          payload: { id?: string; method?: string },
        ) => {
          calls.push({ channel, payload });
          if (channel === 'task.enum')
            return Promise.resolve({
              tasks: [liveTask, codexTask, ...started],
            });
          if (channel === 'task.start') {
            const p = payload as unknown as {
              id: string;
              entry: string;
              kind: string;
            };
            started.push({
              id: p.id,
              status: 'running',
              entry: p.entry,
              kind: p.kind,
            });
            return Promise.resolve({ id: p.id });
          }
          if (channel === 'task.stop') return Promise.resolve(undefined);
          if (channel === 'task.call') {
            if (payload.id === 'harness:claude:live-1')
              return Promise.resolve({ state: 'needs_you', pending: 1 });
            if (payload.id === 'harness:codex:thr-9')
              return Promise.resolve({
                state: 'idle',
                pending: 0,
                sessionId: 'thr-9',
                limits: { fiveHourPct: 42, weekPct: 61, at: 1 },
              });
            if (payload.method === 'list') return Promise.resolve(rows);
            if (payload.method === 'deleteSession')
              return Promise.resolve({ ok });
            // Phone access: this computer and its link to code.ugly.bot.
            if (payload.method === 'computer')
              return Promise.resolve({
                id: 'e2e-mac-abcd2345',
                name: 'E2E Mac',
              });
            if (payload.method === 'remoteStatus')
              return Promise.resolve({
                enabled: true,
                connected: true,
                registered: true,
                watching: 0,
              });
            // Favorites persist in localStorage, standing in for ~/.ugly-code/favorites.json.
            const favs = (): string[] =>
              JSON.parse(localStorage.getItem('favs') ?? '[]') as string[];
            if (payload.method === 'listFavorites')
              return Promise.resolve({ ids: favs() });
            // Seen-tracking began before every row finished, so nothing reads as New here.
            if (payload.method === 'listSeen' || payload.method === 'markSeen')
              return Promise.resolve({ since: Date.now(), seen: {} });
            if (payload.method === 'setFavorite') {
              const p = (
                payload as unknown as {
                  payload: { sessionId: string; favorite: boolean };
                }
              ).payload;
              const next = p.favorite
                ? [p.sessionId, ...favs().filter((x) => x !== p.sessionId)]
                : favs().filter((x) => x !== p.sessionId);
              localStorage.setItem('favs', JSON.stringify(next));
              return Promise.resolve({ ids: next });
            }
          }
          return Promise.resolve(undefined);
        },
      };
    },
    [ROWS, deleteOk] as const,
  );
}

test('Home shows the live inbox and the session table', async ({
  page,
}, info) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    // The scripted token is not a real session (the dev server closes the socket
    // with 4001) and the dev server has no service-worker script: both are test
    // scaffolding, not Home errors.
    if (
      m.type() === 'error' &&
      !/\[socket\]|fetching the script/.test(m.text())
    )
      errors.push(m.text());
  });
  await installScriptedNative(page, true);
  await page.goto('/');

  await expect(page.locator('[data-id="inbox-row-live-1"]')).toBeVisible();
  await expect(
    page.locator('[data-id="inbox"] [data-id^="inbox-row-"]'),
  ).toHaveCount(1);
  await expect(page.locator('[data-id^="session-row-"]')).toHaveCount(3);
  await expect(page.locator('[data-id="disk-big-2"]')).toHaveText('2.1 GB');
  await expect(page.locator('[data-id="session-row-live-1"]')).toContainText(
    'Needs you',
  );
  await expect(page.locator('[data-id="session-row-term-3"]')).toContainText(
    'Not running',
  );
  await expect(
    page.locator('[data-id="session-row-term-3"]'),
  ).not.toContainText('terminal');
  await expect(page.locator('[data-id="home-footer"]')).toContainText(
    'Claude keeps',
  );
  await expect(page.locator('[data-id="home-footer"]')).toContainText(
    '3 sessions are over 50 MB',
  );
  // The account's windows a live Codex session reported; Claude reported none.
  await expect(page.locator('[data-id="home-budget-codex"]')).toHaveText(
    'Codex: 42% of 5-hour · 61% of week',
  );
  await expect(page.locator('[data-id="home-budget-claude"]')).toHaveCount(0);
  await expect(page.locator('[data-id="phone-access-status"]')).toContainText(
    'E2E Mac',
  );
  await expect(page.locator('[data-id="phone-access-status"]')).toContainText(
    'Phone access is on',
  );
  await expect(page.locator('[data-id="phone-access-toggle"]')).toHaveText(
    'Phone access: On',
  );

  // Who can use it, said plainly next to the switch (there is no per-phone pairing).
  await expect(page.locator('[data-id="phone-access-note"]')).toHaveText(
    "Anyone signed in to your ugly.bot account can use this computer's sessions from a browser while this is on.",
  );
  await expect(page.locator('[data-id^="phone-request"]')).toHaveCount(0);
  await page
    .locator('[data-id="phone-access"]')
    .screenshot({ path: info.outputPath('desktop-phone-access.png') });

  await expectClean(page);
  expect(errors).toEqual([]);
});

test('at phone width the table headers do not overlap and Active/Disk step aside', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.setViewportSize({ width: 428, height: 926 });
  await page.goto('/');
  await expect(page.locator('[data-id="session-row-live-1"]')).toBeVisible();
  const headers = page.locator(
    '[data-id="session-table"] [role="columnheader"]:visible',
  );
  await expect(headers).toHaveText(['Session', 'Status']);
  const [session, status] = await Promise.all([
    headers.nth(0).boundingBox(),
    headers.nth(1).boundingBox(),
  ]);
  expect(session).not.toBeNull();
  expect(status).not.toBeNull();
  if (session === null || status === null) return;
  // The bug: Session shrank to 0 px and printed over Status ("SeStatus").
  expect(session.width).toBeGreaterThan(60);
  expect(session.x + session.width).toBeLessThanOrEqual(status.x);
  await expect(page.locator('[data-id="disk-big-2"]')).toBeHidden();
});

test('clicking a row opens the session route with its cwd', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.goto('/');
  await page.locator('[data-id="open-big-2"]').click();
  await expect(page).toHaveURL(/\/s\/big-2\?.*cwd=%2Fw%2Fall-mine-sky/);
});

test('a session started outside ugly-code opens like any other', async ({
  page,
}) => {
  await installScriptedNative(page, true);
  await page.goto('/');
  await expect(page.locator('[data-id="open-term-3"]')).toHaveAttribute(
    'aria-label',
    'Open Studio sync conflicts',
  );
  await page.locator('[data-id="open-term-3"]').click();
  await expect(page).toHaveURL(/\/s\/term-3\?.*cwd=%2Fw%2Fugly-studio/);
});

test('delete confirms with the size and reports a running session', async ({
  page,
}) => {
  await installScriptedNative(page, false);
  await page.goto('/');
  await expect(page.locator('[data-id="menu-live-1"]')).toBeVisible();

  // Only a session our own proxy runs is refused.
  await page.locator('[data-id="menu-live-1"]').click();
  await expect(page.locator('[data-id="session-menu-delete"]')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-id="session-menu"]')).toHaveCount(0);

  // A session with no proxy of ours (started in a terminal) can be deleted.
  await page.locator('[data-id="menu-term-3"]').click();
  await expect(page.locator('[data-id="session-menu-delete"]')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-id="session-menu"]')).toHaveCount(0);

  await page.locator('[data-id="menu-big-2"]').click();
  await page.locator('[data-id="session-menu-delete"]').click();
  await expect(page.locator('[data-id="delete-session-size"]')).toHaveText(
    '2.1 GB',
  );
  await page.locator('[data-id="delete-session-confirm"]').click();
  await expect(page.locator('[data-id="delete-session-error"]')).toHaveText(
    "This session is running, so it can't be deleted.",
  );
});

test('the old studio shell stays reachable at /classic', async ({ page }) => {
  await installScriptedNative(page, true);
  await page.goto('/classic');
  await expect(page.locator('[data-id="harness-home"]')).toHaveCount(0);
});

test('a long session list scrolls under a fixed header', async ({ page }) => {
  const many = Array.from({ length: 40 }, (_, i) => ({
    ...ROWS[2],
    sessionId: `many-${i}`,
    title: `Session ${i}`,
  }));
  await page.addInitScript((rows) => {
    (window as unknown as Record<string, unknown>)['__rows'] = rows;
  }, many);
  await installScriptedNative(page, true);
  await page.addInitScript(() => {
    const w = window as unknown as {
      UglyNative: {
        invoke: (c: string, p: { method?: string }) => Promise<unknown>;
      };
      __rows: unknown;
    };
    const inner = w.UglyNative.invoke;
    w.UglyNative.invoke = (c, p) =>
      c === 'task.call' && p.method === 'list'
        ? Promise.resolve(w.__rows)
        : inner(c, p);
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  await expect(page.locator('[data-id="session-row-many-39"]')).toBeAttached();

  // The scroller is ScrollView's inner overflow container; tag it to address it.
  await page.locator('[data-id="home-scroll"]').evaluate((root) => {
    const el = [...root.querySelectorAll('div')].find(
      (d) => getComputedStyle(d).overflowY === 'auto',
    );
    el?.setAttribute('data-test-scroller', '1');
  });
  const scroller = page.locator('[data-test-scroller]');
  const m = await scroller.evaluate((el) => ({
    sh: el.scrollHeight,
    ch: el.clientHeight,
  }));
  expect(m.sh).toBeGreaterThan(m.ch);
  expect(m.ch).toBeLessThanOrEqual(720);
  await scroller.hover();
  await page.mouse.wheel(0, 4000);
  await expect
    .poll(() => scroller.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
  await expect(
    page.locator('[data-id="session-row-many-39"]'),
  ).toBeInViewport();
  // The search field and New session stay usable at the top of the page.
  await page.mouse.wheel(0, -8000);
  await page.locator('[data-id="home-search"] input').fill('Session 39');
  await expect(page.locator('[data-id^="session-row-"]')).toHaveCount(1);
  await expect(page.locator('[data-id="home-filters"]')).toHaveAttribute(
    'role',
    'tablist',
  );
  await page.locator('[data-id="filter-largest"]').click();
  await expect(page.locator('[data-id="filter-largest"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('starring a session moves it into Favorites, and it stays there after a reload', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await installScriptedNative(page, true);
  await page.goto('/');
  const rows = page.locator(
    '[data-id="session-table"] [data-id^="session-row-"]',
  );
  await expect(rows).toHaveCount(3);
  await expect(page.locator('[data-id="group-favorites"]')).toHaveCount(0);

  const star = page.locator('[data-id="favorite-big-2"]');
  await expect(star).toHaveAttribute('aria-pressed', 'false');
  await expect(star).toHaveAttribute('aria-label', 'Add to favorites');
  await page.locator('[data-id="session-row-big-2"]').hover();
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await expect(star).toHaveAttribute('aria-label', 'Remove from favorites');
  await expect(page.locator('[data-id="group-favorites"]')).toBeVisible();
  await expect(rows.first()).toHaveAttribute('data-id', 'session-row-big-2');

  await page.reload();
  await expect(page.locator('[data-id="group-favorites"]')).toBeVisible();
  await expect(rows.first()).toHaveAttribute('data-id', 'session-row-big-2');
  await expect(page.locator('[data-id="favorite-big-2"]')).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // The Favorites filter keeps only starred sessions.
  await page.locator('[data-id="filter-favorites"]').click();
  await expect(rows).toHaveCount(1);
  await page.locator('[data-id="filter-all"]').click();

  // Unstar: back to one plain list.
  await page.locator('[data-id="favorite-big-2"]').click();
  await expect(page.locator('[data-id="group-favorites"]')).toHaveCount(0);
  await expectClean(page);
  expect(errors).toEqual([]);
});
