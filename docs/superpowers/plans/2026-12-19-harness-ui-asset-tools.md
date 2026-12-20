# Harness UI, Asset Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every Claude session ugly-code starts can generate images, 3D models, sound effects and music as real files in the repo (plus free convert, inspect and Blender tools), bounded by a per-session spending cap the user picks on a "needs you" card the first time it is needed.

**Architecture:** An in-process MCP server (`createSdkMcpServer`, server name `ugly_assets`) runs inside each `harness-proxy` task and is passed to the SDK `query()` with the tool names in `allowedTools` and a short `systemPrompt` append. Tool bodies live in plain modules under `client/harness/assetTools/` (no SDK types) and call ugly.bot as the signed-in Studio user through `native.uglybot.request` (the task host forwards it to Studio's shared ugly.bot socket, op `proxyRequest`; the coding task's `analyzeImage` tool already uses this route). An `AssetBudget` reserves a quote before each paid call and settles to ugly.bot's real charge after; when it needs the user it adds a "choice" entry to the proxy's existing pending map, so Home, the session panel, push and the phone see it with no new plumbing. Spend lives in `~/.ugly-code/asset-spend/<sessionId>.json` and rides to every viewer inside `snapshot.usage.assets`. Real per-call charges and quote ops are added at the source (ugly-app schemas, ugly-bot ops), published, then consumed.

**Tech Stack:** TypeScript, React, zod 4, `@anthropic-ai/claude-agent-sdk` 0.3.353 (`createSdkMcpServer`, `tool`, `Options.mcpServers` / `allowedTools` / `systemPrompt`), ugly-app (`ugly-app/native` `native.uglybot.request`, `ugly-app/native/server/binaries` `findTool` / `BINARIES_ROOT`, `ugly-app/shared` `SoundAssetRecipeSchema` / `SoundAssetJobSchema` / `SoundAssetQuoteSchema`), ugly-bot proxy ops, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-19-harness-ui-asset-tools-design.md` (builds on `docs/superpowers/specs/2026-12-19-harness-ui-redesign-design.md`).

**Not in this plan:** a candidate picker; Codex (the stdio wrapper is a later phase; tool bodies are kept SDK-free for it); Blender in ugly-app's bundled catalog and Studio's installer (spec call 15: follow-up); an in-app 3D viewer (none exists and three.js rendering is banned workspace-wide; glb files get the rail row, size and "Open in Studio"); code intelligence tools.

## Verified facts (2026-12-19)

- SDK 0.3.353: `createSdkMcpServer({ name, version?, instructions?, tools?, alwaysLoad?, timeout? })`; `tool(name, description, zodRawShape, handler(args, extra: unknown) => Promise<CallToolResult>)`. Tool-call timeout is "effectively unbounded by default"; `timeout` (ms) overrides it. Wire names are `mcp__<server>__<tool>`. `Options.allowedTools` auto-allows without `canUseTool`. `systemPrompt: { type: 'preset', preset: 'claude_code', append }`. `zod` peer is `^4`, matching ugly-code's `^4.6.7`. `SessionProxy.start` currently sets no `systemPrompt`, `mcpServers` or `allowedTools` (`client/harness/proxy/SessionProxy.ts:210-219`).
- Everything "needs you" counts `SessionProxy.pending` (`computeState`, task `status.pending`, `presence().needsYouSince`, `computerLink.ts:99`, `homeModel.ts:26`). The phone renders `ChatList` -> `ApprovalCard` and forwards `answer` with `answers` intact (an `always` is dropped, `remoteHost.ts:270-285`).
- The relay server parses `remoteEvent` with `ProxyEventSchema` (`shared/api.ts:422`), and zod strips unknown keys, so new optional fields reach phones only after ugly-code's server is deployed.
- ugly.bot ops (`ugly-bot/server/proxy/request.ts`): `imageGen` returns `{ type:'base64', base64, mime?, width, height }` and charges `applyMargin(realCostUsd)` (`ai.ts:460-478`); `soundAssetQuote` / `soundAssetSubmit` (`maxCostUsd` <= 1, `budgetKey`, `budgetLimitUsd` <= 100, `idempotencyKey`) / `soundAssetStatus` / `soundAssetCancel` already quote and return `costUsd`; `musicGenerate` ($0.10 real), `meshGen` (Tripo via fal, $0.2-0.4 real), `meshyTextTo3d` (resumable: `pending`, `progress`, `stage`, `previewId`, `refineId`; $0.30 real textured, $0.05 untextured), `meshyImageTo3d` ($0.10 real, resumable on `taskId`) return no cost. The user pays `applyMargin(real) = real * 2` (`ugly-app/src/shared/Pricing.ts:146`). Image reference URLs must be `http(s)` (`normalizeRefImages`, `ai.ts:410`); there is no generic upload op, but `putMedia` / `decodeDataUrl` exist (`ugly-bot/server/backend/UserMedia.ts`).
- Sound recipes: SFX via `{ provider:'wiro', kind:'sfx', model:'stabilityai/stable-audio-3-small-sfx' }`, music via `{ provider:'fal', kind:'music', model:'fal-ai/stable-audio-3/small/music/text-to-audio' }`; non-effects models need >= 1 s and reject `loop`; effects max 30 s; durations 0.5-120 s.
- Bundled `ffmpeg` and `imagemagick` (exe `magick`) are in `ugly-app/src/native/bundledTools.ts`; they are provisioned when a page calls `permissions.request({ process: [...] })` (`client/studio/StudioShell.tsx:172-188`), installed under `~/.ugly-studio/binaries`, and located from Node with `findTool(BINARIES_ROOT, name, exe)` (`ugly-app/native/server/binaries`). Neither is installed on this machine today.
- npm `ugly-app` latest is 0.1.1174 while `ugly-app/package.json` on its main says 0.1.1167: npm is ahead of git (see the release gate in Task 5). ugly-bot and ugly-code pin `ugly-app` 0.1.1174 exactly.

## Global Constraints

- Phase 1's Global Constraints stay binding (`docs/superpowers/plans/2026-12-19-harness-ui-phase-1.md`): pnpm only, SDK pinned at 0.3.353, framework components with `data-id` / `aria-label`, popups via `openPopup`, `pnpm run lint` and `pnpm test` pass before every commit, work lands on `main`.
- **Never patch ugly-app or ugly-game.** Changes go to the source repo, are published, then consumers are bumped (workspace AGENTS.md). Cross-repo tasks are marked **[ugly-app]** / **[ugly-bot]** and each ends at a release gate.
- Budget options are exactly **$5, $10, Unlimited, plus "Don't generate"** (call 1). The cap-reached card offers **Raise to $10 / Unlimited / Stop** (call 2). Spend is **per session**; a new session asks again (call 3). Free tools need **no budget** (call 4).
- "No paid call ever runs before the session has a cap." "Don't generate" makes every paid tool return a refusal for the rest of the session; the agent is told why and must not fake the asset.
- Auth and billing go through the user's ugly.bot account; **spend figures are what ugly.bot charged (`costUsd` on each call), not local estimates.** Until a kind returns `costUsd`, the entry is marked estimated.
- The cap is enforced **before** the call with the endpoint's quote where one exists and a conservative per-kind price where not, **reserved** so parallel calls cannot jointly pass it, then **settled** to the real charge. Pass the remaining budget as `maxCostUsd` where supported. A failed call that was still charged is recorded as spend (call 8).
- **One budget card at a time**; parallel calls wait on it and one answer releases all; it survives reload; aborting the turn or ending the session refuses the waiting calls (call 9).
- **No second permission prompt** for ugly-code's own asset tools, regardless of permission mode (call 11). Exception, see Spec gaps: `blender_run`.
- Spend per session: `~/.ugly-code/asset-spend/<sessionId>.json`, zod-validated, never on ugly-code's server. The spend file is the only record of which files were generated (call 13).
- No `any`; zod for every tool input and every provider response.
- Writes go through the same containment and real-path checks as Code view (`client/harness/native/containment.ts`); never overwrite an existing file without a new name unless the agent passes `overwrite: true` **and** the path was written by this session.
- No em dashes in UI copy; amber only for "needs you".

## Spec gaps and how this plan resolves them

1. **Raise when the cap is already $10.** Call 2 fixes "Raise to $10". When the cap is $10 or more, the raise option reads "Raise to $<cap + 10>" (Task 2).
2. **`blender_run` runs arbitrary Python**, so auto-allowing it (call 11) would let the agent bypass the user's permission mode. It is the one ugly-code tool **not** in `allowedTools`; it goes through the normal approval card like Bash (Task 13). `convert_media` / `inspect_media` take structured parameters only, never raw argv, so they stay auto-allowed.
3. **Reference images need a URL.** They go to the app's temp storage, which already auto-deletes everything under `temp/` after 7 days (the bucket lifecycle rule `setStagingLifecycle` applies at deploy; feedback screenshots use it). ugly-app's framework endpoint `uploadUrl` hands out a presigned PUT into it, but on the Workers adapter the route is not wired (code.ugly.bot answers `[Router] 'uploadUrl' is not registered`, checked 2026-12-19). Task 5 wires it at the source and confines keys to `temp/<userId>/`; Task 10 uploads over plain HTTP PUT, so there is no WebSocket frame limit and no new ugly.bot op or storage rule. (User decision 2026-12-19: use the temp upload.)
4. **3D viewer**: Studio has none and three.js rendering is banned; glb/gltf get "Open in Studio" and a size line only.
5. **Transparent background**: no image provider returns alpha. `transparent: true` asks for a flat `#FF00FF` background and keys it out with bundled ImageMagick (Task 10).
6. **Music "loops"**: the Stable Audio music model rejects native `loop`; `loop: true` adds "seamless loop" to the prompt and the result says the loop is not native.
7. **A card nobody waits for anymore** (every waiting call timed out or was aborted) would keep the proxy in `needs_you` and queue the user's messages. The card is removed when its last waiter leaves; each waiter waits at most `BUDGET_WAIT_MS` = 20 min and then gets an "unanswered" refusal.
8. **Spend view on old relay servers**: the server strips unknown keys, so Task 4 ends by deploying ugly-code (from the main checkout).

