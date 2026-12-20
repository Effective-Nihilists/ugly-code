# Harness UI, Unattended Desktop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** With Phone access on, a Mac running Ugly Studio keeps serving the phone after a Studio quit, Studio update, closed windows, logout, reboot, macOS update or power cut, with nobody at the desk; the phone can do all coding (new session, chat, changes and commit, read code, undo) and is told why when the Mac cannot answer.

**Architecture:** Four repos, fixed at the source in dependency order. ugly.bot gains `POST /oauth/app-refresh` (re-mints an app session keeping `sub`, `sid`, `appOrigin`). ugly-app gains `POST /auth/refresh` (Node and Workers) plus three native channels: `task.setBoot`, `task.updateBoot`, `background.status`, and the `hostGoingAway` task method name. Ugly Studio persists boot tasks in `~/.ugly-studio/boot-tasks.json`, caches each one's last bundle on disk, starts them at every launch (headless or not) with the stored cookie of the account that registered them, renews that cookie before it expires, relaunches headless after an update, and tells boot tasks why it is going away. ugly-code's `harness-index` task registers itself as a boot task when the user says yes, heartbeats its health to the server every minute, and moves itself to a newer bundle after a deploy; a cron job sends the 10-minute offline notice; the phone gains relayed calls for the folder picker, Changes, Code and undo that run the same handlers the desktop runs.

**Tech Stack:** TypeScript, React, zod 4, Hono (ugly.bot, Workers), Express (ugly-app Node), Electron 3x (`app.setLoginItemSettings`, `powerMonitor`, `session.cookies`), ugly-app native task facade, D1 collection + Cloudflare cron, `app.pushSend` + `sendEmailToUser`, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-19-harness-ui-unattended-desktop-design.md` (all of it, including "Calls made" 1 to 15 and "Left to the builder").

**Builds on:** `docs/superpowers/plans/2026-12-19-harness-ui-remote.md` (relay, computer link, phone pages; its "Blockers" item "Start the computer link with Studio" is what Parts B and C deliver).

## Global Constraints

- Fix ugly-bot, ugly-app and Ugly Studio at the source, publish or release, then bump the consumer. Never a pnpm patch, `patchedDependencies` or node_modules edit for ugly-app or ugly-game.
- Order: Part A (ugly-bot) deploys before Part B (ugly-app) publishes; Part B publishes before Part C (Studio) bumps and releases; Part D bumps ugly-app after Part B. Part E (phone parity) touches only ugly-code and may run any time.
- Each repo's work happens in a git worktree (`git worktree add --detach ../.worktrees/<repo>/unattended origin/main`), lands with `git push origin HEAD:main`, and deploys or releases only from the main checkout. Stage explicit paths; never `git stash`; never `git add -A`.
- pnpm everywhere; Ugly Studio runs its own `npm run` scripts (`npm run typecheck`, `npm test`, `npm run deploy:desktop`) per its `package.json`.
- No settings changes on the user's Mac: detection commands are read-only (`pmset -g`, `defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser`, `fdesetup status`, `claude auth status --json`) and need no admin rights. ugly-code only links to System Settings.
- Phone access protection stays as decided: the ugly.bot sign-in plus the desktop switch (no pairing).
- Session data is never stored server-side; heartbeats carry status only. The autoLogin check sends a boolean, never the user name; the Claude check sends `loggedIn` only, never the email or org.
- No `any`; zod `safeParse` for every relayed payload, every task reply and every external JSON (ugly.bot replies, `claude auth status`, boot-task file).
- No em dashes anywhere (code, copy, commits). Amber only for "needs you".
- Tokens never in URLs, task params, logs or relay frames. Studio logs task ids and origins only.
- macOS first; on Windows and Linux every checklist row says "Not checked on this system".
- Touch-first phone pages at 390 x 844, tap targets at least 44 px, safe-area padding.

## Calls made (planner's, beyond the spec)

1. **Two refresh endpoints.** ugly.bot owns the signing key, so the sliding session needs `POST /oauth/app-refresh` on ugly.bot (Task 1); ugly-app's `POST /auth/refresh` (Task 2) forwards to it. The existing `/cli-auth/refresh` refuses app sessions on purpose and stays as is.
2. **Boot is a channel on a running task, not a start option.** `native.task.ensure` reuses a running task without calling the host, so a start flag would never reach Studio. `task.setBoot({ id, boot })` snapshots the running task's record; a later `task.start` of the same id (a page on a newer build) refreshes the stored entry and params.
3. **Bundle freshness without a page.** The index task learns the server's `buildId` from `remoteWhoAmI` (every 5 minutes) and, when it is newer and no phone is watching, calls `task.updateBoot({ id, entry })`; Studio downloads that bundle into its cache, then restarts the task on it. Studio accepts only an entry on the same origin and the same `/tasks/<name>.js` file under a numeric build folder.
4. **Headless decision on macOS 13+.** Login-item `args` are Windows-only and `openAsHidden` is ignored on macOS 13+, so Studio starts headless when `--background` is in argv, OR the headless-relaunch flag (written before an update relaunch with no window open) is set, OR `app.getLoginItemSettings().wasOpenedAtLogin` is true. Boot tasks start at every launch either way, so a window opening at login never costs phone access.
5. **One sign-in per origin in Studio's jar.** A boot record stores the account (`sub`) that registered it and starts only when the jar's token for that origin is the same account. A different macOS user has their own Studio, home folder and boot file, which is how "a second account on the same Mac registers its own" (spec 13) is met; a second ugly.bot account signing in to the same origin in the same Studio replaces the record when it turns Phone access on.
6. **Heartbeat 60 s; Online means a heartbeat within 180 s; offline notice after 10 minutes, checked every 5 minutes.** So the notice lands 10 to 15 minutes after the last heartbeat.
7. **Going-away reasons:** `quit`, `update`, `shutdown`, `sleep`, `signed-out`. Phone copy: `sleep` "Asleep", `signed-out` "Signed out of ugly.bot", `update` and `shutdown` "Restarting", `quit` "Ugly Studio was quit"; online with Claude signed out "Claude needs sign-in"; no reason "Offline since 03:12" (phone local time).
8. **"Asks once" keeps phone access on either way.** "Not now" turns Phone access on without the login item and tray; the checklist then shows both rows off with a "Turn on" button. `askedAlwaysOn` in `~/.ugly-code/remote.json` stops the prompt from repeating.
9. **Phone caps:** diff text 60,000 characters (`capDiff`), file text 60,000 characters, both marked truncated, under the 90 KB relay frame.
10. **Commit and file scope from the phone are resolved on the desktop.** The phone names a repo root and paths; the host accepts a root only if it is the session's cwd repo or one `handleRepos` returns for the session, and reads a file only if `resolveInside(path, sessionCwd)` passes. A commit is refused while the session is running, exactly like the desktop `canCommit`.
11. **Expired cookie at launch:** Studio shows a desktop notification ("Sign in to code.ugly.bot in Ugly Studio to keep phone access on.") and starts nothing; the phone already got the offline notice when the Mac went quiet, and its card hints "Open Ugly Studio on your Mac and sign in."
12. **Latent bug fixed on the way (Task 14):** `openProxy` builds its entry with `taskEntryUrl('harness-proxy', buildId)` with no origin; inside the Node index task there is no `location`, so a phone `start` produces a relative entry Studio cannot load. `openProxy` gains the origin for the entry URL.
13. **Studio release state:** commits 89e4a5b4 and 40fe5f35 (task auth guard) shipped in 0.1.230 (c46779b2) and `studio.openPath` (333896fd, 59ef71a5) in 0.1.231 (55e00b0d). Nothing is pending from them; the Studio release in Task 8 is for this plan's work only.

## Review Focus

1. **A cookie that cannot be renewed** (Studio off for over 30 days, signed out, revoked session): nothing starts, the user is told, and no boot task runs with a stale account. Owner: Task 1 tests (revoked, expired), Task 5 test `skips a record whose account is signed out and notifies`, Task 6 test `an expired token is not renewed and returns null`.
2. **Studio quit or update while a phone is watching:** the phone sees "Restarting", not a hang, and the session can be resumed after the relaunch. Owner: Task 7 test `update handoff tells boot tasks before reaping`, Task 10 test `goingAway sends one away heartbeat and stops the heartbeat`.
3. **Self-update loops:** an equal or older server build, a failed download, or a phone watching must never restart the index task. Owner: Task 4 test `a failed download keeps the cached bundle`, Task 9 tests `maybeSelfUpdate`.
4. **Paths from the phone:** `..`, a symlink out of the project, or a repo root the session never touched is refused before any read or git command. Owner: Task 14 tests `readFile outside the session is blocked` and `commit refuses a foreign root`.
5. **Committing under a running turn from the phone:** refused with the desktop's rule. Owner: Task 14 test `commit is refused while the session is running`.

---

## Part A: ugly.bot

### Task 1: Re-mint an app session (`POST /oauth/app-refresh`)

**Files:**
- Modify: `/Users/admin/Documents/GitHub/ugly-bot/server/oauth.ts` (new `appRefreshHandler`, registered in `registerOAuthRoutes` next to `/cli-auth/refresh`)
- Test: `/Users/admin/Documents/GitHub/ugly-bot/tests/unit/oauth-app-refresh.test.ts` (build the Hono app and fake db exactly as `tests/unit/oauth-session-revocation.test.ts` does)

**Interfaces:**
- Produces: `POST /oauth/app-refresh`, header `Authorization: Bearer <app session JWT>`. 200 `{ token: string; expiresAt: number; userId: string }`; 401 `{ error: string }` otherwise. The new token is `mintSessionJwt(userId, env, sid, appOrigin)` (same `sub`, `sid`, `appOrigin`, fresh 30-day `exp`).

- [ ] **Step 1: Write the failing tests**

```ts
it('re-mints an app session keeping sub, sid and appOrigin', async () => {
  const old = await mintApp({ sub: 'u1', sid: 's1', appOrigin: 'https://code.ugly.bot', expInSec: 3600 });
  const res = await post(old);
  expect(res.status).toBe(200);
  const body = await res.json();
  const p = decodeJwt(body.token);
  expect([p.sub, p.sid, p.appOrigin]).toEqual(['u1', 's1', 'https://code.ugly.bot']);
  expect(p.exp! * 1000).toBeGreaterThan(Date.now() + 29 * 86_400_000);
  expect(body.expiresAt).toBe(p.exp! * 1000);
});
it('refuses a plain ugly.bot session (no appOrigin)', ...)        // 401
it('refuses a revoked session', ...)                                // Session doc with revokedAt -> 401
it('refuses a scoped or typed token (aud or type set)', ...)        // 401
it('refuses a token without sid', ...)                              // 401
it('refuses an expired token', ...)                                 // exp in the past -> 401
it('refuses a missing Authorization header', ...)                   // 401
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd /Users/admin/Documents/GitHub/.worktrees/ugly-bot/unattended && pnpm vitest run tests/unit/oauth-app-refresh.test.ts`
Expected: FAIL (404 from the unregistered route).

- [ ] **Step 3: Implement `appRefreshHandler(c: ProxyContext): Promise<Response>`**

Verify with `jwtVerify(token, sessionSecret(c.env))`; require string `sub`, string `sid`, `isAppSessionPayload(payload)`, `aud` and `type` undefined, and `!(await isSessionRevoked(sid))`. Every response is JSON with `Cache-Control: no-store`.

- [ ] **Step 4: Run the tests and the unit suite**

Run: `pnpm vitest run tests/unit/oauth-app-refresh.test.ts && pnpm run test`
Expected: PASS.

- [ ] **Step 5: Commit, ship, deploy**

```bash
git add server/oauth.ts tests/unit/oauth-app-refresh.test.ts
git commit -m "Re-mint an app session so a headless desktop keeps its sign-in"   # body: why (ugly-code phone access, spec call 7), Co-Authored-By line
git fetch origin && git rebase origin/main && git push origin HEAD:main
```
Deploy from the main checkout (`cd /Users/admin/Documents/GitHub/ugly-bot && git pull --ff-only && pnpm run deploy`, never piped to `tail`); revert pure-prettier paths only; commit `shared/Build.ts`. Verify: `curl -4 -s -X POST https://ugly.bot/oauth/app-refresh` answers 401 JSON `{"error":...}`, not HTML.

