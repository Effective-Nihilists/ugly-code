# Harness UI, "Away from the desk": push and phone access

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a session needs an answer and nobody is looking at it, push a notification to the user's devices; and let the user drive any session on their desktop from a phone at `https://code.ugly.bot/<computer>/<session>` (chat, approvals, questions, composer, status, stop), while the session itself keeps running on the desktop.

**Architecture:** Nothing about who owns a session changes: one `harness-proxy` task per active session owns the Claude process and every pending question, and any number of views attach to it. What is new is a second kind of view, the phone, and the transport that reaches it. The singleton `harness-index` task becomes the **computer link**: it holds one outbound WebSocket from the desktop to the app's own server (no inbound ports), registers the computer, and forwards phone calls to the per-session proxy tasks with `native.task.call` / `native.task.listen` (Studio forwards a task's `task.*` calls to the host). The server is a relay only: a phone call is pushed to the same user's sockets, the computer link answers, and the reply is pushed back. Every frame is fanned out to the caller's own sockets only (`pushToUserSockets` on Workers: one SessionDO per user; `sendPush` over NATS on Node), and every endpoint first checks that the computer belongs to the caller. The proxy learns from every view whether it is visible and focused; the computer link polls the live proxies and sends one push (ugly-app `app.pushSend`) per needs-you episode that nobody looked at for 15 s.

**Tech Stack:** TypeScript, React, ugly-app 0.1.117x (`authReq` + `rateLimit`, D1 collection, `app.pushSend`, `pushToUserSockets` / `sendPush`, `ugly-app/native` task facade inside a task), Node 22 global `WebSocket` (with headers) in the task, Vitest, Playwright (two `testAccount()` users, a phone viewport context).

**Spec:** `docs/superpowers/specs/2026-12-19-harness-ui-redesign-design.md`, goals 3 and 4, "Visibility and push", "Remote (phone) access", build order step 3.

**Not in this plan:** a "done" notification (off by default, so not built); Code and Changes on the phone; undo, restore, model switch, delete and "open in terminal" from the phone; starting a brand new session from the phone (resuming an existing one is in); Codex; a Studio "start this task at login" hook (see Blockers).

## Global Constraints

- Phase 1's Global Constraints stay binding (pnpm, no patches to ugly-app or ugly-studio, no `any`, zod `safeParse` for every external payload, framework components with `data-id` / `aria-label`, popups via `openPopup`, no em dashes, amber only for "needs you").
- **No session content stored on the server.** The only server data is `harnessComputer { userId, name, lastSeen }`. Relay frames pass through and are never logged. Push text carries no session content (no prompt, no command, no file name, no title).
- **Every relay endpoint is `authReq` with a `rateLimit`**, and every endpoint that names a computer checks `computer.userId === caller` before doing anything. Frames only ever go to the caller's own sockets.
- **Tokens never in URLs, task params or logs.** The desktop link uses the token Studio injects as `UGLY_AUTH_TOKEN` (Studio does this for any task started with an `origin` param) as a `Cookie` header and in the socket's `auth` frame. The phone uses its normal session cookie.
- Server code is shared by both entries (`server/index.ts` on Node for dev, `server/workers.ts` in production) through one handler factory; no module-level Maps for per-user state on the server.
- Phone pages are touch-first: designed at 390 x 844, tap targets at least 44 px, safe-area padding on every edge (CLAUDE.md "Mobile & safe area").
- Proxy changes are additive (other agents change the adapter, message routing and chat in parallel): new optional fields, new methods, no renames.

## Calls made

