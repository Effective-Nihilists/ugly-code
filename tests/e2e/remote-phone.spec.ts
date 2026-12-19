import type {
  Options,
  PermissionResult,
  SDKMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import {
  authenticateAs,
  expectClean,
  testAccount,
  type TestAccount,
} from 'ugly-app/playwright';
import {
  SessionProxy,
  type ProxyDeps,
  type QueryLike,
} from '../../client/harness/proxy/SessionProxy';
import {
  createRelayLink,
  nodeWsFactory,
  type RelayLink,
} from '../../client/harness/remote/relayLink';
import type { ComputerFs } from '../../client/harness/remote/computerIdentity';
import {
  createRemoteHost,
  type RemoteHost,
} from '../../client/harness/remote/remoteHost';
import {
  createPairing,
  createRemoteSettings,
  type Pairing,
} from '../../client/harness/remote/remoteSettings';
import type { RemoteSessionRow } from '../../shared/harness/remote';
import type { ProxyEvent } from '../../shared/harness/types';

// Phone access end to end, against a real dev server with a local NATS (the relay
// delivers frames to the user's sockets through it). The desktop side runs in this
// process: the real relay link and computer host over a real SessionProxy whose
// Claude query is scripted. A phone-sized browser, signed in as the same user,
// lists the computer, opens the session and answers the approval; the desktop's
// tool callback must resolve "allow". A second user is refused everywhere.
//
// Needs: the dev server started with NATS_URL (see PLAYWRIGHT_BASE_URL), e.g.
//   nats-server -p 4257 & PORT=4657 NATS_URL=nats://127.0.0.1:4257 npx ugly-app dev
//   PLAYWRIGHT_BASE_URL=http://localhost:4657 npx playwright test remote-phone --project=chromium
// Without NATS the relay cannot reach sockets on Node, so the spec skips.

const SID = 'e2e-remote-session-1';
const COMPUTER = { id: 'e2e-desk-k3m7q2zp', name: 'E2E Desk' };
const PHONE = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 3,
};

type CanUse = NonNullable<Options['canUseTool']>;

/** ~/.ugly-code for the in-process desktop, in memory. */
function memFs(): ComputerFs {
  const files = new Map<string, string>();
  return {
    readFile: (p) => {
      const f = files.get(p);
      return f === undefined
        ? Promise.reject(new Error('ENOENT'))
        : Promise.resolve(f);
    },
    writeFile: (p, d) => {
      files.set(p, d);
      return Promise.resolve();
    },
    rename: (a, b) => {
      files.set(b, files.get(a) ?? '');
      files.delete(a);
      return Promise.resolve();
    },
    mkdir: () => Promise.resolve(),
  };
}

interface Desktop {
  pairing: Pairing;
  proxy: SessionProxy;
  canUse: () => CanUse;
  host: RemoteHost;
  link: RelayLink;
  stop: () => void;
}

/** A Claude query that never says anything on its own; the test drives the approval. */
function scriptedQuery(): QueryLike {
  return {
    interrupt: () => Promise.resolve(undefined),
    setModel: () => Promise.resolve(),
    getContextUsage: (() =>
      Promise.resolve({
        percentage: 12,
      })) as unknown as QueryLike['getContextUsage'],
    [Symbol.asyncIterator]() {
      return {
        next: () => new Promise<IteratorResult<SDKMessage>>(() => undefined),
      };
    },
  };
}