---

## Part B: ugly-app

### Task 2: `POST /auth/refresh` on Node and Workers

**Files:**
- Create: `/Users/admin/Documents/GitHub/ugly-app/src/server/auth/appRefresh.ts`
- Modify: `src/server/Auth.ts` (route in the `createAuth` router), `src/server/adapter/workers/createWorkersApp.ts` (route next to `/auth/token`)
- Test: `src/server/auth/appRefresh.test.ts`; extend `tests/server/Auth.test.ts` and `tests/adapter-parity/e2e.test.ts`

**Interfaces:**
- Consumes: Task 1's `POST {uglyBotUrl}/oauth/app-refresh`.
- Produces:
```ts
export type AppRefreshResult =
  | { ok: true; token: string; expiresAt: number }
  | { ok: false; status: 401 | 502; error: string };
export function refreshAppSession(token: string, o: { uglyBotUrl: string; fetch: typeof fetch }): Promise<AppRefreshResult>;
```
`POST /auth/refresh`: token from the `auth_token` cookie or `Authorization: Bearer`; 200 `{ token, expiresAt }` with a fresh `auth_token` cookie (same attributes as `/auth/token`); 401 `{ error }` when there is no token or ugly.bot refuses; 502 when ugly.bot is unreachable or malformed; `Cache-Control: no-store` on every answer. On Node, only for the default ugly.bot provider; a custom provider gets 404 `{ error: 'Refresh is not available for this sign-in provider' }`.

- [ ] **Step 1: Failing tests.** `appRefresh.test.ts`: sends `Authorization: Bearer <token>` to `${uglyBotUrl}/oauth/app-refresh`; maps a 401 to `{ ok: false, status: 401 }`; a reply missing `token` gives `{ ok: false, status: 502 }`; a fetch rejection gives 502. `Auth.test.ts` and parity: `POST /auth/refresh` without a cookie is 401 JSON; with a cookie and a stubbed ugly.bot it sets `auth_token` to the new token and returns it.
- [ ] **Step 2: Run** `pnpm vitest run src/server/auth/appRefresh.test.ts tests/server/Auth.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `refreshAppSession` (zod `{ token: z.string().min(1), expiresAt: z.number() }`) and both routes over it.
- [ ] **Step 4: Run** the two files, then `pnpm run test:parity`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(auth): POST /auth/refresh renews an app session through ugly.bot` (explicit paths).