1. **Transport: the app's own WebSocket, not Studio's WebRTC relay.** The Ugly Proxy relay (`proxy.*`, `installProxyClient`) needs a device key enrolled in the OS keychain (`proxy.signFingerprint`), which only the Studio shells have, and it hands the phone the whole desktop native API. A plain mobile browser cannot use it (answers spec open question 2: no). Our relay rides the app socket every page already has, carries only our allowlisted methods, and needs no ugly-app change.
2. **The computer link lives in the `harness-index` task.** It is already a long-lived singleton, and Studio forwards `native.task.*` from a task to the host, so it can call, listen to and start the per-session proxy tasks. Proxy tasks stay free of network code. One socket per computer, not per session.
3. **Phone to desktop goes over HTTP (`POST /api/remoteCall`), desktop to phone over HTTP (`remoteReply`, `remoteEvent`), delivery to sockets as `pushNotification` frames.** HTTP requests run in the main Worker, which then wakes the user's SessionDO; this avoids a SessionDO calling itself. Each frame is tagged `r: 'ugly-code/1'` and filtered by computer, session and viewer on arrival.
4. **Computer identity:** `~/.ugly-code/computer.json` `{ id, name }`, created once by the link. `id` = hostname slug + `-` + 8 random base32 chars (readable, stable, unguessable enough that squatting is pointless; ownership is enforced anyway). `name` defaults to the hostname and is editable on desktop Home. Registered with the server on every connect (`remoteRegisterComputer`), which refuses an id that belongs to another user.
5. **URL:** `/<computerId>/<sessionId>` is the last route in `shared/pages.ts` (the router matches in order, so `s/:sessionId` and other two-segment routes win). Phone Home is the `remote` route, and `''` outside Studio for a signed-in user (signed-out visitors still get the landing page).
6. **Push:** `app.pushSend({ targetUserId: caller, page: ':computerId/:sessionId', requireAuth: true })` from a `remoteNotify` endpoint that only ever targets the caller. Title "Claude is waiting for you", body "A session on <computer name> needs your answer." The phone turns notifications on from its Home ("Notify me on this phone", ugly.bot's push frame via `client/push.ts`). Opening the link inside Studio on the same computer redirects to the local session page.
7. **When to push:** a session has had pending questions since T; the last time any view was visible and focused is L (a view reports `visible && hasFocus()` on change and every 15 s, and counts as looking for 40 s after a "visible" report). Push once when `now - max(T, L) >= 15 s`, at most once per needs-you episode (keyed by T) and at most once a minute per session. The episode ends when nothing is pending.
8. **Phone scope: chat only.** Approvals, questions, plan cards, composer with slash commands, Stop, status, usage badge. Turn rows show no Review or Undo, and there is no Code or Changes tab (they read the desktop's files; a relay of diffs is later work).
9. **Remote events only flow while a phone watches.** A phone holds a 45 s lease per session (renewed by its 15 s ping). Without a lease the link sends nothing. Streaming text is coalesced to at most 4 frames a second. Each event carries a per-session sequence number; a gap makes the phone re-attach.
10. **Snapshot size:** a snapshot sent to the phone keeps the last 150 chat items and cuts tool output to 2,000 characters; frames over 90 KB are refused by the server and dropped by the link (the phone re-attaches). The cap sits under the Node dev server's 100 KB JSON body limit; the host halves the kept items until a snapshot fits.
11. **Not running on the desktop:** the phone can resume a session that has no proxy (`start` on the computer link: `openProxy` with resume), but only when the computer link is up, which needs ugly-code to have been opened in Studio since Studio started.
12. **"Forbidden" status code.** ugly-app maps a handler error to 400 on Workers and 500 on Node, and an auth error to 401. Ownership failures throw `RouterAuthError` on Node (401) and an `Error('Forbidden: ...')` on Workers (400). Unauthenticated calls are 401 everywhere. A real 403 needs ugly-app support (noted, not blocking).
13. **Who can use phone access: the ugly.bot sign-in plus the desktop switch, nothing more.** The "Phone access" On/Off switch on desktop Home is off by default (`~/.ugly-code/remote.json`) and the link enforces it in the `harness-index` task. Anyone signed in to your ugly.bot account can use this computer's sessions from a browser while this is on; the desktop shows exactly that line next to the switch. Per-phone pairing (an allow-list of phone ids and an "Allow this phone?" card) was removed on 2026-12-19: relay frames reach every open socket of the user and the phone chose its own device id, so it could be bypassed and only gave false assurance. Stronger protection would need real cryptographic pairing (a key the phone holds and the desktop verifies).

## Threat model (short list)

| Threat | Defence | Test |
|---|---|---|
| Another ugly.bot user lists, attaches, sends or answers on my computer | Frames only reach the caller's own sockets; each endpoint checks computer ownership first; the link acts only on frames from its own authenticated socket and for its own computer id | `remoteRelay.test.ts` "another user is refused" for computers, call, reply, event, notify; e2e `remote-phone.spec.ts` "a different user is refused" |
| Squatting a computer id | Register refuses an id owned by someone else; ids carry 40 random bits | `register refuses an id owned by another user` |
| Token leak | Token from Studio's env only, sent as a header; never in URLs, params, frames or logs | review + `relayLink.test.ts` "token only in the Cookie header and auth frame" |
| Session content stored or leaked server-side | Server stores only computer rows; push text is generic; short link holds only ids | `notify builds a push with no session content` |
| Flooding / cost | `rateLimit` on every endpoint; 48 KB cap on calls, 90 KB on replies and events; events only while leased; streaming coalesced | `rejects oversized payloads`, `link sends no events without a lease`, `coalesces streaming` |
| A phone calling dangerous methods | Allowlist (`list`, `start`, `attach`, `send`, `answer`, `interrupt`, `ping`); payloads parsed on the server and again on the desktop | `unknown method is refused` (server and link) |
| Someone else with my ugly.bot sign-in (a stolen session, a shared browser) uses my computer | Not defended beyond the sign-in: phone access is off until switched on at the desk, the link re-checks its token's account every 5 minutes and on reconnect, and a phone can only allow once (never "always"). Real cryptographic pairing would be needed to do better (call 13) | `remoteSettings.test.ts` off by default; e2e "phone access off: the computer shows Offline" |
| Replay or spoofed replies to another phone | Replies carry `viewerId` and `callId` (random UUIDs) and only reach the same user's sockets | covered by the fan-out tests |

## Review Focus

1. **Authorisation.** Every endpoint that names a computer checks ownership before delivering anything. Owner: Task 2 tests.
2. **First answer wins across desktop and phone.** The phone's answer goes through the same `answer` on the proxy; a stale card gets `{ ok: false }`. Owner: Task 7 e2e and the existing SessionProxy test.
3. **No push while someone is looking, one push when nobody is.** Owner: Task 4 tests.
4. **Lost or reordered frames.** Gap detection and re-attach. Owner: Task 6 test `re-attaches on a sequence gap`.
5. **Phone layout.** Tap targets, safe area, keyboard over the composer. Owner: Task 7 e2e with `expectClean` on a phone device.

---

### Task 1: Relay protocol (shared)

**Files:** Create `shared/harness/remote.ts`; Test `tests/unit/harness/remoteProtocol.test.ts`

**Interfaces (produces):**
```ts
export const RELAY_TAG = 'ugly-code/1';
export const COMPUTER_METHODS = ['list', 'start'] as const;
export const SESSION_METHODS = ['attach', 'send', 'answer', 'interrupt', 'ping'] as const;
export const ComputerIdSchema; export const SessionIdSchema;          // [a-z0-9-]{3,64} / [A-Za-z0-9_-]{1,80}
export const RemoteCallInputSchema;  // { computerId, callId, viewerId, sessionId?, method, payload }
export const RemoteReplyInputSchema; // { computerId, callId, viewerId, ok, result?, error? }
export const RemoteEventInputSchema; // { computerId, sessionId, seq, event: ProxyEvent }
export const RelayFrameSchema;       // discriminated on kind: 'call' | 'reply' | 'event', each with r: RELAY_TAG
export const RemoteSessionRowSchema; // { sessionId, title, repo, lastActive, status, pending }
export const RemoteSnapshotSchema;   // ProxySnapshot + { seq, trimmed, computerName }
export const ViewerPingSchema;       // { viewerId, visible, remote? }
export function makeComputerId(hostname: string, random: () => string): string;
export function trimSnapshot(s: ProxySnapshot, maxItems = 150, maxText = 2000): { snap: ProxySnapshot; trimmed: boolean };
export const MAX_CALL_BYTES = 48 * 1024; export const MAX_FRAME_BYTES = 90 * 1024;
```
- [ ] Failing tests: frames round-trip through `RelayFrameSchema`; a call with an unknown method fails; `makeComputerId('Justin’s MacBook Pro.local', ...)` gives `justins-macbook-pro-<8>`; `trimSnapshot` keeps the last 150 items and cuts `resultText`; a snapshot under the limits is returned unchanged with `trimmed: false`.
- [ ] Implement, pass, commit `feat(remote): relay protocol schemas`.

### Task 2: Server relay endpoints and the computer collection

**Files:** Modify `shared/collections.ts` (add `harnessComputer`, index `userId`), `shared/api.ts` (endpoints), `server/index.ts`, `server/workers.ts` (register handlers, `pages` in the registry for `pushSend`); Create `server/remoteRelay.ts`, migration via `npx ugly-app db:schema-gen`; Test `tests/unit/remoteRelay.test.ts`

**Interfaces:**
```ts
export interface RelayDeps {
  getComputer(id: string): Promise<HarnessComputer | null>;
  putComputer(doc: HarnessComputer): Promise<void>;
  deleteComputer(id: string): Promise<void>;
  listComputers(userId: string): Promise<HarnessComputer[]>;
  deliver(userId: string, frame: RelayFrame): Promise<number | null>; // null: unknown (Node/NATS)
  push(userId: string, computer: HarnessComputer, sessionId: string): Promise<boolean>;
  forbidden(message: string): Error;
  now(): number;
}
export function makeRemoteRelayHandlers(d: RelayDeps): {
  remoteRegisterComputer, remoteForgetComputer, remoteComputers, remoteCall, remoteReply, remoteEvent, remoteNotify };
```
Endpoints (all `authReq`): `remoteRegisterComputer { computerId, name }` (10/min), `remoteForgetComputer { computerId }` (10/min), `remoteComputers {}` (60/min), `remoteCall` (120/min), `remoteReply` (300/min), `remoteEvent` (900/min), `remoteNotify { computerId, sessionId }` (10/min).
- [ ] Failing tests: register creates and then renames the caller's computer; register refuses an id owned by another user; `remoteComputers` lists only the caller's; call / reply / event / notify by another user throw the forbidden error and deliver nothing; call delivers one frame to the caller only, tagged and with the same callId; oversized payloads are refused; notify builds a push with no session content; forget deletes only the caller's.
- [ ] Implement the factory; wire Node (`sendPush`, `RouterAuthError`) and Workers (`pushToUserSockets(getAppContext().env)`, `Error`), `app.pushSend` in both.
- [ ] `npx ugly-app db:schema-gen` (fix any REPLACE_ME), local migrate only if the dev flow needs it. Never against prod.
- [ ] Commit `feat(remote): relay endpoints and computer registry`.

### Task 3: Views report visibility to the proxy

**Files:** Modify `client/harness/proxy/SessionProxy.ts` (viewer map, `needsYouSince`, `lastLookedAt`), `client/harness/proxy/harness-proxy-task.ts` (`ping` payload, `status` fields), `client/harness/proxy/proxyClient.ts` (`ping(v?: ViewerPing)`, status schema), `client/harness/ui/sessionController.ts` (ping on visibility change and every 15 s), `shared/harness/schemas.ts` (`StatusSchema` optional fields); Tests: extend `SessionProxy.test.ts`, `proxyClient.test.ts`, `useProxySession.test.ts`.

**Interfaces:** `SessionProxy.ping(v?: { viewerId: string; visible: boolean; remote?: boolean })`, `SessionProxy.presence(now): { needsYouSince?: number; lastLookedAt?: number; lookingNow: boolean; remoteViewers: number }`; status reply gains those optional fields.
- [ ] Failing tests: `needsYouSince` is set when the first approval arrives and cleared when none is left; a visible ping makes `lookingNow` true for 40 s; a hidden ping ends it at once; a remote viewer counts; the controller pings with `visible` on `visibilitychange`.
- [ ] Implement, pass, commit `feat(harness): views report visibility to the session proxy`.

### Task 4: Notify policy

**Files:** Create `client/harness/remote/notifyPolicy.ts`; Test `tests/unit/harness/notifyPolicy.test.ts`

**Interfaces:** `export function createNotifyPolicy(o?: { graceMs?: number; cooldownMs?: number }): { decide(now: number, live: LivePresence[]): string[] /* sessionIds to push */ }` where `LivePresence = { sessionId; pending: number; needsYouSince?: number; lastLookedAt?: number; lookingNow: boolean }`.
- [ ] Failing tests: no push before 15 s; one push at 15 s when nobody looked; none while `lookingNow`; a look at 10 s pushes the timer to 25 s; one push per episode; a new episode within a minute waits for the cooldown; nothing for idle sessions.
- [ ] Implement, pass, commit `feat(remote): when to push a needs-you notification`.

### Task 5: Computer link (desktop)

**Files:** Create `client/harness/remote/relayLink.ts` (socket + HTTP, reconnect), `client/harness/remote/computerIdentity.ts` (`~/.ugly-code/computer.json`), `client/harness/remote/remoteHost.ts` (calls, leases, event forwarding, notify loop); Modify `client/harness/index/harness-index-task.ts` (start the host when the token and origin exist; methods `computer`, `renameComputer`, `remoteStatus`), `client/harness/index/indexClient.ts` (pass `origin`, wrappers); Tests `relayLink.test.ts`, `computerIdentity.test.ts`, `remoteHost.test.ts` (fake link, fake task facade, fake clock).

**Interfaces:**
```ts
export interface LinkTransport { post(name: string, input: unknown): Promise<unknown>; onFrame(cb: (f: RelayFrame) => void): () => void; state(): 'connecting' | 'open' | 'closed' }
export function createRelayLink(o: { origin: string; token: string; WebSocketCtor: NodeWsCtor; fetch: typeof fetch; log?: (m: string) => void }): LinkTransport & { close(): void };
export interface HostTasks { enumLive(): Promise<{ sessionId: string; taskId: string }[]>; call(taskId: string, method: string, payload?: unknown): Promise<unknown>; listen(taskId: string, cb: (e: ProxyEvent) => void): () => void; start(sessionId: string): Promise<void> }
export function createRemoteHost(o: { link: LinkTransport; computer: { id: string; name: string }; tasks: HostTasks; listRows(): Promise<RemoteSessionRow[]>; now(): number }): { tick(now: number): Promise<void>; stop(): void };
```
- [ ] Failing tests: the link sends the token only as `Cookie` and in the `auth` frame and reconnects with backoff; the host ignores frames for another computer and unknown methods; `list` replies with rows; `attach` replies with a trimmed snapshot and opens a lease; `send` / `answer` / `interrupt` forward to the proxy task; `ping` forwards `{ remote: true }`; no events without a lease; events carry consecutive `seq`; streaming is coalesced; a lease expires after 45 s and the listener is closed; the notify loop calls `remoteNotify` once per episode; `start` calls `tasks.start` then replies.
- [ ] Implement, pass, commit `feat(remote): computer link in the index task`.

### Task 6: Phone client

**Files:** Create `client/harness/remote/remoteClient.ts` (page relay: listens to `push-notification-received`, posts `/api/remote*`, call timeouts), `client/harness/remote/remoteProxy.ts` (`openRemoteProxy(computerId, sessionId): Promise<ProxyHandle>`; unsupported methods reject with "Not available from the phone"); Tests `remoteClient.test.ts`, `remoteProxy.test.ts`.
- [ ] Failing tests: a reply resolves only the matching callId and viewer; a call times out with "Your computer did not answer"; events for another session are ignored; a sequence gap triggers re-attach; undo rejects.
- [ ] Implement, pass, commit `feat(remote): phone relay client`.

### Task 7: Phone pages, routes and desktop settings

**Files:** Modify `shared/pages.ts` (`remote`, `:computerId/:sessionId` last), `client/allPages.ts`, `client/lib/homeView.ts` (+ test), `client/pages/HomeGate.tsx`, `client/harness/ui/HomePage.tsx` (one line: `<PhoneAccessRow />`), `client/harness/ui/ChatList.tsx` (`onReview` / `onUndo` optional; the phone passes neither); Create `client/harness/remote/RemoteHomePage.tsx`, `RemoteSessionPage.tsx`, `PhoneAccessRow.tsx`; e2e `tests/e2e/remote-phone.spec.ts`.
- [ ] e2e (real dev server on 4650-4699 with a local NATS, two `testAccount()` users, the desktop side run in the test process with the real `createRelayLink` + `createRemoteHost` over a real `SessionProxy` fed by a scripted query): phone Home lists the computer and its session; the phone opens the session, sees the approval, taps Allow, and the desktop's tool callback resolves `allow`; the other user gets an error from `remoteCall` and the page says the computer is not on their account; screenshots of phone Home and session at 390 x 844.
- [ ] Implement, pass lint, tsc, unit, full suite, harness e2e; commit `feat(remote): phone Home and session pages`.

## Deploy steps (controller, from the main checkout)

1. `npx ugly-app db:schema-gen` already committed the `harnessComputer` migration; deploy applies D1 collections (`ugly-app deploy`).
2. `pnpm run deploy`. Then check `https://code.ugly.bot/remote` signed in on a phone, and that the index task in Studio says "Phone access: connected".

## Blockers (outside ugly-code)

- **Start the computer link with Studio.** The link only runs once ugly-code was opened in Studio since Studio started. Needs a Studio feature: "keep this app's task running at login" (for example `task.ensure({ ..., autostart: true })` persisted by the host).
- **403 from a handler.** ugly-app has no error that maps to 403 (see call 12).
