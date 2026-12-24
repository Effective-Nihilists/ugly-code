import { expectSessionLayout } from './helpers/sessionLayout';
import { scriptedSocket } from './helpers/scriptedSocket';
import { expect, test, type Page } from '@playwright/test';
import {
  ASSET_PROMPT,
  ENABLE_3D_GENERATION,
} from '../../shared/harness/assets';

// The spending-limit card, the spend in the usage badge and the "generated" tag, against
// a scripted UglyNative: the proxy's snapshot carries a choice approval, or usage.assets.
const SID = 'sess-assets';
const CWD = '/w/pixel';
const TASK = `harness:claude:${SID}`;
const SHOTS = process.env['ASSET_SHOTS'];

const CHOICE = {
  title: 'Generated assets',
  body: 'This session wants to generate a picture: "a pixel-art treasure chest".\nHow much can it spend on generated assets?',
  options: [
    { id: 'cap5', label: '$5' },
    { id: 'cap10', label: '$10' },
    { id: 'unlimited', label: 'Unlimited' },
    { id: 'off', label: "Don't generate" },
  ],
};

const BASE_ITEMS = [
  {
    kind: 'user',
    id: 'u1',
    turn: 1,
    text: 'Make a 64x64 pixel-art treasure chest image.',
  },
];

const CARD_SNAPSHOT = {
  sessionId: SID,
  cwd: CWD,
  harness: 'claude',
  state: 'needs_you',
  items: BASE_ITEMS,
  pending: [
    {
      id: 'ap-1',
      toolName: 'ugly-code:asset-budget',
      input: {},
      askedAt: Date.now(),
      canAlwaysAllow: false,
      choice: CHOICE,
    },
  ],
  streamingText: '',
  usage: { weekPct: 40, contextPct: 20 },
  slashCommands: [],
  model: 'opus',
  turn: 1,
  queued: [],
};

const SPENT_SNAPSHOT = {
  ...CARD_SNAPSHOT,
  state: 'idle',
  pending: [],
  items: [
    ...BASE_ITEMS,
    {
      kind: 'tool',
      id: 't1',
      turn: 1,
      name: 'mcp__ugly_assets__generate_image',
      input: { prompt: 'a pixel-art treasure chest', path: 'assets/chest.jpg' },
      status: 'done',
      resultText: '{"path":"assets/chest.jpg"}',
      paths: ['assets/chest.jpg'],
    },
    {
      kind: 'assistant',
      id: 'a1',
      turn: 1,
      text: 'Saved the chest to assets/chest.jpg.',
    },
  ],
  usage: {
    weekPct: 40,
    contextPct: 20,
    assets: {
      cap: { kind: 'usd', usd: 5 },
      spentUsd: 0.4,
      entries: [
        {
          id: 'e1',
          kind: 'image',
          path: 'assets/chest.jpg',
          costUsd: 0.4,
          estimated: true,
          provider: 'ugly.bot',
          at: Date.now(),
          ok: true,
        },
      ],
      running: [],
    },
  },
};