## Review Focus

1. **Parallel paid calls at the first prompt and at the cap.** Three concurrent calls show one card; one answer releases all three; with $5 and three $2 reservations the third asks again. Owner: Task 2 tests `parallel first calls share one card` and `reservations stop parallel calls passing the cap`.
2. **Stop pressed while the card waits.** Waiting calls are refused, the card disappears, the session is not left `needs_you`, and the next message sends instead of queueing. Owner: Task 1 test `interrupt cancels a waiting choice and frees send`.
3. **Paths that escape or collide.** `../x.png`, an absolute path outside the repo, a folder symlinked outside, and an existing file without `overwrite` (gets `-2`), or with `overwrite` on a file this session did not write (also gets a new name). Owner: Task 3 tests in `assetWriteTarget.test.ts`.
4. **Charged failures and over-quote charges.** A sound job `failed` with `costUsd` set, a 3D job abandoned after charging, and a real charge above the reservation all land in spend and the badge. Owner: Task 2 test `settle records a failed but charged call`, Task 8 test `failed job with costUsd is recorded`, Task 9 test `timeout after delivery records the charge`.
5. **Corrupt or foreign spend file.** Bad JSON or a file for another session id starts fresh with the cap unset and keeps the bad file as `<id>.json.bad`, never throws into the tool. Owner: Task 2 test `corrupt spend file is set aside`.

---

## Part A: vertical slice (budget card + generate_image at a fixed price)

### Task 1: Choice pending kind and asset plumbing in the proxy

**Files:**
- Modify: `shared/harness/types.ts`, `shared/harness/schemas.ts` (schemas + the `Assert<Same<...>>` block at the end), `client/harness/proxy/SessionProxy.ts`
- Create: `shared/harness/assets.ts` (asset constants and copy shared by proxy, task and UI)
- Test: `tests/unit/harness/SessionProxy.test.ts` (new `describe('SessionProxy choices')`)

**Interfaces:**
- Produces (`shared/harness/types.ts`):
  ```ts
  export type PaidAssetKind = 'image' | 'model3d' | 'sound' | 'music';
  export interface PendingChoice { title: string; body: string; options: { id: string; label: string }[] }
  // PendingApproval gains: choice?: PendingChoice   (toolName ASSET_BUDGET_TOOL, input {})
  export type BudgetCap = { kind: 'unset' } | { kind: 'usd'; usd: number } | { kind: 'unlimited' } | { kind: 'off' };
  export interface AssetSpendEntry { id: string; kind: PaidAssetKind; path?: string; costUsd: number;
    estimated: boolean; provider: string; at: number; ok: boolean }
  export interface AssetJob { id: string; kind: PaidAssetKind; label: string; progress?: number; stage?: string; startedAt: number }
  export interface AssetSpendView { cap: BudgetCap; spentUsd: number; entries: AssetSpendEntry[] /* newest first, max 50 */; running: AssetJob[] }
  // UsageInfo gains: assets?: AssetSpendView   (rides the existing 'usage' event; replaced whole on merge)
  export type ChoiceOutcome = { kind: 'chosen'; optionId: string } | { kind: 'declined' } | { kind: 'cancelled' };
  ```
- Produces (`shared/harness/assets.ts`): `ASSET_SERVER = 'ugly_assets'`, `ASSET_TOOL_PREFIX = 'mcp__ugly_assets__'`, `ASSET_BUDGET_TOOL = 'ugly-code:asset-budget'`, `assetToolName(short: string): string`, `isAutoAllowedAssetTool(toolName: string): boolean` (prefix match, except `blender_run`).
- Produces (`SessionProxy`):
  ```ts
  askChoice(choice: PendingChoice, signal: AbortSignal): Promise<ChoiceOutcome>;
  setAssetSpend(view: AssetSpendView): void;            // apply({ type: 'usage', usage: { assets: view } })
  // ProxyDeps gains: queryOptions?(): Partial<Options>  // merged over the base options in start()
  ```
- `answer(id, dec)` on a choice entry: `allow` with `answers.choice` equal to one option id -> `chosen`; `allow` without a valid choice -> `{ ok: false }` and the card stays; `deny` -> `declined`. `PendingEntry` becomes `{ approval; settle(dec: ApprovalDecision): boolean; cancel(): void; cleanup(): void }` so tool approvals and choices share the map.
- `interrupt()` and `fail()` cancel every choice entry (`cancelled`). Aborting `signal` removes that card.
- `canUseTool`: when `isAutoAllowedAssetTool(toolName)`, resolve `{ behavior: 'allow', updatedInput: input }` without a pending entry (the own-turn snapshot wait still applies).