async function startDesktop(
  origin: string,
  acct: TestAccount,
): Promise<Desktop> {
  let options: Options | undefined;
  const listeners = new Set<(e: ProxyEvent) => void>();
  const deps: ProxyDeps = {
    startQuery(prompt: AsyncIterable<SDKUserMessage>, o: Options) {
      options = o;
      void (async () => {
        for await (const _m of prompt) {
          // The scripted query reads prompts and says nothing.
        }
      })();
      return scriptedQuery();
    },
    loadHistory: () => Promise.resolve([]),
    maxSnapshotTurn: () => Promise.resolve(0),
    snapshot: () => Promise.resolve(false),
    snapshotEnd: () => Promise.resolve(null),
    restore: () => Promise.reject(new Error('no undo in e2e')),
    undoPreview: (turn: number) =>
      Promise.resolve({ turn, files: [], skipped: [] }),
    listRecoveries: () => Promise.resolve([]),
    restoreRecovery: () => Promise.reject(new Error('no recovery in e2e')),
    emit: (e) => {
      for (const l of listeners) l(e);
    },
    setTaskSnapshot: () => undefined,
    now: () => Date.now(),
  };
  const proxy = new SessionProxy(
    {
      sessionId: SID,
      cwd: '/w/demo-app',
      resume: false,
      claudePath: '/bin/claude',
    },
    deps,
  );
  await proxy.start();
  await proxy.send('Run the unit tests and fix what fails.');

  const settings = await createRemoteSettings(memFs(), '/home/e2e');
  await settings.update((x) => ({ ...x, enabled: true }));
  const pairing = createPairing(settings, () => Date.now());

  const link = createRelayLink({
    origin,
    token: acct.token,
    ws: nodeWsFactory(),
    fetch: globalThis.fetch.bind(globalThis),
  });
  const rec = (p: unknown): Record<string, unknown> =>
    typeof p === 'object' && p !== null ? (p as Record<string, unknown>) : {};
  const host = createRemoteHost({
    link,
    computer: () => COMPUTER,
    pairing,
    now: () => Date.now(),
    tasks: {
      liveSessions: () => Promise.resolve([SID]),
      async call(_sid, method, payload) {
        const p = rec(payload);
        switch (method) {
          case 'attach':
            return proxy.attach();
          case 'send':
            return proxy.send(String(p['text']));
          case 'answer':
            return proxy.answer(
              String(p['approvalId']),
              p['decision'] as Parameters<SessionProxy['answer']>[1],
            );
          case 'interrupt':
            return proxy.interrupt();
          case 'ping':
            proxy.ping({
              viewerId: String(p['viewerId']),
              visible: p['visible'] === true,
              remote: true,
            });
            return { ok: true };
          case 'status': {
            const s = proxy.attach();
            return {
              state: s.state,
              pending: s.pending.length,
              ...proxy.presence(Date.now()),
            };
          }
          default:
            throw new Error(`unknown method ${method}`);
        }
      },
      listen(_sid, cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      start: () => Promise.resolve(),
    },
    listRows: () => {
      const s = proxy.attach();
      const status: RemoteSessionRow['status'] =
        s.state === 'needs_you'
          ? 'needs_you'
          : s.state === 'running'
            ? 'working'
            : 'idle';
      return Promise.resolve([
        {
          sessionId: SID,
          title: 'Fix the failing unit tests',
          repo: 'demo-app',
          lastActive: Date.now() - 60_000,
          status,
          pending: s.pending.length,
        },
      ]);
    },
  });
  const tick = setInterval(() => {
    void host.tick();
  }, 3000);
  await expect
    .poll(() => host.status().registered, { timeout: 20_000 })
    .toBe(true);
  if (options?.canUseTool === undefined)
    throw new Error('the proxy did not hand canUseTool to the query');
  const canUse = options.canUseTool;
  return {
    pairing,
    proxy,
    canUse: () => canUse,
    host,
    link,
    stop: () => {
      clearInterval(tick);
      host.stop();
      link.close();
    },
  };
}

async function phonePage(
  browser: Browser,
  acct: TestAccount,
): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext(PHONE);
  const page = await ctx.newPage();
  await authenticateAs(page, acct);
  return { ctx, page };
}