async function install(
  page: Page,
  snapshot: unknown,
  answerOk = true,
): Promise<void> {
  await scriptedSocket(page);
  await page.addInitScript(
    ([snap, taskId, ok, sid, cwd]) => {
      const w = window as unknown as Record<string, unknown>;
      w['__AUTH_TOKEN__'] =
        'h.eyJ1c2VySWQiOiJ1Iiwic3ViIjoidSIsImV4cCI6OTk5OTk5OTk5OX0.s';
      const calls: { channel: string; payload: unknown }[] = [];
      w['__nativeCalls'] = calls;
      const subs = new Map<string, ((d: unknown) => void)[]>();
      w['__emit'] = (e: unknown): void => {
        for (const cb of subs.get(`task.event:${taskId}`) ?? [])
          cb({ event: 'proxy', data: e });
      };
      const started = (): {
        id: string;
        status: string;
        entry: string;
        kind: string;
      }[] => {
        const raw = sessionStorage.getItem('tasks');
        return raw === null ? [] : JSON.parse(raw);
      };
      const state = (snap as { state: string }).state;
      const pending = (snap as { pending: unknown[] }).pending.length;
      w['UglyNative'] = {
        platform: 'desktop',
        subscribe: (channel: string, cb: (d: unknown) => void) => {
          subs.set(channel, [...(subs.get(channel) ?? []), cb]);
          return () => {
            subs.set(
              channel,
              (subs.get(channel) ?? []).filter((x) => x !== cb),
            );
          };
        },
        invoke: (
          channel: string,
          payload: { id?: string; method?: string; payload?: unknown },
        ) => {
          calls.push({ channel, payload });
          // No harness-lsp task in this canned host: its calls fail, as on an older Studio.
          if (channel === 'task.call' && payload.id === 'harness-lsp')
            return Promise.reject(new Error('unknown task: harness-lsp'));
          if (channel === 'permissions.query')
            return Promise.resolve({
              granted: {
                fs: 'granted',
                process: 'granted',
                terminal: 'granted',
              },
            });
          if (channel === 'task.enum') {
            const live = {
              id: taskId,
              status: 'running',
              entry: 'x',
              kind: 'harness-proxy',
            };
            return Promise.resolve({
              tasks: [live, ...started().filter((t) => t.id !== taskId)],
            });
          }
          if (channel === 'task.start') {
            const p = payload as unknown as {
              id: string;
              entry: string;
              kind: string;
            };
            const all = started().filter((t) => t.id !== p.id);
            all.push({
              id: p.id,
              status: 'running',
              entry: p.entry,
              kind: p.kind,
            });
            sessionStorage.setItem('tasks', JSON.stringify(all));
            return Promise.resolve({ id: p.id });
          }
          // Studio's view of Claude Code, in the shape claudeCliDetect.ts checks.
          if (channel === 'cli.status')
            return Promise.resolve({
              home: '/Users/u',
              platform: 'darwin',
              path: '/Users/u/.local/bin/claude',
              version: '2.1.0',
              managed: false,
            });
          if (channel === 'fs.stat')
            return Promise.resolve({
              size: 1,
              isDirectory: false,
              isFile: true,
              mtimeMs: 1,
            });
          if (channel === 'task.call' && payload.id === taskId) {
            if (payload.method === 'status')
              return Promise.resolve({ state, pending });
            if (payload.method === 'attach') return Promise.resolve(snap);
            if (payload.method === 'ping') return Promise.resolve({ ok: true });
            if (payload.method === 'answer') return Promise.resolve({ ok });
            if (payload.method === 'recoveries') return Promise.resolve([]);
          }
          if (channel === 'task.call' && payload.id === 'harness-index') {
            if (payload.method === 'aiScan')
              return Promise.resolve({
                comments: [],
                truncated: false,
                timedOut: false,
                scannedAt: 0,
                errors: [],
              });
            if (payload.method === 'list')
              return Promise.resolve([
                {
                  sessionId: sid,
                  harness: 'claude',
                  title: 'Treasure chest',
                  cwd,
                  lastActive: Date.now(),
                  diskBytes: 1,
                  status: state,
                },
              ]);
            if (payload.method === 'listFavorites')
              return Promise.resolve({ ids: [] });
            if (payload.method === 'listSeen' || payload.method === 'markSeen')
              return Promise.resolve({ since: Date.now(), seen: {} });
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
            if (payload.method === 'repos')
              return Promise.resolve({ kind: 'single', root: cwd });
            if (payload.method === 'sessionWork')
              return Promise.resolve({
                files: [],
                filesOmitted: 0,
                moved: [],
                absent: [],
                absentInside: 0,
                commands: 0,
              });
            if (payload.method === 'changedSince')
              return Promise.resolve({
                changes: {
                  root: cwd,
                  entries: [{ path: `${cwd}/assets/chest.jpg`, change: 'new' }],
                },
              });
            return Promise.resolve([]);
          }
          return Promise.resolve(undefined);
        },
      };
    },
    [snapshot, TASK, answerOk, SID, CWD] as const,
  );
}

function answers(page: Page): Promise<unknown[]> {
  return page.evaluate(() =>
    (
      window as unknown as {
        __nativeCalls: { payload?: { method?: string; payload?: unknown } }[];
      }
    ).__nativeCalls
      .filter((c) => c.payload?.method === 'answer')
      .map((c) => c.payload?.payload),
  );
}

function errorsOf(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (
      m.type() === 'error' &&
      !/\[socket\]|fetching the script/.test(m.text())
    )
      errors.push(m.text());
  });
  return errors;
}