- [ ] **Step 1: Write the failing tests:** `a choice is pending, counts as needs_you and is in attach()`; `answering with answers.choice resolves chosen and clears it`; `an unknown option id returns ok false and keeps the card`; `deny resolves declined`; `aborting the signal removes the card`; `interrupt cancels a waiting choice and frees send` (after interrupt: state not `needs_you`, `send('next')` returns `{ queued: false }`); `session end cancels choices`; `queryOptions are merged into the start options`; `asset tools are allowed without a pending entry, blender_run still asks`; `setAssetSpend emits a usage event and attach() carries usage.assets`; schema round-trip: `ProxySnapshotSchema` keeps `pending[0].choice` and `usage.assets`.
- [ ] **Step 2:** `pnpm vitest run tests/unit/harness/SessionProxy.test.ts` -> FAIL (`askChoice is not a function`).
- [ ] **Step 3:** Implement as above. Schemas: `PendingChoiceSchema`, `BudgetCapSchema` (discriminated on `kind`), `AssetSpendEntrySchema`, `AssetJobSchema`, `AssetSpendViewSchema`; add `choice: PendingChoiceSchema.optional()` and `assets: AssetSpendViewSchema.optional()`; extend the `Assert<Same<...>>` list.
- [ ] **Step 4:** Run the test file, then `pnpm test` and `pnpm run typecheck` -> PASS.
- [ ] **Step 5: Commit** `feat(harness): choice pending kind and asset spend in the proxy snapshot`.

### Task 2: Spend store and AssetBudget

**Files:**
- Create: `client/harness/assetTools/spendStore.ts`, `client/harness/assetTools/budget.ts`, `client/harness/assetTools/prices.ts`
- Test: `tests/unit/harness/assetBudget.test.ts`, `tests/unit/harness/assetSpendStore.test.ts` (temp dirs under `os.tmpdir()`)

**Interfaces:**
- Consumes: Task 1 types, `PendingChoice`, `ChoiceOutcome`.
- Produces:
  ```ts
  // prices.ts
  export const FIXED_PRICE_USD: Record<PaidAssetKind, number> = { image: 0.4, model3d: 1.2, sound: 0.5, music: 1.0 };
  export const ASSET_NOUN: Record<PaidAssetKind, string> = { image: 'picture', model3d: '3D model', sound: 'sound effect', music: 'music track' };
  export function formatUsd(n: number): string; // 5 -> "$5", 4.6 -> "$4.60", 0.004 -> "$0.01", 0 -> "$0"
  // spendStore.ts
  export const SpendFileSchema; // { version: 1, sessionId, cap: BudgetCap, entries: AssetSpendEntry[], written: string[] }
  export type SpendFile = z.infer<typeof SpendFileSchema>;
  export function spendPath(sessionId: string, home?: string): string; // <home>/.ugly-code/asset-spend/<sessionId>.json
  export function loadSpend(sessionId: string, home?: string): Promise<SpendFile>; // missing/corrupt/foreign -> fresh, cap unset; corrupt kept as .json.bad
  export function saveSpend(f: SpendFile, home?: string): Promise<void>; // write tmp + rename, mkdir -p
  // budget.ts
  export const BUDGET_WAIT_MS = 20 * 60_000;
  export interface BudgetDeps { sessionId: string; home?: string; ask(c: PendingChoice, signal: AbortSignal): Promise<ChoiceOutcome>;
    publish(v: AssetSpendView): void; now(): number; newId(): string; waitMs?: number }
  export interface Reservation { ok: true; id: string; kind: PaidAssetKind; priceUsd: number }
  export interface Refusal { ok: false; reason: 'off' | 'cancelled' | 'unanswered'; message: string }
  export class AssetBudget {
    static open(d: BudgetDeps): Promise<AssetBudget>;
    reserve(req: { kind: PaidAssetKind; priceUsd: number; label: string }, signal: AbortSignal): Promise<Reservation | Refusal>;
    maxCostUsd(r: Reservation): number | undefined;   // cap - spent - other reservations; undefined when unlimited
    settle(r: Reservation, out: { costUsd: number; estimated: boolean; ok: boolean; provider: string; path?: string }): Promise<void>;
    release(r: Reservation): void;                    // failed and not charged
    wasWritten(absPath: string): boolean; markWritten(absPath: string): Promise<void>;
    jobStart(j: Omit<AssetJob, 'startedAt'>): void; jobUpdate(id: string, p: { progress?: number; stage?: string }): void; jobEnd(id: string): void;
    view(): AssetSpendView;
  }
  ```
- Card copy (exact):
  - First: title `Generated assets`, body `This session wants to generate a ${noun}: "${label}".\nHow much can it spend on generated assets?`, options `cap5` "$5", `cap10` "$10", `unlimited` "Unlimited", `off` "Don't generate".
  - Cap reached: title `Generated assets`, body `This session has spent ${formatUsd(spent)} of ${formatUsd(cap)}. The next ${noun} costs about ${formatUsd(price)}.`, options `raise` "Raise to $10" (or "Raise to $<cap + 10>" when cap >= 10), `unlimited` "Unlimited", `off` "Stop generating".
  - `label` is the prompt cut to 80 characters.
- Refusal messages (exact, returned to the agent):
  - off: `Not generated: the user chose not to generate assets in this session. Tell the user you could not generate it. Do not draw it by hand instead.`
  - cancelled: `Not generated: the budget question was cancelled because the turn stopped or the session ended.`
  - unanswered: `Not generated: the user has not answered the budget question yet. Tell the user and try again after they answer.`
- Rules: one open card at a time, shared by every waiter (each waiter's `signal` and the `waitMs` timer only remove that waiter; the card's own AbortController fires when the last waiter leaves). After an answer every waiter re-runs its check (a raise may still be too little for one of them). Fits = `cap.kind === 'unlimited'` or `spent + reserved + price <= cap.usd`. `declined` is the same as `off`. Every change saves the file and calls `publish(view())`.

- [ ] **Step 1: Write the failing tests:** store: `round-trips a spend file`; `missing file gives cap unset`; `corrupt spend file is set aside` (`.json.bad` exists, fresh file returned); `a file for another session id starts fresh`. Budget: `first paid call asks with the exact copy and options`; `cap5 then reserve succeeds`; `off refuses this and every later call without asking`; `declined counts as off`; `parallel first calls share one card` (3 reserves, `ask` called once, all 3 resolve ok); `reservations stop parallel calls passing the cap` ($5 cap, three $2 reservations: two ok, third asks the cap card); `cap card copy says spent of cap and the next price`; `raise label is "Raise to $20" when the cap is $10`; `unlimited never asks again`; `settle records a failed but charged call`; `settle over the reservation records the real charge`; `release frees the reservation`; `abort of the only waiter cancels the card`; `waitMs expiry refuses unanswered and removes the card`; `cap and spend persist across AssetBudget.open`; `view lists newest first, max 50`.
- [ ] **Step 2:** `pnpm vitest run tests/unit/harness/assetBudget.test.ts tests/unit/harness/assetSpendStore.test.ts` -> FAIL (module not found).
- [ ] **Step 3:** Implement. `node:fs/promises` and `node:os` (`homedir()`) only in `spendStore.ts`; `budget.ts` stays pure apart from the store.
- [ ] **Step 4:** Run the tests -> PASS.
- [ ] **Step 5: Commit** `feat(harness): per-session asset budget with reservations and one shared card`.

### Task 3: generate_image end to end (fixed price) and the MCP server