### Task 3: Native boot-task channels and release

**Files:**
- Modify: `src/native/contract.ts` (channels, `TaskInfo.boot`), `src/native/facades/task.ts` (facade methods), `src/native/wrapper.ts` (`background` namespace), `src/native/defineTask.ts` (method name constant), `src/native/index.ts` (exports)
- Test: `src/native/facades/task.test.ts`, `src/native/wrapper.test.ts`

**Interfaces (produces):**
```ts
// contract.ts
'task.setBoot':      { payload: { id: string; boot: boolean }; result: { boot: boolean } };
'task.updateBoot':   { payload: { id: string; entry: string }; result: { ok: boolean } };
'background.status': { payload: void; result: { openAtLogin: boolean; backgroundMode: boolean; version: string } };
interface TaskInfo { /* existing */ boot?: boolean }
// facades/task.ts (TaskFacade)
setBoot(id: string, boot: boolean): Promise<{ boot: boolean }>;
updateBoot(id: string, entry: string): Promise<{ ok: boolean }>;
// wrapper.ts
background: { status(): Promise<PayloadResult<'background.status'>> };
// defineTask.ts
export const HOST_GOING_AWAY_METHOD = 'hostGoingAway';
export type HostGoingAwayReason = 'quit' | 'update' | 'shutdown' | 'sleep' | 'signed-out';
```
Doc comments: setBoot registers the RUNNING task (entry, kind, label, params) to start at every host launch with the registering account's sign-in, and turns on launch at login and background mode; setBoot false only forgets it. updateBoot moves a boot task to a newer bundle of the same origin and file, then restarts it. A boot task may define `onCall[HOST_GOING_AWAY_METHOD]({ reason })`; the host calls it with a 1.5 s budget.

- [ ] **Step 1: Failing tests:** `setBoot` invokes `task.setBoot` with `{ id, boot }`; `updateBoot` invokes `task.updateBoot`; `native.background.status()` invokes `background.status`; the node wrapper forwards both channels to the host like other `task.*` calls.
- [ ] **Step 2: Run** `pnpm vitest run src/native/facades/task.test.ts src/native/wrapper.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `pnpm run lint && pnpm test` (known timeout flakes: rerun the failing file alone before believing it). Expected: PASS.
- [ ] **Step 5: Commit** `feat(native): boot tasks, host going-away and background status`.
- [ ] **Step 6: Release** from the worktree (copy the ignored `pnpm-lock.yaml` in first): `pnpm run release` (its `preversion` runs an LLM; read the version diff before it publishes). Poll the tarball, not `npm view`, until `curl -4 -sI https://registry.npmjs.org/ugly-app/-/ugly-app-<X>.tgz` is 200. Record `<X>`; Parts C and D pin it.

---

## Part C: Ugly Studio

### Task 4: Boot-task store, bundle cache and the three channels

**Files:**
- Create: `/Users/admin/Documents/GitHub/ugly-studio/electron/hostHub/bootTasks.ts`, `electron/hostHub/taskBundleCache.ts`
- Modify: `electron/hostHub/taskManager.ts` (`start(payload, opts?)`, `bundlePath`, `boot` in `enum`, `onStarted` hook), `electron/hostHub/taskChild.ts` (`UGLY_TASK_ENTRY: rec.bundlePath ?? rec.entry`), `electron/hostHub/integration.ts` (`getBootTasks()`, wiring), `electron/uglyNative/router.ts` (`task.setBoot`, `task.updateBoot`, `background.status`), `electron/hostHub/dispatch.ts` (refuse both boot channels over the proxy), `package.json` (`ugly-app` to `<X>` via `pnpm update ugly-app@<X>`, never `ugly-app upgrade`)
- Test: `electron/hostHub/bootTasks.test.ts`, `electron/hostHub/taskBundleCache.test.ts`, extend `electron/hostHub/taskManager.test.ts`

**Interfaces:**
- Consumes: Task 3 contract types.
- Produces:
```ts
// bootTasks.ts (file ~/.ugly-studio/boot-tasks.json, zod-parsed, invalid entries dropped)
export interface BootTaskRecord { id: string; kind: string; label: string; entry: string; params?: unknown; origin: string; sub: string; registeredAt: number }
export interface BootTaskStore { list(): BootTaskRecord[]; get(id: string): BootTaskRecord | undefined; upsert(r: BootTaskRecord): void; remove(id: string): boolean }
export function createBootTaskStore(d: TaskStoreDeps): BootTaskStore;
export function bootTasksFile(home?: string): string;
export function isSiblingEntry(current: string, next: string): boolean; // same origin, same /tasks/<name>.js, /^\/\d{10,}\/tasks\/[\w-]+\.js$/
// taskBundleCache.ts (~/.ugly-studio/task-bundles/<sha256(origin|id) 16 hex>/bundle.js + meta.json { entry })
export interface BundleCacheDeps { fetch: typeof fetch; readFile(p: string): string | null; writeFileAtomic(p: string, data: string): void; root: string }
export function cachedBundle(d: BundleCacheDeps, rec: Pick<BootTaskRecord, 'origin' | 'id' | 'entry'>): string | undefined; // path only when meta.entry === rec.entry
export function cacheBundle(d: BundleCacheDeps, rec: Pick<BootTaskRecord, 'origin' | 'id'>, entry: string): Promise<string>; // throws on non-200 or empty body; old cache untouched on failure
// taskManager.ts
start(payload: unknown, opts?: { bundlePath?: string }): Promise<{ id: string }>; // bundlePath only from host code, never from a payload
// TaskManagerOpts.onStarted?: (rec: TaskRecord) => void; enum() adds boot: true for ids in the store and never exposes bundlePath
```
Router behaviour: `task.setBoot { id, boot: true }` needs a running task with `params.origin` and a signed-in token for it (else throws "Sign in to <host> first."); upserts `{ ..., sub: accountFromToken(token).sub }`, caches the bundle (best effort), calls `setBackgroundEnabled(true)`. `boot: false` removes the record only. `task.updateBoot` requires a record and `isSiblingEntry`, caches the new bundle first (failure returns `{ ok: false }` and changes nothing), updates the record, replies, then stops and restarts the task on the cached file after 500 ms. `onStarted` of an id with a record whose entry differs (a page on a newer build) updates `entry`/`params` and re-caches. `background.status` returns `{ openAtLogin, backgroundMode: isBackgroundActive(), version: app.getVersion() }` (`openAtLogin` from `app.getLoginItemSettings()`, Linux: the autostart file exists; unpackaged: false).