const url = `/s/${SID}?cwd=${encodeURIComponent(CWD)}`;

test('budget card shows four options and answering sends answers.choice', async ({
  page,
}) => {
  const errors = errorsOf(page);
  await install(page, CARD_SNAPSHOT);
  await page.goto(url);
  const card = page.locator('[data-id="approval-card-ap-1"]');
  await expect(card).toBeVisible();
  await expect(card.locator('[data-id="budget-title"]')).toHaveText(
    'Generated assets',
  );
  await expect(card.locator('[data-id="budget-body"]')).toContainText(
    'pixel-art treasure chest',
  );
  for (const [id, label] of [
    ['cap5', '$5'],
    ['cap10', '$10'],
    ['unlimited', 'Unlimited'],
    ['off', "Don't generate"],
  ] as const)
    await expect(card.locator(`[data-id="budget-${id}"]`)).toHaveText(label);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/card-light.png` });
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
  });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/card-dark.png` });
  await card.locator('[data-id="budget-cap5"]').click();
  await expect
    .poll(() => answers(page))
    .toEqual([
      {
        approvalId: 'ap-1',
        decision: { behavior: 'allow', answers: { choice: 'cap5' } },
      },
    ]);
  await expectSessionLayout(page);
  expect(errors).toEqual([]);
});

test('an answered card says so and keeps its buttons', async ({ page }) => {
  await install(page, CARD_SNAPSHOT, false);
  await page.goto(url);
  await page.locator('[data-id="budget-cap10"]').click();
  await expect(page.locator('[data-id="budget-note"]')).toHaveText(
    'This request was already answered.',
  );
  await expect(page.locator('[data-id="budget-cap10"]')).toBeEnabled();
});

test('session row and Home show needs you while the card is pending', async ({
  page,
}) => {
  await install(page, CARD_SNAPSHOT);
  await page.goto('/');
  await expect(page.locator(`[data-id="session-row-${SID}"]`)).toContainText(
    'Needs you',
  );
  await expect(page.locator(`[data-id="inbox-row-${SID}"]`)).toBeVisible();
});

test('reload keeps the card', async ({ page }) => {
  await install(page, CARD_SNAPSHOT);
  await page.goto(url);
  await expect(page.locator('[data-id="budget-cap5"]')).toBeVisible();
  await page.reload();
  await expect(page.locator('[data-id="budget-cap5"]')).toBeVisible();
  await expect(page.locator('[data-id="budget-off"]')).toBeVisible();
});

test('usage badge shows Assets $0.40 of $5 and the popover lists the file', async ({
  page,
}) => {
  // WebKit requests the production manifest on the Vite test server.
  await page.route('**/manifest.webmanifest', (route) =>
    route.fulfill({ json: {} }),
  );
  const errors = errorsOf(page);
  await install(page, SPENT_SNAPSHOT);
  await page.goto(url);
  await page.locator('[data-id="tools-t1-toggle"]').click();
  await expect(page.locator('[data-id="tool-t1"]')).toContainText(
    'Generate image',
  );
  const badge = page.locator('[data-id="usage-badge"]');
  await expect(badge).toContainText('Assets $0.40 of $5');
  await badge.click();
  const pop = page.locator('[data-id="usage-details"]');
  const account = pop.getByRole('link', {
    name: 'Manage Anthropic credits and plan',
  });
  await expect(account).toHaveAttribute(
    'href',
    'https://claude.ai/settings/usage',
  );
  await expect(account).toHaveAttribute('target', '_blank');
  await expect(pop.locator('[data-id="usage-assets-limit"]')).toHaveText('$5');
  await expect(pop.locator('[data-id="usage-assets-spent"]')).toHaveText(
    '$0.40',
  );
  const row = pop.locator('[data-id="usage-asset-assets/chest.jpg"]');
  await expect(row).toContainText('Picture · chest.jpg');
  await expect(row).toContainText('about $0.40');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/popover-light.png` });
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
  });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/popover-dark.png` });
  await row.click();
  const opened = page.locator('[data-id="file-preview-popup"]');
  await expect(opened).toBeVisible();
  await expect(opened).toContainText('chest.jpg');
  await expect
    .poll(async () =>
      page.evaluate(() =>
        (
          window as unknown as { __nativeCalls: { payload?: unknown }[] }
        ).__nativeCalls.some((c) =>
          (JSON.stringify(c.payload) ?? '').includes(
            '/w/pixel/assets/chest.jpg',
          ),
        ),
      ),
    )
    .toBe(true);
  expect(errors).toEqual([]);
});