**Files:**
- Create: `client/harness/assetTools/writeTarget.ts`, `client/harness/assetTools/uglybot.ts`, `client/harness/assetTools/opSchemas.ts`, `client/harness/assetTools/generateImage.ts`, `client/harness/assetTools/outcome.ts`, `client/harness/assetTools/server.ts`
- Modify: `client/harness/proxy/harness-proxy-task.ts`, `client/harness/claude/adapter.ts` (`PATH_KEY` / `pathsFromToolInput`)
- Test: `tests/unit/harness/assetWriteTarget.test.ts`, `tests/unit/harness/assetImage.test.ts`, `tests/unit/harness/assetServer.test.ts`, `tests/unit/harness/adapter.test.ts`

**Interfaces:**
- Consumes: `AssetBudget` (Task 2), `resolveInside` (`client/harness/native/containment.ts`), `isInside` / `normalize` (`shared/harness/paths.ts`), `assetToolName` (Task 1).
- Produces:
  ```ts
  // uglybot.ts
  export type UglyBotRequest = (op: string, input: unknown, signal?: AbortSignal) => Promise<unknown>;
  export function callOp<S extends z.ZodType>(req: UglyBotRequest, op: string, input: unknown, schema: S, signal?: AbortSignal): Promise<z.infer<S>>;
  //   throws AssetOpError(op, message) on a rejected request or a response that does not parse (console.error the issues)
  // opSchemas.ts: non-strict local schemas, costUsd optional everywhere
  export const ImageResultSchema; // { base64: string, mime?: string, width: number, height: number, costUsd?: number }
  // writeTarget.ts
  export const ASSET_DIRS = ['client/public/assets', 'public/assets', 'src/assets', 'assets', 'static'];
  export function defaultAssetDir(cwd: string, exists: (p: string) => Promise<boolean>): Promise<string>; // first existing, else <cwd>/assets
  export function resolveWriteTarget(requested: string, cwd: string, o: { overwrite: boolean; wasWritten(p: string): boolean;
    exists(p: string): Promise<boolean>; realpath(p: string): Promise<string>; mkdirp(p: string): Promise<void> }): Promise<{ ok: true; path: string } | { ok: false; message: string }>;
  //   bare filename -> defaultAssetDir; textual isInside, then real path of the nearest existing ancestor inside the real cwd, then mkdir -p,
  //   then the real parent again; an existing file gets "-2", "-3", ... unless overwrite && wasWritten
  // outcome.ts
  export type ToolOutcome = { ok: true; path: string; costUsd: number; estimated: boolean; provider: string; note?: string } | { ok: false; message: string };
  export interface AssetToolContext { cwd: string; budget: AssetBudget; request: UglyBotRequest; fetchBytes(url: string, signal: AbortSignal): Promise<Uint8Array>;
    writeFile(path: string, bytes: Uint8Array): Promise<void>; target: Omit<Parameters<typeof resolveWriteTarget>[2], 'overwrite' | 'wasWritten'>;
    progress(message: string, pct?: number): void }
  // generateImage.ts
  export const ImageArgs = { path: z.string().min(1), prompt: z.string().min(1).max(4000),
    aspectRatio: z.enum([...imageGenSizes]).default('square'), model: z.enum(['seedream', 'seedream_5', 'flux_2_pro', 'z_image_turbo', 'nano_banana']).default('seedream'),
    overwrite: z.boolean().default(false) };
  export function generateImage(ctx: AssetToolContext, args: z.infer<z.ZodObject<typeof ImageArgs>>, signal: AbortSignal): Promise<ToolOutcome>;
  // server.ts (the only file that imports the SDK)
  export const ASSET_MCP_TIMEOUT_MS = 30 * 60_000;
  export function createAssetServer(ctx: AssetToolContext): { server: McpSdkServerConfigWithInstance; allowedTools: string[] };
  export function toCallToolResult(o: ToolOutcome): CallToolResult; // ok -> JSON text { path, costUsd, estimated, provider, note? }; refusal -> isError, the message
  ```
- `generateImage`: reserve `FIXED_PRICE_USD.image` with label = prompt; `callOp('imageGen', { model, prompt, options: { aspectRatio } }, ImageResultSchema)`; the written file's extension follows the returned mime (`image/jpeg` -> `.jpg`, else `.png`), with `note` saying so when it differs from the request; settle with `costUsd ?? price` and `estimated = costUsd === undefined`, provider `ugly.bot imageGen <model>`; `markWritten`. Provider error: `release` when nothing was charged, message `Not generated: image generation failed: <message>. Tell the user; do not draw it by hand instead.`
- Default model `seedream`: `nano_banana_pro` currently 402s on depleted Gemini credits (memory `imagegen-gemini-credits-depleted-use-seedream`).
- Task wiring (`harness-proxy-task.ts`): `AssetBudget.open({ sessionId, ask: (c, s) => proxy.askChoice(c, s), publish: (v) => proxy.setAssetSpend(v), now: Date.now, newId: () => crypto.randomUUID() })` before `proxy.start()`; `request = (op, input, signal) => native.uglybot.request(op, input, { signal })`; `deps.queryOptions = () => ({ mcpServers: { [ASSET_SERVER]: server }, allowedTools })`. The handler gets its `AbortSignal` from `extra` via `z.object({ signal: z.instanceof(AbortSignal) }).safeParse(extra)`, falling back to a never-aborting signal. `ctx.progress` sends an MCP `notifications/progress` when `extra` carries `_meta.progressToken` and `sendNotification` (zod-parsed), and always updates the running job.
- Adapter: tool names `assetToolName('generate_image' | 'edit_image' | 'generate_3d_model' | 'generate_sound' | 'generate_music')` map to key `path`, `convert_media` to `output`, so generated files join the rail and the turn's paths.

- [ ] **Step 1: Write the failing tests:** write target: `bare filename goes to the first existing asset dir`; `../x.png is refused`; `an absolute path outside the repo is refused`; `a folder symlinked outside is refused`; `an existing file gets -2`; `overwrite on a file this session wrote keeps the name`; `overwrite on a file it did not write gets a new name`. Image (fake `request`, budget with an auto-answering `ask`): `writes decoded bytes and settles the fixed price as estimated`; `uses costUsd when the result has one`; `jpeg result renames .png to .jpg with a note`; `refusal from the budget makes no request`; `provider error releases and returns the plain message`; `bad response shape is an error, not a crash`. Server: `createAssetServer lists generate_image under mcp__ugly_assets__`; `toCallToolResult maps ok and refusal`. Adapter: `pathsFromToolInput reads path for mcp__ugly_assets__generate_image`.
- [ ] **Step 2:** Run the four test files -> FAIL.
- [ ] **Step 3:** Implement as above.
- [ ] **Step 4:** Run the tests, `pnpm test`, `pnpm run typecheck`, `pnpm run build:tasks` -> PASS, and the task bundle builds with no unresolved import.
- [ ] **Step 5: Commit** `feat(harness): generate_image through an in-process MCP server in the proxy task`.

### Task 4: Budget card, spend in the badge, "generated" tag, then ship the slice

**Files:**
- Create: `client/harness/ui/BudgetCard.tsx`, `client/harness/ui/assetSpendModel.ts`
- Modify: `client/harness/ui/ApprovalCard.tsx` (dispatch on `approval.choice`), `client/harness/ui/usageModel.ts`, `client/harness/ui/UsageDetails.tsx`, `client/harness/ui/SessionHeader.tsx` (pass `snap.usage.assets`), `client/harness/ui/AssetsRail.tsx` (tag), `client/harness/ui/useSessionAssets.ts` or its caller (generated set), `client/harness/ui/toolText.ts` (asset tool titles)
- Test: `tests/unit/harness/assetSpendModel.test.ts`, `tests/unit/harness/usageModel.test.ts`, `tests/e2e/harness-assets.spec.ts`