- [ ] **Step 1: Failing tests:** store round-trips and drops malformed entries; `isSiblingEntry` accepts `https://code.ugly.bot/1797746418264/tasks/harness-index.js` to `.../1797799999999/tasks/harness-index.js` and refuses another host, another file name, a non-numeric folder and `..`; `a failed download keeps the cached bundle`; `cachedBundle` returns undefined when meta's entry differs; `start` with `opts.bundlePath` sets `UGLY_TASK_ENTRY` to it while `enum()` still reports the URL entry and no `bundlePath`; a payload `bundlePath` is ignored.
- [ ] **Step 2: Run** `npx vitest run electron/hostHub/bootTasks.test.ts electron/hostHub/taskBundleCache.test.ts electron/hostHub/taskManager.test.ts --config vitest.config.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** (store and cache with injected I/O; router and dispatch wiring).
- [ ] **Step 4: Run** the three files and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `Boot tasks: persist, cache their bundle, move to a newer build` (explicit paths, including `pnpm-lock.yaml`).

### Task 5: Start boot tasks at launch, headless after an update

**Files:**
- Create: `electron/hostHub/bootTaskStartup.ts`, `electron/background/headlessRelaunch.ts`
- Modify: `electron/main.ts` (headless decision at cold start; `markHeadlessRelaunch` in `installUpdateNow` and `maybeAutoInstall` next to `writeUpdateSentinel`; `startBootTasks` after `registerUglyDaemon()`), `electron/background/runtime.ts` (`startedInBackground()` takes the flag and login-item state)
- Test: `electron/hostHub/bootTaskStartup.test.ts`, `electron/background/headlessRelaunch.test.ts`

**Interfaces:**
- Consumes: Task 4 store and cache; Task 6 `renewIfDue` (inject; Task 5 tests use a fake).
- Produces:
```ts
export interface BootStartDeps {
  store: BootTaskStore;
  renew(origin: string, force: boolean): Promise<{ token: string | null }>;
  subOf(token: string): string;
  start(rec: BootTaskRecord, bundlePath: string | undefined): Promise<void>;
  cachedBundle(rec: BootTaskRecord): string | undefined;
  notify(title: string, body: string): void;
  enableBackground(): void;
  log(m: string): void;
}
export function startBootTasks(d: BootStartDeps, o: { headless: boolean }): Promise<{ started: string[]; skipped: { id: string; reason: 'signed-out' | 'other-account' | 'failed' }[] }>;
// headlessRelaunch.ts (file: userData/relaunch-headless)
export function markHeadlessRelaunch(d: { write(p: string, s: string): void; path: string }, noWindows: boolean): void;
export function takeHeadlessRelaunch(d: { read(p: string): string | null; remove(p: string): void; path: string }): boolean;
export function shouldStartHeadless(o: { argv: string[]; relaunchFlag: boolean; openedAtLogin: boolean }): boolean;
```
Notification copy: signed out "Sign in to <host> in Ugly Studio to keep phone access on."; other account "<host> is signed in to a different account. Sign in again to keep phone access on." (`<host>` is the origin's hostname; the notification never names an account).

- [ ] **Step 1: Failing tests:** starts every record whose renewed token's `sub` matches, with the cached bundle path; `skips a record whose account is signed out and notifies`; skips another account and notifies; a `start` failure is reported as `failed` and the others still start; `enableBackground` is called when the store is non-empty and not when empty; `renew` is called with `force: o.headless`. `shouldStartHeadless` is true for argv `--background`, for the flag, for `openedAtLogin`, false otherwise; `takeHeadlessRelaunch` returns true once, then false (file removed); `markHeadlessRelaunch(_, false)` writes nothing.
- [ ] **Step 2: Run** `npx vitest run electron/hostHub/bootTaskStartup.test.ts electron/background/headlessRelaunch.test.ts --config vitest.config.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** and wire into `main.ts` (`openedAtLogin` from `app.getLoginItemSettings().wasOpenedAtLogin === true`, darwin only).
- [ ] **Step 4: Run** the files and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `Start boot tasks at every launch and stay headless across an update`.

### Task 6: Renew the sign-in before it runs out