test.describe('phone access', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'one engine is enough for the relay',
  );
  test.skip(
    process.env['PLAYWRIGHT_BASE_URL'] === undefined,
    'needs a dev server started with NATS_URL (see the header)',
  );

  let owner: TestAccount;
  let stranger: TestAccount;
  let desktop: Desktop;

  test.beforeAll(async ({ baseURL }) => {
    owner = await testAccount('ugly-code-remote-owner');
    stranger = await testAccount('ugly-code-remote-stranger');
    desktop = await startDesktop(baseURL ?? '', owner);
  });

  test.afterAll(() => {
    desktop.stop(); // idempotent
  });

  test('a phone is refused until the desktop allows it, then answers approvals (also a large Write)', async ({
    browser,
  }, info) => {
    const decided: Promise<PermissionResult> = desktop.canUse()(
      'Bash',
      { command: 'pnpm run test' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-e2e-1',
        suggestions: [],
      },
    );

    const { ctx, page } = await phonePage(browser, owner);
    await page.goto('/');
    await expect(page.locator('[data-id="remote-home"]')).toBeVisible();
    const computer = page.locator(`[data-id="remote-computer-${COMPUTER.id}"]`);
    await expect(
      computer.locator('[data-id="remote-computer-name"]'),
    ).toHaveText(COMPUTER.name);

    // Not paired yet: the computer says nothing about its sessions, and asks the desktop.
    await expect(
      computer.locator('[data-id="remote-computer-offline"]'),
    ).toHaveText('Approve this phone on your computer.');
    await expect(
      computer.locator('[data-id="remote-computer-state"]'),
    ).toHaveText('Waiting for approval');
    await expect(page.locator(`[data-id="remote-session-${SID}"]`)).toHaveCount(
      0,
    );
    await expect
      .poll(() => desktop.pairing.requests(Date.now()).length)
      .toBe(1);
    const req = desktop.pairing.requests(Date.now())[0];
    expect(req?.label).toMatch(/ on /);
    await page.screenshot({ path: info.outputPath('phone-unpaired.png') });

    // The desktop user allows it (the Allow button on desktop Home calls this).
    await desktop.pairing.decide(req?.id ?? '', true);
    await page.locator('[data-id="remote-refresh"]').click();
    const row = page.locator(`[data-id="remote-session-${SID}"]`);
    await expect(row).toContainText('Fix the failing unit tests');
    await expect(page.locator(`[data-id="remote-status-${SID}"]`)).toHaveText(
      'Needs you',
    );
    await page.screenshot({ path: info.outputPath('phone-home.png') });
    await expectClean(page);

    await row.click();
    await expect(page).toHaveURL(new RegExp(`/${COMPUTER.id}/${SID}$`));
    await expect(page.locator('[data-id="remote-session-title"]')).toHaveText(
      'Fix the failing unit tests',
    );
    const card = page.locator('[data-id="approval-card-tool-e2e-1"]');
    await expect(card).toBeVisible();
    await expect(card).toContainText('pnpm run test');
    await expect(page.locator('[data-id="remote-session-status"]')).toHaveText(
      'Needs you',
    );
    await page.screenshot({ path: info.outputPath('phone-session.png') });
    await expectClean(page);

    // The phone is a live viewer: the desktop proxy sees a remote viewer looking.
    await expect
      .poll(() => desktop.proxy.presence(Date.now()).remoteViewers)
      .toBeGreaterThan(0);

    await card.locator('[data-id="approval-allow"]').click();
    const r = await decided;
    expect(r.behavior).toBe('allow');
    await expect(card).toHaveCount(0);

    // A 120 KB Write: the phone gets a preview, answers it, and Claude gets the full input.
    const content = `export const big = '${'x'.repeat(120 * 1024)}';\n`;
    const write: Promise<PermissionResult> = desktop.canUse()(
      'Write',
      { file_path: '/w/demo-app/big.ts', content },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-e2e-write',
        suggestions: [],
      },
    );
    const wcard = page.locator('[data-id="approval-card-tool-e2e-write"]');
    await expect(wcard).toBeVisible();
    await expect(wcard).toContainText('big.ts');
    await wcard.locator('[data-id="approval-allow"]').click();
    const w = await write;
    expect(w.behavior).toBe('allow');
    expect(w.behavior === 'allow' && w.updatedInput?.['content']).toBe(content);
    await expect(wcard).toHaveCount(0);
    await ctx.close();
  });

  test('phone access off: the computer shows Offline', async ({ browser }) => {
    // The desktop switch stops the link and its host, exactly like this.
    desktop.stop();
    const { ctx, page } = await phonePage(browser, owner);
    await page.goto('/remote');
    const computer = page.locator(`[data-id="remote-computer-${COMPUTER.id}"]`);
    await expect(
      computer.locator('[data-id="remote-computer-state"]'),
    ).toHaveText('Offline', { timeout: 30_000 });
    await expect(page.locator(`[data-id="remote-session-${SID}"]`)).toHaveCount(
      0,
    );
    await ctx.close();
  });

  test('a different user is refused', async ({ browser, baseURL }) => {
    const { ctx, page } = await phonePage(browser, stranger);

    // The stranger is signed in (their own list works, and is empty of the owner's computer).
    const mine = await page.request.post(
      `${baseURL ?? ''}/api/remoteComputers`,
      { data: { input: {} } },
    );
    expect(mine.status()).toBe(200);
    expect(JSON.stringify(await mine.json())).not.toContain(COMPUTER.id);

    // The API: a call to the owner's computer is refused and nothing is delivered.
    // (Node answers 500 and Workers 400, both with the refusal's text: ugly-app has no 403.)
    const res = await page.request.post(`${baseURL ?? ''}/api/remoteCall`, {
      data: {
        input: {
          computerId: COMPUTER.id,
          callId: 'c-stranger-0001',
          viewerId: 'v-stranger-0001',
          device: { id: 'dev-stranger-0001', label: 'Chrome on Android' },
          sessionId: SID,
          method: 'attach',
        },
      },
    });
    expect([400, 403, 500]).toContain(res.status());
    expect(JSON.stringify(await res.json())).toContain(
      'not linked to your account',
    );

    // Registering the owner's computer id as their own is refused too.
    const reg = await page.request.post(
      `${baseURL ?? ''}/api/remoteRegisterComputer`,
      {
        data: { input: { computerId: COMPUTER.id, name: 'Mine now' } },
      },
    );
    expect([400, 403, 500]).toContain(reg.status());
    expect(JSON.stringify(await reg.json())).toContain(
      'belongs to another account',
    );

    // Their phone Home does not list it, and the session link says so.
    await page.goto('/remote');
    await expect(page.locator('[data-id="remote-home"]')).toBeVisible();
    await expect(
      page
        .locator('[data-id="remote-home-empty"], [data-id^="remote-computer-"]')
        .first(),
    ).toBeVisible();
    await expect(
      page.locator(`[data-id="remote-computer-${COMPUTER.id}"]`),
    ).toHaveCount(0);
    await page.goto(`/${COMPUTER.id}/${SID}`);
    await expect(page.locator('[data-id="remote-session-error"]')).toHaveText(
      'This computer is not linked to your account.',
    );
    // The owner's session is untouched by the attempts.
    expect(desktop.proxy.attach().items.some((i) => i.kind === 'user')).toBe(
      true,
    );
    await ctx.close();
  });
});