**Interfaces:**
- Consumes: `PendingApproval.choice`, `UsageInfo.assets` (Task 1), `formatUsd` (Task 2).
- Produces:
  ```ts
  export function assetBadgeLine(a: AssetSpendView | undefined): string | null; // "Assets $2.40 of $5" | "Assets $2.40, no cap" | null when nothing spent and cap unset
  export function assetDetailRows(a: AssetSpendView): { label: string; value: string; path?: string }[]; // one per entry: "<noun> · <file name>", "$0.40" or "about $0.40" when estimated, "failed, $0.20" when !ok
  export function generatedPaths(a: AssetSpendView | undefined): Set<string>;
  export function runningLine(a: AssetSpendView | undefined): string | null; // "Generating 3D model, 40%"
  // usageBadgeText(u, diskBytes) appends assetBadgeLine(u.assets) as another " · " part
  ```
- `BudgetCard`: the approval card frame (amber "needs you" accent, same padding and type), `choice.title` as heading, `choice.body` (pre-line), one `Button` per option (`data-id="budget-<optionId>"`), answer `{ behavior: 'allow', answers: { choice: optionId } }`; "This request was already answered." on `{ ok: false }` like the generic card.
- Rail: a row whose path is in `generatedPaths` shows a `generated` tag next to new/edited (muted, not amber). Usage popover: a "Generated assets" section with `assetDetailRows`; a row with a path opens it the way rail rows do.
- Tool row titles: `generate_image` -> "Generate image", etc. (strip the `mcp__ugly_assets__` prefix).