**Files:**
- Create: `electron/hostHub/tokenRenewal.ts`
- Modify: `electron/hostHub/integration.ts` (real deps: `tokenFor`, `session.defaultSession.cookies.set`, `fetch`; a 6-hour interval over boot-task origins; restart that origin's boot tasks after a renewal)
- Test: `electron/hostHub/tokenRenewal.test.ts`

**Interfaces:**
- Consumes: Task 2's `POST <origin>/auth/refresh`.
- Produces:
```ts
export const RENEW_WHEN_LEFT_MS = 7 * 24 * 3600_000;
export const RENEW_EVERY_MS = 6 * 3600_000;
export function jwtExpiryMs(token: string): number | null;
export interface RenewDeps {
  tokenFor(origin: string): Promise<string | null>;
  post(url: string, token: string): Promise<{ status: number; body: unknown }>; // Cookie: auth_token=<token>
  setCookie(origin: string, token: string, expiresAt: number): Promise<void>;   // httpOnly, secure on https, sameSite lax, path /
  now(): number;
  log(m: string): void;
}
export function renewIfDue(origin: string, d: RenewDeps, force?: boolean): Promise<{ token: string | null; renewed: boolean }>;
```
Rules: no token gives `{ token: null }`; an expired token is never sent and gives null; renew when `force` or under 7 days left; a 200 with `{ token, expiresAt }` (zod) sets the cookie and returns the new token; a 401 returns the old token if it has not expired; a network error returns the old token.

- [ ] **Step 1: Failing tests:** `renews under 7 days left and sets the cookie`; does nothing at 20 days left unless forced; `an expired token is not renewed and returns null`; a 401 keeps the unexpired token; a malformed 200 keeps the old token and logs; the log line never contains the token.
- [ ] **Step 2: Run** `npx vitest run electron/hostHub/tokenRenewal.test.ts --config vitest.config.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** and wire (the auth guard sees the same `sub` on the new cookie and stops nothing; the restart is what hands tasks the new token).
- [ ] **Step 4: Run** the file, `electron/hostHub/taskAuthGuard.test.ts` and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `Renew a boot task's sign-in a week before it expires`.

### Task 7: Tell boot tasks why Studio is going away

**Files:**
- Create: `electron/hostHub/goingAway.ts`
- Modify: `electron/main.ts` (`before-quit`: await `quit` before `reaper.killAll`; both update handoffs: await `update` (capped) before `reapChildrenForUpdateHandoff`; `powerMonitor` `suspend` gives `sleep`, `shutdown` gives `shutdown`), `electron/hostHub/integration.ts` (the auth guard's `stop` says `signed-out` first)
- Test: `electron/hostHub/goingAway.test.ts`

**Interfaces:**
- Consumes: Task 3 `HOST_GOING_AWAY_METHOD`, `HostGoingAwayReason`.
- Produces:
```ts
export function createGoingAway(d: { bootIds(): string[]; call(id: string, method: string, payload: unknown): Promise<unknown>; timeoutMs?: number }): {
  tell(reason: HostGoingAwayReason, ids?: string[]): Promise<void>; // resolves within timeoutMs (default 1500) even if a task hangs
};
```
The first of `update`, `shutdown`, `quit` in a process wins (later ones are dropped); `sleep` and `signed-out` are always sent.

- [ ] **Step 1: Failing tests:** calls `hostGoingAway` with `{ reason }` on every boot id; resolves after 1500 ms when a task never answers; `quit` after `update` is not sent; `sleep` twice is sent twice; `update handoff tells boot tasks before reaping` (inject an ordered recorder for `tell` and `reap`).
- [ ] **Step 2: Run** `npx vitest run electron/hostHub/goingAway.test.ts --config vitest.config.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** and wire; extract the handoff order into a small testable function in `goingAway.ts` (`handoff(tell, reap, install)`).
- [ ] **Step 4: Run** the file and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `Tell boot tasks on quit, update, sleep, shutdown and sign-out`.

### Task 8: Studio release

- [ ] **Step 1:** In the worktree: `npm test` and `npm run typecheck` pass (record any pre-existing failures with their names; none may be new). Ship to main.
- [ ] **Step 2: Manual smoke on this Mac with a packaged build** (`npm run build:electron` then the packaged app): register a throwaway boot task from a test page, quit Studio, relaunch with `--background`: no window, the task is in Background tasks (tray). Uninstall the test record after.
- [ ] **Step 3: Release** from the main checkout: `npm run deploy:desktop` (prereqs: EVS venv for mac signing; detach the deploy so it survives the session). Verify by the served artifact (the update feed's version is the new one), not the "deployed" line.
- [ ] **Step 4:** Note the released version `<S>` (expected 0.1.232) for Task 9's `MIN_STUDIO_FOR_ALWAYS_ON`.

---

## Part D: ugly-code, the always-on desktop

### Task 9: Register the index task as a boot task, ask once, self-update

**Files:**
- Create: `client/harness/remote/bootRegistration.ts`
- Modify: `package.json` + `pnpm-lock.yaml` (`pnpm add -E ugly-app@<X>`), `client/harness/remote/remoteSettings.ts` (`alwaysOn?: boolean`, `askedAlwaysOn?: boolean`), `client/harness/remote/computerLink.ts` (`setEnabled(on, alwaysOn?)`, heal at start, self-update on verify; `WhoAmISchema` gains `buildId`), `client/harness/index/harness-index-task.ts` (`setPhoneAccess` payload `{ enabled, alwaysOn? }`), `client/harness/index/indexClient.ts` (`setPhoneAccess(enabled, alwaysOn?)`), `server/remoteRelay.ts` (`remoteWhoAmI` returns `{ userId, buildId }`), `shared/api.ts` (output schema)
- Test: `tests/unit/harness/bootRegistration.test.ts`; extend `remoteSettings.test.ts`, `tests/unit/remoteRelay.test.ts`

**Interfaces:**
- Consumes: Task 3 `native.task.setBoot`, `native.task.updateBoot`, `native.task.enum` (`boot`).
- Produces:
```ts
export const MIN_STUDIO_FOR_ALWAYS_ON = '<S>';
export const OLD_STUDIO = `Needs Ugly Studio ${MIN_STUDIO_FOR_ALWAYS_ON} or later.`;
export interface BootNative { setBoot(id: string, boot: boolean): Promise<{ boot: boolean }>; isBoot(id: string): Promise<boolean>; updateBoot(id: string, entry: string): Promise<{ ok: boolean }> }
export function syncBoot(n: BootNative, want: boolean): Promise<{ boot: boolean; error?: string }>; // unknown channel -> { boot: false, error: OLD_STUDIO }
export function newerBuild(current: string, server: string): boolean; // both /^\d{10,}$/ and server > current
export function maybeSelfUpdate(o: { n: BootNative; origin: string; current: string; server: string | undefined; watching: number }): Promise<'updated' | 'skipped'>;
```
`LinkStatus` gains `alwaysOn: boolean` and `alwaysOnError?: string`. Turning on with `alwaysOn: true` calls `syncBoot(true)`; turning off calls `syncBoot(false)` (Studio's login item and tray stay on). At index task start: enabled and `alwaysOn` and not boot gives `syncBoot(true)` (after a Studio upgrade from an older version).

- [ ] **Step 1: Failing tests:** `syncBoot` passes through; an "unknown channel" or NativeUnavailable error gives `OLD_STUDIO`; `newerBuild('1797746418264', '1797746418265')` true, equal false, older false, garbage false; `maybeSelfUpdate` skips while `watching > 0`, skips when `server` is undefined or not newer, calls `updateBoot('harness-index', taskEntryUrl('harness-index', server, origin))` otherwise; settings parse old files without the new keys; `remoteWhoAmI` returns the caller's id and the server `buildId`.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/bootRegistration.test.ts tests/unit/harness/remoteSettings.test.ts tests/unit/remoteRelay.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the files, `pnpm run typecheck`, `pnpm run lint`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(remote): keep the computer link running at login when the user says yes`.

### Task 10: Health checks, heartbeat and going-away

**Files:**
- Create: `client/harness/remote/machineChecks.ts`
- Modify: `shared/harness/remote.ts` (schemas), `shared/collections.ts` (`HarnessComputerSchema` fields, index `{ lastSeen: 1 }`), migration via `npx ugly-app db:schema-gen` (fix every `REPLACE_ME`), `shared/api.ts` (`remoteHeartbeat`, `rateLimit: { max: 6, window: 60 }`), `server/remoteRelay.ts` (`ComputerRow` fields, `remoteHeartbeat`, `notify` dep), `server/remoteRelayDb.ts` (map fields), `server/index.ts` + `server/workers.ts` (wire `notify`), `client/harness/remote/remoteHost.ts` (`heartbeat`, `goingAway`), `client/harness/remote/computerLink.ts` (health cache, `machineChecks()`, `goingAway(reason)`), `client/harness/index/harness-index-task.ts` (`onCall.machineChecks`, `onCall[HOST_GOING_AWAY_METHOD]`), `client/harness/index/indexClient.ts` (`machineChecks()`)
- Test: `tests/unit/harness/machineChecks.test.ts` (pmset fixtures under `tests/unit/harness/fixtures/`), extend `remoteHost.test.ts`, `tests/unit/remoteRelay.test.ts`

**Interfaces:**
- Produces:
```ts
// shared/harness/remote.ts
export const CheckStateSchema = z.enum(['ok', 'off', 'unknown', 'unsupported']);
export const MachineChecksSchema = z.object({ loginItem: CheckStateSchema, background: CheckStateSchema, noSleep: CheckStateSchema, autoRestart: CheckStateSchema, wakeOnNetwork: CheckStateSchema, autoLogin: CheckStateSchema, fileVault: z.enum(['on', 'off', 'unknown', 'unsupported']) });
export const ClaudeSignInSchema = z.enum(['signed_in', 'signed_out', 'missing', 'unknown']);
export const ComputerHealthSchema = z.object({ checks: MachineChecksSchema, claude: ClaudeSignInSchema, tz: z.string().max(64), studio: z.string().max(40).optional() });
export const AwayReasonSchema = z.enum(['quit', 'update', 'shutdown', 'sleep', 'signed-out']);
export const RemoteHeartbeatInputSchema = z.object({ computerId: ComputerIdSchema, health: ComputerHealthSchema, away: AwayReasonSchema.optional() });
export type MachineChecks = z.infer<typeof MachineChecksSchema>;
export type ComputerHealth = z.infer<typeof ComputerHealthSchema>;
export type AwayReason = z.infer<typeof AwayReasonSchema>;
// harnessComputer gains: health?: ComputerHealth; away?: { reason: AwayReason; at: number }; offlineNotifiedAt?: number
// machineChecks.ts
export function parsePmset(out: string): { sleep?: number; autorestart?: number; womp?: number };
export function parseFileVault(out: string): 'on' | 'off' | 'unknown';
export function parseClaudeAuth(out: string): 'signed_in' | 'signed_out' | 'unknown'; // zod { loggedIn: boolean }, nothing else read
export function runMachineChecks(d: { platform: string; run(cmd: string, args: string[]): Promise<{ code: number | null; out: string }>; background(): Promise<{ openAtLogin: boolean; backgroundMode: boolean } | null> }): Promise<MachineChecks>;
// remoteHost.ts
export const HEARTBEAT_MS = 60_000;
// createRemoteHost option: health(): Promise<ComputerHealth>; RemoteHost gains goingAway(reason: AwayReason): Promise<void>
```
Rules: `noSleep` ok when `sleep === 0`; `autoRestart` ok when `autorestart === 1`; `wakeOnNetwork` ok when `womp === 1`; a missing key is `unknown`; `autoLogin` ok when `defaults read` exits 0 with non-empty output; any platform but `darwin` gives `unsupported` for the six macOS rows; `background()` null (old Studio) gives `unknown` for loginItem/background. Health refreshes every 10 minutes and on `machineChecks()`; `run` goes through `native.process.spawn`; the Claude check uses `detectClaudeCli(home)` then `claude auth status --json` (`missing` when no CLI). Server: heartbeat checks ownership, writes `lastSeen`, `health`, `away` (`{ reason, at: now }` or cleared); a heartbeat with no `away` while `offlineNotifiedAt` is set sends "Phone access is back" / "<name> is back online." and clears it.

- [ ] **Step 1: Failing tests:** pmset fixture with ` sleep                 0 (sleep prevented by powerd)` gives `{ sleep: 0 }`; ` autorestart          1` and ` womp                 1` parse; FileVault "FileVault is On." and "FileVault is Off." parse; `parseClaudeAuth` ignores email/org fields; linux gives `unsupported`; `remoteHost` sends a heartbeat on open and every 60 s, `goingAway sends one away heartbeat and stops the heartbeat`; the relay refuses another user's heartbeat; stores and clears `away`; sends the back-online notice once.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/machineChecks.test.ts tests/unit/harness/remoteHost.test.ts tests/unit/remoteRelay.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement;** `npx ugly-app db:schema-gen`, fix placeholders, local migrate only if dev needs it (never prod).
- [ ] **Step 4: Run** the files, `pnpm run typecheck`, `pnpm run lint`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(remote): computer heartbeat with health and going-away reasons` (include the migration file and `shared/schema-snapshot.json`).

### Task 11: Offline notices and the computer status the phone reads

**Files:**
- Create: `server/remoteOffline.ts`
- Modify: `shared/cron.ts` (`remoteOfflineSweep`, `schedule: '*/5 * * * *'`), `server/index.ts` + `server/workers.ts` (cron handler, `notify` = `app.pushSend({ page: 'remote', query: {}, requireAuth: true })` then `sendEmailToUser` when `sent` is false), `server/remoteRelay.ts` (`remoteComputers` adds status), `shared/harness/remote.ts` (`RemoteComputerSchema` gains `status`, `reason?`, `tz?`)
- Test: `tests/unit/remoteOffline.test.ts`

**Interfaces:**
```ts
export const ONLINE_WITHIN_MS = 180_000;
export const OFFLINE_NOTICE_AFTER_MS = 600_000;
export type ComputerReason = 'asleep' | 'signed_out' | 'claude_signin' | 'restarting' | 'quit';
export function computerStatus(row: ComputerRow, now: number): { status: 'online' | 'offline'; reason?: ComputerReason };
export function offlineText(name: string, lastSeen: number, tz: string | undefined): { title: string; body: string };
export interface SweepDeps { listSilentSince(cutoff: number): Promise<ComputerRow[]>; putComputer(row: ComputerRow): Promise<void>; notify(userId: string, t: { title: string; body: string }): Promise<'push' | 'email' | 'none'> }
export function sweepOffline(d: SweepDeps, now: number): Promise<number>;
```
Copy: title "Phone access is down", body "<name> has been unreachable since 03:12." (24-hour `HH:MM` in the heartbeat's `tz`; an invalid or missing tz falls back to UTC and says "03:12 UTC"). Email: subject = title, text = body, one link "Open phone access" to `https://code.ugly.bot/remote`, `category: 'code-offline'`, `transactional: true`.

- [ ] **Step 1: Failing tests:** online within 180 s; offline after; `away.sleep` gives offline `asleep` even within 180 s; `update` and `shutdown` give `restarting`; online with `claude: 'signed_out'` gives `claude_signin`; sweep notifies a computer silent 11 minutes once and sets `offlineNotifiedAt`; a second sweep sends nothing; push `sent: false` falls back to email; an invalid tz formats in UTC.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/remoteOffline.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** (on Workers, `cronDb.getDocs(collections.harnessComputer, { lastSeen: { $lt: cutoff } })`, rows with `offlineNotifiedAt` skipped in code).
- [ ] **Step 4: Run** the file, `pnpm run typecheck`, `pnpm run lint`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(remote): tell the phone when the Mac has been unreachable for 10 minutes`.

### Task 12: Desktop "Always available" checklist

**Files:**
- Create: `client/harness/remote/alwaysAvailableModel.ts`, `client/harness/remote/AlwaysAvailablePopup.tsx`
- Modify: `client/harness/remote/PhoneAccessRow.tsx` (ask once on turn-on, an "Always available" button that opens the popup)
- Test: `tests/unit/harness/alwaysAvailableModel.test.ts`

**Interfaces:**
- Consumes: Task 10 `machineChecks()`; Task 9 `setPhoneAccess(enabled, alwaysOn)`, `LinkStatus.alwaysOn/alwaysOnError`.
- Produces:
```ts
export interface ChecklistRow { id: keyof MachineChecks; label: string; why: string; state: string; tone: 'ok' | 'needs' | 'info'; settingsUrl?: string; action?: 'turn-on' }
export function checklistRows(c: MachineChecks, o: { alwaysOn: boolean; alwaysOnError?: string }): ChecklistRow[];
export const ASK_ALWAYS_ON = 'Phone access needs Studio to open at login and keep running without a window. Turn these on?';
export const FILEVAULT_COPY = 'FileVault is on. After a power cut or a crash, your Mac waits for its password before anything starts, so the phone cannot reach it until someone types it. Turning FileVault off removes that wait but leaves the disk readable if the Mac is lost or stolen. Planned macOS updates usually unlock themselves.';
export const AUTOLOGIN_WITH_FILEVAULT = 'Automatic login is unavailable while FileVault is on (a macOS rule).';
export const LEFT_ON_NOTE = 'Studio still opens at login and keeps running in the tray. Turn that off in System Settings, General, Login Items.';
```
Rows in spec order with the spec's "Check" and "Why" text. Settings links (planner's call, checked by hand in Task 17): login items `x-apple.systempreferences:com.apple.LoginItems-Settings.extension`; sleep, power-failure restart and wake `x-apple.systempreferences:com.apple.Energy-Settings.extension`; auto login `x-apple.systempreferences:com.apple.Users-Groups-Settings.extension`; FileVault `x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension`, opened with `native.system.openExternal({ url })`. The two Studio rows use `action: 'turn-on'` (the Yes path) instead of a link. FileVault on is `info`, never amber; `unsupported` rows read "Not checked on this system". Popup: `openPopup(..., { mode: 'transient' })`, a Refresh button, `data-id`s `always-row-<id>`, `always-open-<id>`, `always-refresh`.

- [ ] **Step 1: Failing tests:** all-ok gives seven `ok` rows; `noSleep: 'off'` is `needs` with the Energy link; FileVault on gives `info` with `FILEVAULT_COPY` and the autoLogin row says `AUTOLOGIN_WITH_FILEVAULT`; `alwaysOn: false` gives `turn-on` on the two Studio rows; `alwaysOnError` is shown on them; linux rows read "Not checked on this system"; no string contains an em dash.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/alwaysAvailableModel.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the model, popup (opened right after Phone access turns on, and from the button on Home) and the ask-once `ConfirmPopup` ("Turn on" / "Not now"; both turn Phone access on, only "Turn on" passes `alwaysOn: true`; `askedAlwaysOn` stops the repeat; turning off shows `LEFT_ON_NOTE` in the popup).
- [ ] **Step 4: Run** the file, `pnpm run typecheck`, `pnpm run lint`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(remote): Always available checklist on the desktop`.

### Task 13: Phone computer status with reasons

**Files:**
- Create: `client/harness/remote/computerStatusText.ts`
- Modify: `client/harness/remote/RemoteHomePage.tsx` (`ComputerCard` uses it; stops calling `list` on a computer the server says is offline), `tests/e2e/remote-phone.spec.ts`
- Test: `tests/unit/harness/computerStatusText.test.ts`

**Interfaces:**
```ts
export function computerStatusText(c: RemoteComputer, formatTime: (ms: number) => string): { pill: string; tone: 'ok' | 'needs' | 'muted'; hint?: string };
```
Copy per call 7; hints: `signed_out` "Open Ugly Studio on your Mac and sign in to code.ugly.bot."; `claude_signin` "On your Mac, run claude and sign in."; `asleep` "Wake the Mac, or turn off sleep in the Always available checklist."; no reason "If your Mac is on, open Ugly Studio there." Tone `needs` (amber) only for `signed_out` and `claude_signin`.

- [ ] **Step 1: Failing tests:** each reason's pill and hint; no reason gives "Offline since 03:12" from `formatTime`; online without reason gives "Online". e2e: a heartbeat with `away: 'sleep'` makes the phone card read "Asleep".
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/computerStatusText.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the unit file and `pnpm exec playwright test tests/e2e/remote-phone.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(remote): say why a computer is offline on the phone`.

---

## Part E: ugly-code, full coding from the phone

### Task 14: Relay methods for new session, Changes, Code and undo (desktop host)

**Files:**
- Create: `client/harness/native/readCodeFile.ts` (moved `loadCodeFile` from `CodeView.tsx`, fs injected), `client/harness/native/listTree.ts` (moved `list` from `CodeTree.tsx`, fs injected)
- Modify: `shared/harness/remote.ts` (methods and payloads), `client/harness/remote/remoteHost.ts` (`HostWorkspace`), `client/harness/remote/computerLink.ts` (real `HostWorkspace` over `createFolderService`, `handleTurns/handleDiff/handleCommits/handleRepos`, `commitFiles`, `readCodeFile`, `listTree`, `openProxy`), `client/harness/proxy/proxyClient.ts` (`openProxy` entry uses `o.origin` when there is no `location`), `client/harness/ui/CodeView.tsx` + `CodeTree.tsx` (import the moved functions)
- Test: extend `tests/unit/harness/remoteHost.test.ts`, `remoteProtocol.test.ts`, `proxyClient.test.ts`, `codeViewFiles.test.ts`

**Interfaces:**
```ts
export const COMPUTER_METHODS = ['list', 'start', 'pickerStart', 'listDir', 'findRepos', 'newSession'] as const;
export const SESSION_METHODS = ['attach', 'send', 'answer', 'interrupt', 'ping',
  'turns', 'diff', 'commits', 'repos', 'commit', 'tree', 'readFile',
  'undoTurn', 'undoPreview', 'recoveries', 'restoreRecovery'] as const;
export const PHONE_TEXT_MAX = 60_000;
// payloads (zod): newSession { cwd }; diff { root, scope: DiffScopeSchema }; commits { root }; repos { paths: string[] (max 5000) };
// commit { root, paths: string[] (1..2000), message: string (1..5000) }; tree { dir }; readFile { path }; undoTurn/undoPreview { turn }; restoreRecovery { ref }
export interface HostWorkspace {
  sessionCwd(sessionId: string): Promise<string | null>;
  sessionRunning(sessionId: string): Promise<boolean>;
  folders: { pickerStart(): Promise<PickerStartReply>; listDir(path: string): Promise<FolderListing>; findRepos(refresh?: boolean): Promise<FindReposReply> };
  newSession(cwd: string): Promise<{ sessionId: string }>;
  turns(cwd: string, sessionId: string): Promise<number[]>;
  diff(root: string, sessionId: string, scope: DiffScope): Promise<{ diff: string | null; truncated: boolean }>; // capDiff(PHONE_TEXT_MAX)
  commits(root: string): Promise<CommitInfo[]>;
  repos(cwd: string, paths: string[]): Promise<SessionReposInfo>;
  commit(root: string, paths: string[], message: string): Promise<{ ok: boolean; out: string }>; // commitFiles(root, paths, message, { exact: true })
  tree(dir: string): Promise<TreeEntry[]>;
  readFile(path: string, cwd: string): Promise<CodeFileResult>; // readCodeFile, text cut to PHONE_TEXT_MAX
}
// listTree.ts (same IGNORED set and sort as today's CodeTree)
export interface TreeEntry { name: string; path: string; isDir: boolean }
export function listTree(fs: Pick<CodeFs, 'readdir'>, dir: string): Promise<TreeEntry[]>;
// readCodeFile.ts (same rules as today's loadCodeFile: MAX_CODE_FILE_BYTES, NUL means binary, decodeFile)
export interface CodeFs { realpath(p: string): Promise<string>; stat(p: string): Promise<{ isFile: boolean; size: number; mtimeMs: number }>; readFileBytes(p: string): Promise<Uint8Array>; readdir(p: string): Promise<{ name: string; isDirectory: boolean }[]> }
export type CodeFileResult = { kind: 'text'; text: string; mtime: number; editable: boolean; truncated?: true } | { kind: 'blocked'; reason: 'binary' | 'large' | 'unreadable' | 'outside' };
export function readCodeFile(fs: CodeFs, path: string, cwd: string): Promise<CodeFileResult>;
```
Host rules: session methods except `attach/send/answer/interrupt/ping/undo*/recoveries/restoreRecovery` need only the session's cwd (from `sessionCwd`, never from the phone) and work when the session is not running; undo methods forward to the proxy task like `send`. `root` must equal the cwd's repo root or a root `repos(cwd, [])` returns ("That repository is not part of this session."). `tree` and `readFile` pass `resolveInside(_, cwd)` first. `commit` throws "Wait for Claude to finish before committing." while `sessionRunning`. `newSession` lists `cwd` with `folders.listDir` first (its home scope and hidden-folder rules), then `sessionIdFromNew()`, `detectClaudeCli(cwd)`, `openProxy({ resume: false, origin })`.

- [ ] **Step 1: Failing tests:** each new method round-trips through `RemoteCallInputSchema`; `readFile outside the session is blocked` (`../x` and a symlink resolving out give `outside`, no read happens); `commit refuses a foreign root`; `commit is refused while the session is running`; `commit` calls `commitFiles` with `{ exact: true }`; diff over 60,000 characters comes back truncated at a line; `newSession` refuses a path `listDir` rejects and returns a new id otherwise; `undoTurn` forwards `{ turn }`; `openProxy` inside a task (no `location`) passes `https://code.ugly.bot/<buildId>/tasks/harness-proxy.js`.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/remoteHost.test.ts tests/unit/harness/remoteProtocol.test.ts tests/unit/harness/proxyClient.test.ts tests/unit/harness/codeViewFiles.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the files, the whole unit suite, `pnpm run typecheck`, `pnpm run lint`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(remote): relay new session, Changes, Code and undo to the desktop`.

### Task 15: Data sources for the shared views (no desktop behaviour change)

**Files:**
- Create: `client/harness/ui/sources.ts`
- Modify: `client/harness/ui/NewSessionPopup.tsx` (`folders?: FolderSource`), `client/harness/ui/ChangesView.tsx` (`source?: ChangesSource`), `client/harness/ui/CodeView.tsx` (`files?: FileSource`, `readOnly?: boolean`), `client/harness/ui/CodeTree.tsx` (`list` from the source)
- Test: existing `tests/unit/harness/changesCommit.test.ts`, `folderPickerModel.test.ts`, e2e `harness-new-session.spec.ts`, `harness-files.spec.ts`, `harness-panel.spec.ts` unchanged and green

**Interfaces:**
```ts
export interface FolderSource { pickerStart(): Promise<PickerStartReply>; listDir(path: string): Promise<FolderListing>; findRepos(refresh?: boolean): Promise<FindReposReply>; setLastFolder(path: string): Promise<void> }
export interface ChangesSource { turns(cwd: string): Promise<number[]>; diff(cwd: string, scope: DiffScope): Promise<{ diff: string | null; truncated: boolean }>; commits(cwd: string): Promise<CommitInfo[]>; repos(cwd: string, paths: string[]): Promise<SessionReposInfo>; commit(cwd: string, paths: string[], message: string): Promise<{ ok: boolean; out: string }> }
export interface FileSource { tree(dir: string): Promise<TreeEntry[]>; read(path: string, cwd: string): Promise<CodeFileResult> }
export const localFolderSource: FolderSource;              // folderClient
export function localChangesSource(sessionId: string): ChangesSource; // indexClient + commitFiles(exact)
export const localFileSource: FileSource;                  // readCodeFile/listTree over native.fs
```
`readOnly` hides Edit and Save and keeps "Ask about selection".

- [ ] **Step 1:** Add a unit test that `localChangesSource('s1').commit` calls `commitFiles` with `{ exact: true }` (mock module), and that `CodeView` with `readOnly` renders no `data-id="code-edit"`. Run: FAIL.
- [ ] **Step 2: Implement** with the local sources as defaults.
- [ ] **Step 3: Run** `pnpm run test`, `pnpm run typecheck`, `pnpm run lint`, `pnpm exec playwright test tests/e2e/harness-new-session.spec.ts tests/e2e/harness-files.spec.ts tests/e2e/harness-panel.spec.ts`. Expected: PASS, no screenshot change on desktop.
- [ ] **Step 4: Commit** `refactor(harness): views read through a source so the phone can share them`.

### Task 16: Phone UI for new session, Changes, Code and undo

**Files:**
- Create: `client/harness/remote/remoteSources.ts`
- Modify: `client/harness/remote/remoteProxy.ts` (`undoTurn`, `undoPreview`, `recoveries`, `restoreRecovery` over the relay), `client/harness/remote/RemoteHomePage.tsx` ("New session" on each online computer), `client/harness/remote/RemoteSessionPage.tsx` (`GlassTabs` Chat / Changes / Code; `ChatList` `onUndo` with `UndoConfirm`), `tests/e2e/remote-phone.spec.ts`
- Test: `tests/unit/harness/remoteSources.test.ts`

**Interfaces:**
```ts
export function remoteFolderSource(relay: PageRelay, computerId: string): FolderSource; // setLastFolder is a no-op on the phone
export function remoteChangesSource(relay: PageRelay, computerId: string, sessionId: string): ChangesSource;
export function remoteFileSource(relay: PageRelay, computerId: string, sessionId: string): FileSource;
export function startNewRemoteSession(relay: PageRelay, computerId: string, cwd: string): Promise<string>; // timeoutMs 30_000
```
Every reply is parsed with the Task 14 schemas. Code on the phone is `readOnly`; "Ask about selection" sends `selectionPrompt(...)` through the proxy's `send`. Phone `data-id`s: `phone-new-session-<computerId>`, `phone-tab-chat`, `phone-tab-changes`, `phone-tab-code`.

- [ ] **Step 1: Failing tests:** each source calls the right method with the session id and parses the reply; a malformed reply throws "Your computer sent a malformed reply."; `undoTurn` no longer rejects. e2e (the desktop side in the test process with the real link, host and a scripted proxy, as the existing spec does): phone starts a new session in a temp folder and lands on its page; Changes shows the scripted diff and commits it (the temp repo has the commit); Code opens a file read-only; Undo shows the confirm and the proxy receives `undoTurn`; `expectClean` at 390 x 844 on each tab; screenshots of the three tabs.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/remoteSources.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the unit file, `pnpm run test`, `pnpm run typecheck`, `pnpm run lint`, `pnpm exec playwright test tests/e2e/remote-phone.spec.ts`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(remote): new session, Changes, Code and undo on the phone`.

---

## Part F: Ship and accept

### Task 17: Deploy ugly-code and run the acceptance on the user's Mac

- [ ] **Step 1:** From the main checkout, `git pull --ff-only`, then `pnpm run deploy` (applies the `harnessComputer` migration and the cron trigger). Commit `shared/Build.ts`. Verify by the served bundle: `curl -4 -s https://code.ugly.bot/` references the new build id, and `https://code.ugly.bot/<buildId>/tasks/harness-index.js` is 200.
- [ ] **Step 2:** Update Ugly Studio on the Mac to `<S>`. In ugly-code: Phone access on, answer "Turn on". Checklist: Studio rows On; every macOS row shows the Mac's real state; each "Open" button lands on the right System Settings pane (fix any URL that does not, in Task 12's model).
- [ ] **Step 3: Phone-only acceptance (spec call 15).** With the phone signed in and the desktop untouched after the start, check each from the phone and write the result in the commit body of a `docs:` note appended to this plan's "Acceptance log" below: close every Studio window; quit Studio and relaunch from the Dock; let Studio auto-update (or install the next build); log out and back in; reboot; sleep the Mac (phone shows "Asleep", then the offline notice after 10 to 15 minutes, then "back online" on wake); pull power (FileVault on: phone shows offline until someone types the password; note it); sign out of code.ugly.bot in Studio (phone shows "Signed out of ugly.bot"). In each, the phone opens a session, starts a new one, views Changes and Code, and commits a scratch change.
- [ ] **Step 4:** `git status` clean in all four repos; worktrees removed.

## Acceptance log

(Filled in by Task 17.)