test('the usage popover follows the job: running while open, then the settled spend', async ({
  page,
}) => {
  const errors = errorsOf(page);
  const spent = SPENT_SNAPSHOT.usage.assets;
  const running = {
    ...SPENT_SNAPSHOT,
    usage: {
      ...SPENT_SNAPSHOT.usage,
      assets: {
        ...spent,
        running: [
          {
            id: 'j1',
            kind: 'music',
            label: 'assets/loop.mp3',
            startedAt: Date.now(),
          },
        ],
      },
    },
  };
  await install(page, running);
  await page.goto(url);
  const badge = page.locator('[data-id="usage-badge"]');
  await expect(badge).toContainText('Assets $0.40 of $5');
  await badge.click();
  const pop = page.locator('[data-id="usage-details"]');
  await expect(pop).toContainText('Generating music track');

  // The job ends while the popover is open: it shows the new spend, not the old job.
  await page.evaluate(
    ([assets]) => {
      (window as unknown as { __emit: (e: unknown) => void }).__emit({
        type: 'usage',
        usage: { weekPct: 40, contextPct: 20, assets },
      });
    },
    [
      {
        ...spent,
        spentUsd: 0.45,
        entries: [
          {
            id: 'e2',
            kind: 'music',
            path: 'assets/loop.mp3',
            costUsd: 0.05,
            estimated: false,
            provider: 'ugly.bot',
            at: Date.now(),
            ok: true,
          },
          ...spent.entries,
        ],
        running: [],
      },
    ] as const,
  );
  await expect(badge).toContainText('Assets $0.45 of $5');
  await expect(pop.locator('[data-id="usage-assets-spent"]')).toHaveText(
    '$0.45',
  );
  await expect(pop).not.toContainText('Generating music track');
  await expect(
    pop.locator('[data-id="usage-asset-assets/loop.mp3"]'),
  ).toContainText('Music track · loop.mp3');
  expect(errors).toEqual([]);
});

test('generated tag in the files popup', async ({ page }) => {
  await install(page, SPENT_SNAPSHOT);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(url);
  await page.locator('[data-id="session-menu-open"]').click();
  await page.locator('[data-id="assets-button"]').click();
  const rail = page.locator('[data-id="assets-popup"]');
  await expect(rail).toBeVisible();
  await expect(rail).toContainText('generated');
  await expect(rail).toContainText('new');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/rail.png` });
});

test('menu item opens the popup with the prompt text', async ({ page }) => {
  const errors = errorsOf(page);
  await install(page, SPENT_SNAPSHOT);
  await page.goto(url);
  await page.locator('[data-id="session-menu-open"]').click();
  await page.locator('[data-id="menu-what-we-add"]').click();
  const pop = page.locator('[data-id="what-we-add-popup"]');
  await expect(pop).toBeVisible();
  // The text the sessions get, whichever way the 3D flag is set.
  const prompt = pop.locator('[data-id="what-we-add-prompt"]');
  await expect(prompt).toContainText(ASSET_PROMPT.split('\n')[0] ?? '');
  if (ENABLE_3D_GENERATION) await expect(prompt).toContainText('3D models');
  else await expect(prompt).not.toContainText('3D');
  await expect(pop.locator('[data-id="what-we-add-prompt"]')).toContainText(
    'tell the user instead of faking the asset.',
  );
  await expect(pop.locator('[data-id="what-we-add-version"]')).toContainText(
    '1',
  );
  await expect(
    pop.locator('[data-id="what-we-add-tool-generate_image"]'),
  ).toContainText('paid');
  await expect(
    pop.locator('[data-id="what-we-add-tool-quote_asset"]'),
  ).toContainText('free');
  await expect(
    pop.locator('[data-id="what-we-add-tool-blender_run"]'),
  ).toContainText('asks first');
  await expect(page.locator('[data-id="session-menu"]')).toHaveCount(0);
  await page.waitForTimeout(500);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/what-we-add-light.png` });
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'dark');
  });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/what-we-add-dark.png` });
  expect(errors).toEqual([]);
});