- [ ] **Step 1: Write the failing tests:** model: `badge line with a cap`, `badge line unlimited`, `null before any spend with cap unset`, `"Don't generate" with no spend shows null`, `estimated rows say about`, `failed charged rows say failed`, `generatedPaths from entries`, `runningLine shows progress`. e2e (scripted UglyNative as in `tests/e2e/harness-subagents.spec.ts`, own dev server port 4600-4649): `budget card shows four options and answering sends answers.choice`; `session row and Home show needs you while the card is pending`; `usage badge shows Assets $0.40 of $5 and the popover lists the file`; `generated tag in the assets rail`; `reload keeps the card`.
- [ ] **Step 2:** `pnpm vitest run tests/unit/harness/assetSpendModel.test.ts tests/unit/harness/usageModel.test.ts` -> FAIL; e2e FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Unit tests PASS; `pnpm exec playwright test harness-assets\.spec --project=chromium` PASS; screenshots of the card (light and dark) and the popover looked at.
- [ ] **Step 5: Live check of the slice (real Studio, real Claude, real ugly.bot).** In Studio, start a session on a scratch repo and ask: "Make a 64x64 pixel-art treasure chest image for this project." Expected, in order: the card appears with the prompt; Home shows the session as Needs you; after "$5" the tool runs without a permission prompt, a `.jpg` lands under the asset folder, the badge reads `Assets $0.40 of $5` (estimated), the rail shows it with `generated`; `~/.ugly-code/asset-spend/<sessionId>.json` parses. Then "Don't generate" on a second session: the agent says it could not generate the image and writes no SVG. Record what you saw in the commit body.
- [ ] **Step 6: Commit** `feat(harness): budget card, asset spend in the usage badge, generated tag`, push to `origin/main`.
- [ ] **Step 7: Deploy ugly-code** so the relay server keeps `choice` and `usage.assets` (Spec gaps 8): in the main checkout `cd ~/Documents/GitHub/ugly-code || exit 1; git pull --ff-only origin main; git status --short` (stop if other agents' WIP is present, see memory `deploy-builds-from-the-working-tree`), then `pnpm run deploy` (run in the background, never piped to `tail`), revert pure-prettier paths only, commit and push `shared/Build.ts`. Verify on the phone page that the card shows its four buttons.

## Part B: real charges and quotes at the source

### Task 5 [ugly-app]: costUsd on generation results, quote ops, reference upload op; release

**Repo:** `~/Documents/GitHub/ugly-app`, in a worktree: `cd ~/Documents/GitHub/ugly-app || exit 1; git fetch origin; git worktree add --detach ../.worktrees/ugly-app/asset-cost origin/main; cd ../.worktrees/ugly-app/asset-cost || exit 1; cp -c ../../../ugly-app/pnpm-lock.yaml .; pnpm install --frozen-lockfile --prefer-offline`.

**Files:**
- Modify: `src/shared/ImageGen.ts` (`imageGenOutputSchema` object gains `costUsd`), `src/shared/ProxyOps.ts`, `src/server/App.ts` (`uploadUrl` key confinement), the Workers adapter (`src/server/adapter/workers/createWorkersApp.ts` and its request wiring: register `uploadUrl` over `adapter.storage.presignedPut`; drop the stale "not yet wired" comment)
- Test: `src/shared/ProxyOps.assets.test.ts`, the Workers adapter's existing test file for framework requests (miniflare, `vitest.workers.config.ts`)

**Interfaces (Produces, consumed by Tasks 6, 7, 9, 10):**
```ts
// costUsd: z.number().nonnegative().optional() added to imageGenOutputSchema, musicGenerateOutputSchema,
//   meshGenOutputSchema, meshyResultOutputSchema, tripoResultOutputSchema
export const imageGenQuoteInputSchema = z.object({ model: imageGenInputSchema.shape.model, aspectRatio: <the aspectRatio enum>.optional() });
export const meshQuoteInputSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('meshyTextTo3d'), texture: z.boolean().optional() }),
  z.object({ op: z.literal('meshyImageTo3d') }),
  z.object({ op: z.literal('meshGen'), texture: z.enum(['no', 'standard', 'HD']).optional() }),
]);
export const assetQuoteOutputSchema = z.object({ userCostUsd: z.number().nonnegative(), exact: z.boolean() });
// proxyOps gains imageGenQuote, meshQuote; neither is in BILLABLE_OPS
// uploadUrl (framework request, src/shared/FrameworkRequests.ts) now works on the Workers adapter too:
//   input { key, contentType? }; the server stores at `temp/<userId>/<basename(key)>` whatever key the client sends
//   (no client-chosen prefix, no `..`), presigned PUT via adapter.storage, output { uploadUrl, resultUrl } unchanged
```

- [ ] **Step 1: Release gate check first.** `npm pack ugly-app@latest --pack-destination <scratchpad>` and diff its `src/` against the worktree (memory `ugly-app-release-from-head-drops-shipped-fixes`: npm 0.1.1174 is ahead of git's 0.1.1167). Anything in the tarball but missing here: stop and report; do not release over it.
- [ ] **Step 2: Write the failing tests:** `costUsd survives parsing for imageGen, musicGenerate, meshGen, meshy and tripo results`; `imageGenQuote accepts a model and rejects an unknown one`; `meshQuote is a discriminated union on op`; `quote ops are not billable`; in the Workers adapter tests: `uploadUrl is registered on Workers`, `uploadUrl confines the key to temp/<userId>/`, `uploadUrl rejects an unauthenticated call`; the same confinement test on the Node router.
- [ ] **Step 3:** `pnpm vitest run src/shared/ProxyOps.assets.test.ts` -> FAIL.
- [ ] **Step 4:** Implement; `pnpm vitest run src/shared/ProxyOps.assets.test.ts && pnpm run build && pnpm run lint` -> PASS.
- [ ] **Step 5: Commit** `feat: costUsd on generation results, asset quote ops, uploadUrl on Workers` (body: why, for ugly-code's asset budget).
- [ ] **Step 6: Release.** `SKIP_README=1 pnpm run release` in the background (memory `ugly-app-release-runs-an-llm-first`; this change does not touch the README's API). From a detached worktree the final push fails: commit `src/cli/version.ts` ("Sync CLI version"), `git fetch origin && git rebase origin/main && git push origin HEAD:main && git push origin v<version>`.
- [ ] **Step 7: Gate.** Poll `curl -4 -sfI https://registry.npmjs.org/ugly-app/-/ugly-app-<version>.tgz` until 200 (memory `npm-lists-a-version-before-its-tarball`; it took ~7 min once), then fetch the tarball and grep `dist/shared/ProxyOps.js` for `meshQuote`. Only then start Task 6. Remove the worktree.

### Task 6 [ugly-bot]: return the charge, quote ops; deploy

**Repo:** `~/Documents/GitHub/ugly-bot`, worktree `../.worktrees/ugly-bot/asset-cost` from `origin/main`, `.uglyapp` copied with `cp -c`.

**Files:**
- Modify: `package.json` (`ugly-app` -> the Task 5 version, exact), `server/proxy/request.ts` (cases), `server/proxy/ai.ts` (`execImageGen` result), `server/ai/imageCost.ts` (quote), `server/ai/ImageGenFactory.ts` (export `sizeToWH`)
- Test: `tests/unit/asset-cost-ops.test.ts` (mocks as in `tests/unit/charge-sites.test.ts`)

**Interfaces:**
- Consumes: Task 5 schemas.
- Produces (live on ugly.bot):
  - `imageGen` result gains `costUsd = applyMargin(realCostUsd)` (exactly what `recordUsage` charges).
  - `musicGenerate`, `meshGen`, every `meshy*` and `tripo*` op that bills (not on `pending`) return `costUsd = applyMargin(<the same real cost passed to record>)`.
  - `export function imageQuoteUsd(model: ImageGenModel, aspectRatio?: ImageGenSize): number` = `applyMargin(max over available imageGenMultiProviderModels[model] offerings of imageRealCostUsd(providerModel, w, h))`, `exact: false`.
  - `meshQuote` = `applyMargin(meshyTextCostUsd({ texture }) | meshyImageCostUsd() | meshCostUsd({ texture }))`, `exact: true`.
- [ ] **Step 1: Write the failing tests:** `imageGen result carries costUsd equal to the charged amount`; `musicGenerate and meshGen return costUsd`; `meshyTextTo3d pending returns no costUsd, delivery returns it`; `imageGenQuote is the margin on the most expensive offering`; `meshQuote values per op`; `quote ops record no usage`.
- [ ] **Step 2:** `pnpm vitest run tests/unit/asset-cost-ops.test.ts` -> FAIL.
- [ ] **Step 3:** Implement; full `pnpm test` (memory: zero-failure "Tests failed" is load, rerun) and `pnpm exec tsc --noEmit` -> PASS. If the bump nests a second `ugly-game` (memory `ugly-bot-ugly-game-pin-blocks-framework-bumps`), align the exact pin first.
- [ ] **Step 4: Commit** `feat(proxy): return the charged costUsd, add asset quote ops`, then `git fetch origin && git rebase origin/main && git push origin HEAD:main`; remove the worktree.
- [ ] **Step 5: Deploy from the main checkout** (`cd ~/Documents/GitHub/ugly-bot || exit 1; git pull --ff-only origin main; git status --short`, stop on others' WIP), `pnpm run deploy` in the background; revert pure-prettier paths only; commit deploy bookkeeping.
- [ ] **Step 6: Verify live:** `curl -4 -s https://ugly.bot/request -H "Authorization: Bearer $(jq -r .token ~/.ugly-bot/auth.json)" -H 'content-type: application/json' -d '{"op":"imageGenQuote","input":{"model":"seedream"}}'` returns `userCostUsd` > 0 (never echo the token); same for `meshQuote` with `{"op":"meshyTextTo3d"}` -> 0.6.

### Task 7: ugly-code uses real quotes and charges; quote_asset

**Files:**
- Modify: `package.json` (`ugly-app` exact Task 5 version, via `pnpm add ugly-app@<v> --save-exact`, never `ugly-app upgrade`), `client/harness/assetTools/generateImage.ts`, `client/harness/assetTools/opSchemas.ts`, `client/harness/assetTools/server.ts`
- Create: `client/harness/assetTools/quote.ts`
- Test: `tests/unit/harness/assetImage.test.ts`, `tests/unit/harness/assetQuote.test.ts`

**Interfaces:**
```ts
export const QuoteSchema; // { userCostUsd: number, exact: boolean }
export function quoteImage(ctx: AssetToolContext, a: { model: string; aspectRatio: string }, signal: AbortSignal): Promise<{ usd: number; exact: boolean }>;
//   imageGenQuote; on any error FIXED_PRICE_USD.image, exact false
export const QuoteArgs = { kind: z.enum(['image', 'model3d', 'sound', 'music']), prompt: z.string().optional(), /* plus each generator's options */ };
export function quoteAsset(ctx: AssetToolContext, a: QuoteArgs, signal: AbortSignal): Promise<ToolOutcome | { ok: true; quote: { usd: number; exact: boolean } }>;
//   free, never reserves; kinds without a quote path yet return the fixed price with exact false
```
- `generateImage` reserves the quote instead of the fixed price; settle with the result's `costUsd` (`estimated: false`), else the quote (`estimated: true`).
- [ ] **Step 1: Failing tests:** `image reserves the quoted price`; `quote failure falls back to the fixed price`; `real costUsd settles as not estimated`; `quote_asset image returns the quote and never asks for a budget`.
- [ ] **Step 2-4:** Run (FAIL), implement, run (PASS); restart any running dev server after the dependency bump (memory `dev-server-serves-stale-linked-package`).
- [ ] **Step 5: Commit** `feat(harness): image spend uses ugly.bot quotes and real charges; quote_asset`.

## Part C: the other generators

### Task 8: generate_sound and generate_music; audio files

**Files:**
- Create: `client/harness/assetTools/generateSound.ts`
- Modify: `client/harness/assetTools/server.ts`, `client/harness/assetTools/quote.ts`, `client/harness/assets/sessionAssets.ts` (kind `audio`: mp3, wav, ogg, m4a, flac), `client/harness/native/loadPreview.ts` (`{ type: 'audio'; url }` from a blob, 20 MB cap), `client/harness/ui/FilePreview.tsx` (`<audio controls>`)
- Test: `tests/unit/harness/assetSound.test.ts`, `tests/unit/harness/sessionAssets.test.ts`, `tests/unit/harness/filePreview.test.ts`

**Interfaces:**
```ts
export const SoundArgs = { path, prompt: z.string().min(1).max(2000), durationSeconds: z.number().min(0.5).max(30).default(2), overwrite };
export const MusicArgs = { path, prompt: z.string().min(1).max(2000), durationSeconds: z.number().min(1).max(120).default(30), loop: z.boolean().default(false), overwrite };
export function soundRecipe(kind: 'sound' | 'music', a): SoundAssetRecipe; // sfx: wiro stabilityai/stable-audio-3-small-sfx; music: fal fal-ai/stable-audio-3/small/music/text-to-audio; music loop -> prompt + ", seamless loop", loop false
export function generateSound(ctx: AssetToolContext, kind: 'sound' | 'music', a, signal: AbortSignal): Promise<ToolOutcome>;
export const SOUND_POLL_MS = 3000, SOUND_TIMEOUT_MS = 10 * 60_000;
```
- Flow: `soundAssetQuote` (parse with `SoundAssetQuoteSchema` from `ugly-app/shared`) -> reserve `userCostUsd` -> `soundAssetSubmit { recipe, quoteToken, idempotencyKey: reservation.id, maxCostUsd: min(1, budget.maxCostUsd(r) ?? 1), budgetKey: 'ugly-code:<sessionId>', budgetLimitUsd: cap when capped and <= 100 }` -> poll `soundAssetStatus { jobId }` until `completed | failed | canceled | budget_rejected | unknown`, `jobUpdate` with the status -> download `asset.url` -> write with the extension from `mimeType` -> settle with `costUsd ?? reservedUsd`. On timeout or abort: `soundAssetCancel { jobId, discard: true }`, settle whatever `costUsd` the last status had, else release. Quote above $1 (the submit cap): refuse with `Not generated: this sound costs more than $1 per job; ask for a shorter duration.`
- [ ] **Step 1: Failing tests:** `sfx recipe and music recipe are valid SoundAssetRecipes`; `music loop goes into the prompt`; `submit carries maxCostUsd from the remaining budget and the session budgetKey`; `completed job downloads, writes and settles costUsd`; `failed job with costUsd is recorded`; `budget_rejected says so plainly`; `abort cancels the job`; `quote_asset sound and music use soundAssetQuote`; `audio kind for .mp3/.wav`; `audio preview returns an audio url`.
- [ ] **Step 2-4:** Run (FAIL), implement, run (PASS).
- [ ] **Step 5: Commit** `feat(harness): generate_sound and generate_music with quotes and job polling; audio preview`.

### Task 9: generate_3d_model (Meshy text-to-3D) with progress

**Files:**
- Create: `client/harness/assetTools/generateModel3d.ts`
- Modify: `client/harness/assetTools/server.ts`, `client/harness/assetTools/quote.ts`, `client/harness/assets/sessionAssets.ts` (kind `model3d`: glb, gltf), `client/harness/ui/FilePreview.tsx` (model3d: size line + "Open in Studio" via `openInStudioTab`, no viewer)
- Test: `tests/unit/harness/assetModel3d.test.ts`

**Interfaces:**
```ts
export const Model3dArgs = { path, prompt: z.string().min(1).max(800), texture: z.boolean().default(true), artStyle: z.enum(['realistic', 'sculpture']).optional(), overwrite };
export function generateModel3d(ctx: AssetToolContext, a, signal: AbortSignal): Promise<ToolOutcome>;
export const MODEL3D_TIMEOUT_MS = 20 * 60_000;
```
- Provider: Meshy by default (resumable calls report `progress` and `stage`; fal Tripo `meshGen` blocks with none). Flow: `meshQuote { op: 'meshyTextTo3d', texture }` -> reserve -> loop `meshyTextTo3d { prompt, artStyle, texture, previewId?, refineId? }` while `pending`, carrying the returned ids, `jobUpdate(id, { progress, stage })` and `ctx.progress('3D model: <stage>', progress)` each round -> download `glbUrl` -> write `.glb` -> settle `costUsd`. Abort or timeout while pending: release (nothing billed while pending). Prompt over 800 chars is rejected by the schema with Meshy's limit in the message.
- [ ] **Step 1: Failing tests:** `resumes with previewId then refineId until delivered`; `progress updates the running job and the MCP progress callback`; `delivery settles costUsd and writes .glb`; `abort while pending releases and stops polling`; `timeout after delivery records the charge`; `quote_asset model3d uses meshQuote`.
- [ ] **Step 2-4:** Run (FAIL), implement, run (PASS).
- [ ] **Step 5: Commit** `feat(harness): generate_3d_model through Meshy with progress`.

### Task 10: Reference images: edit_image, image references, image-to-3D, transparent

**Files:**
- Create: `client/harness/assetTools/mediaBin.ts`, `client/harness/assetTools/references.ts`, `client/harness/assetTools/editImage.ts`
- Modify: `client/harness/assetTools/generateImage.ts` (`references`, `transparent`), `client/harness/assetTools/generateModel3d.ts` (`image`), `client/harness/assetTools/server.ts`, the harness root page that mounts on open (`client/harness/ui/HomePage.tsx` and `SessionPage.tsx` via one `useMediaTools()` hook in `client/harness/ui/useMediaTools.ts`)
- Test: `tests/unit/harness/assetReferences.test.ts`, `tests/unit/harness/assetImage.test.ts`, `tests/unit/harness/assetModel3d.test.ts`

**Interfaces:**
```ts
// mediaBin.ts
export type MediaTool = 'ffmpeg' | 'magick';
export function findMediaTool(t: MediaTool, find?: typeof findTool): string | null; // findTool(BINARIES_ROOT, 'ffmpeg') / findTool(BINARIES_ROOT, 'imagemagick', 'magick')
export function runTool(bin: string, argv: string[], o: { cwd: string; timeoutMs: number; signal: AbortSignal }): Promise<{ code: number; stdout: string; stderr: string }>; // execFile, no shell
export const MEDIA_MISSING = 'Media tools are still installing in Ugly Studio. Try again in a minute.';
// useMediaTools.ts: permissions.request({ process: ['ffmpeg', 'imagemagick'] }) once per page load, errors ignored (provisions the binaries)
// references.ts
export const REF_MAX_EDGE = 2048, REF_MAX_BYTES = 10_000_000;
export function uploadReference(ctx: AssetToolContext, repoPath: string, signal: AbortSignal): Promise<string>;
// contained read -> png/jpeg/webp only -> magick resize to 2048 max edge when larger (providers reject huge inputs)
// -> POST /api/uploadUrl { key: '<uuid>.<ext>', contentType } through the relay link (relayLink.ts, session token)
// -> HTTP PUT the bytes to uploadUrl -> return resultUrl (auto-deleted after 7 days by the temp/ lifecycle)
// editImage.ts
export const EditArgs = { path, source: z.string().min(1), instruction: z.string().min(1).max(4000), aspectRatio, overwrite };
export function editImage(ctx, a, signal): Promise<ToolOutcome>; // imageGen seedream with options.images = [uploaded source]
// generateImage gains: references: z.array(z.string()).max(4).optional(), transparent: z.boolean().default(false)
//   transparent -> prompt + ", isolated on a flat solid #FF00FF background", then magick in -fuzz 12% -transparent '#FF00FF' out.png
// generateModel3d gains: image: z.string().optional(); exactly one of prompt / image; image -> meshQuote meshyImageTo3d, meshyImageTo3d { imageUrl, taskId? } loop
```
- [ ] **Step 1: Failing tests:** `missing magick returns MEDIA_MISSING without spending`; `a reference outside the repo is refused`; `references are uploaded through uploadUrl and PUT before imageGen`; `a reference over 10 MB after resizing is refused`; `a failed PUT spends nothing`; `transparent keys out magenta and writes png`; `edit_image sends the source as a reference`; `image-to-3D resumes on taskId`; `prompt and image together are rejected`.
- [ ] **Step 2-4:** Run (FAIL), implement, run (PASS).
- [ ] **Step 5: Commit** `feat(harness): edit_image, image references, image-to-3D and transparent images`.

## Part D: prompt addition and the menu item

### Task 11: System prompt append and "What ugly-code adds to Claude"

**Files:**
- Modify: `shared/harness/assets.ts` (`ASSET_PROMPT`, `ASSET_PROMPT_VERSION = 1`), `client/harness/proxy/harness-proxy-task.ts` (`queryOptions` adds `systemPrompt`), `client/harness/ui/SessionMenu.tsx`
- Create: `client/harness/ui/WhatWeAddPopup.tsx`
- Test: `tests/unit/harness/SessionProxy.test.ts`, `tests/e2e/harness-assets.spec.ts`

**Interfaces:**
- `ASSET_PROMPT` (exact text, kept short, no em dashes):
  ```
  Images, 3D models, sound effects and music for this project come from the ugly_assets tools. Do not draw them by hand in SVG, canvas or CSS; hand-made vector work is only for icons and simple UI shapes.
  Check the price with quote_asset before large jobs (3D models, long music).
  Save assets under the project's existing asset folder and name files by their content.
  If a tool refuses (no budget, cap reached, provider error), tell the user instead of faking the asset.
  ```
- `queryOptions()` returns `systemPrompt: { type: 'preset', preset: 'claude_code', append: ASSET_PROMPT }` next to `mcpServers` and `allowedTools`.
- Menu item `What ugly-code adds to Claude` (`data-id="menu-what-we-add"`) opens a transient popup: the prompt text verbatim, its version, and the tool list (name, one line, "paid" or "free", "asks first" for `blender_run`).
- [ ] **Step 1: Failing tests:** `start options use the claude_code preset with ASSET_PROMPT appended`; e2e `menu item opens the popup with the prompt text`.
- [ ] **Step 2-4:** Run (FAIL), implement, run (PASS).
- [ ] **Step 5: Live check:** in a real session, compare the SDK `system/init` `tools` list and slash commands with a session from before this task (nothing of the user's setup lost: `settingSources` unchanged, CLAUDE.md still loads); then ask for "a background image for the landing page" and confirm the agent calls `generate_image` instead of writing SVG.
- [ ] **Step 6: Commit** `feat(harness): asset prompt addition and "What ugly-code adds to Claude"`.

## Part E: free tools

### Task 12: convert_media and inspect_media

**Files:**
- Create: `client/harness/assetTools/media.ts`
- Modify: `client/harness/assetTools/server.ts`
- Test: `tests/unit/harness/assetMedia.test.ts`

**Interfaces:**
```ts
export const ConvertArgs = { input: z.string(), output: z.string(), op: z.enum(['convert', 'resize', 'trim', 'compress', 'spritesheet']),
  width: z.number().int().positive().max(8192).optional(), height: ..., start: z.number().nonnegative().optional(), end: ..., quality: z.number().int().min(1).max(100).optional(),
  frames: z.array(z.string()).max(256).optional(), columns: z.number().int().positive().max(64).optional(), overwrite };
export function buildConvertArgv(a, absIn: string[], absOut: string): { tool: MediaTool; argv: string[] } | { error: string }; // images -> magick, audio/video -> ffmpeg -y -hide_banner; no user text in argv except contained paths and numbers
export function convertMedia(ctx, a, signal): Promise<ToolOutcome>; // costUsd 0, provider 'ffmpeg' | 'imagemagick'
export function inspectMedia(ctx, a: { path: string }, signal): Promise<{ ok: true; info: Record<string, string | number> } | { ok: false; message: string }>;
//   image: magick identify -format '%w %h %m %[channels]'; audio/video: parse `ffmpeg -hide_banner -i` stderr (Duration, Stream lines);
//   glb: read the 12-byte header + JSON chunk, report meshes, materials, animations, nodes counts and bytes
```
- Both are free and never touch the budget; every input and output goes through `resolveWriteTarget` / `resolveInside`.
- [ ] **Step 1: Failing tests:** argv for each op (exact arrays); `paths outside the repo are refused`; `spritesheet uses magick montage -tile <columns>x`; `inspect parses an ffmpeg stderr fixture`; `inspect reads a tiny glb fixture` (`tests/unit/harness/fixtures/cube.glb`, a few hundred bytes, written by the test); `missing tool returns MEDIA_MISSING`.
- [ ] **Step 2-4:** Run (FAIL), implement, run (PASS); one manual run with the bundled tools installed (resize a png, trim a wav).
- [ ] **Step 5: Commit** `feat(harness): convert_media and inspect_media on the bundled ffmpeg and ImageMagick`.

### Task 13: blender_run with a system Blender

**Files:**
- Create: `client/harness/assetTools/blender.ts`
- Modify: `client/harness/assetTools/server.ts` (registered, **not** in `allowedTools`), `shared/harness/assets.ts` (`isAutoAllowedAssetTool` already excludes it; keep the test)
- Test: `tests/unit/harness/assetBlender.test.ts`

**Interfaces:**
```ts
export const BLENDER_CANDIDATES = ['/Applications/Blender.app/Contents/MacOS/Blender']; // then `blender` on PATH
export function findBlender(exists: (p: string) => Promise<boolean>, which: (n: string) => Promise<string | null>): Promise<string | null>;
export const BlenderArgs = { script: z.string().min(1).max(50_000), file: z.string().optional(), timeoutSeconds: z.number().int().min(10).max(1800).default(300) };
export function blenderRun(ctx, a, signal): Promise<{ ok: true; output: string } | { ok: false; message: string }>;
//   blender -b [file] --factory-startup --python <tmp script> ; cwd = session cwd; output = last 8,000 chars of stdout+stderr
export const BLENDER_MISSING = 'Blender is not installed. Install it from blender.org (or put blender on PATH) and try again.';
```
- [ ] **Step 1: Failing tests:** `finds the app bundle first, then PATH`; `missing Blender returns BLENDER_MISSING`; `argv is -b file --factory-startup --python script`; `a file outside the repo is refused`; `timeout kills the process and says so`; `blender_run goes through canUseTool` (Task 1 helper).
- [ ] **Step 2-4:** Run (FAIL), implement, run (PASS).
- [ ] **Step 5: Commit** `feat(harness): blender_run on a system Blender, approved like Bash`.

### Task 14: Whole-phase live run and deploy

- [ ] **Step 1:** Full gate in the worktree: `pnpm test`, `pnpm run lint`, `pnpm run typecheck`, `pnpm run build:tasks`, `pnpm exec playwright test harness- --project=chromium` -> all PASS (pre-existing failures named with their output, not hidden).
- [ ] **Step 2: Real session, every tool:** one image, one edit, one sound, one 30 s music loop, one textured 3D model (watch the badge show progress), `quote_asset` before the 3D job, `convert_media` resize, `inspect_media` on the glb, `blender_run` (approval card appears). Cap at $5 and drive past it: the cap card shows spent, cap and next price; "Stop generating" refuses the rest. Answer one card from the phone page. Check the spend file, the badge totals against ugly.bot's billing (`billingUsageGet` or the ugly.bot usage page), and that every file is in the rail with `generated`.
- [ ] **Step 3:** Commit any fixes, push to `origin/main`, deploy ugly-code from the main checkout as in Task 4 Step 7, remove the worktree.
