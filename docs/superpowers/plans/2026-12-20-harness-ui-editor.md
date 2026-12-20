# Harness UI full code editor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Code tab edits every normal dev file with LSP features (completion, hover, signature help, definition, references, rename, diagnostics) and shows media files in viewers, code-split, desktop full and phone read-only.

**Architecture:** CodeMirror 6 + `@codemirror/lsp-client` on the page; a new singleton Studio host task `harness-lsp` installs language servers from the npm registry (own installer, no npm) into `~/.ugly-code/lsp`, spawns them per (server, root), and pipes JSON-RPC between `task.call('send')` and the task event `lsp`.

**Tech Stack:** TypeScript, React, CodeMirror 6, `@codemirror/lsp-client@^6.3.2`, `@codemirror/language-data`, `semver`, `tar@^7`, ugly-app native tasks (`defineTask`, `native.task.ensure/call/listen`), vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-20-harness-ui-editor-design.md` (rulings 1-18 are binding).

## Global Constraints

- Read the workspace `AGENTS.md` and `ugly-code/AGENTS.md`. pnpm only. Never patch ugly-app. Never three.js.
- Work in your task's git worktree (given in the dispatch). Guard every `cd` (`cd X || exit 1`). Never `git stash`. Stage explicit paths only; check `git diff --cached --name-only` before committing. Ship each task: `git fetch origin && git rebase origin/main && git push origin HEAD:main`. Sibling controllers push to the same main; on conflict keep both sides' work.
- Copy: no em dashes, short sentences, amber only for needs-you (nothing in this plan is needs-you).
- Tests never write into the real HOME: every install/pool test uses `mkdtemp` folders and passes them as `lspHome`.
- Client code: no `process.env`; no `as` on external JSON (zod `safeParse`, log with `console.error` on failure); framework components with `data-id` and `aria-label` for interactive UI.
- Task-side code (`client/harness/lsp/*` except the page files listed) may use `node:` builtins; page code may not.
- Before finishing a task run: `pnpm run typecheck`, `pnpm exec vitest run <your tests>`, `pnpm run lint`. Prettier: `pnpm exec prettier --write <your files>` only.
- Commit messages: imperative subject, body says why, end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Shared contract (Task 1 creates it; every later task uses these exact names)

`shared/harness/lspSchemas.ts`:
```ts
export const LSP_TASK_ID = 'harness-lsp';
export const LspServerIdSchema = z.enum(['typescript','pyright','css','html','json','csharp','gopls','rust-analyzer','clangd','sourcekit']);
export const LspStateSchema = z.enum(['installing','starting','ready','stopped','error','unavailable']);
export const LspOpenRequestSchema = z.object({ serverId: LspServerIdSchema, root: z.string(), fresh: z.boolean().optional() });
export const LspOpenReplySchema = z.object({ key: z.string(), state: LspStateSchema, detail: z.string().optional() });
export const LspSendRequestSchema = z.object({ key: z.string(), message: z.string() });
export const LspOkReplySchema = z.object({ ok: z.boolean(), error: z.string().optional() });
export const LspMessageEventSchema = z.object({ key: z.string(), message: z.string() });          // task event 'lsp'
export const LspStatusEventSchema = z.object({ key: z.string(), serverId: LspServerIdSchema, state: LspStateSchema, detail: z.string().optional() }); // task event 'status'
export const LspStatusReplySchema = z.object({ servers: z.array(LspStatusEventSchema), home: z.string() });
```
Key format: `${serverId}:${root}`.

## Waves

- Wave A (parallel, two worktrees): backend stream Task 1 -> 2 -> 3 (`editor-be`), UI stream Task 4 -> 5 -> 6 (`editor-ui`).
- Wave B: Task 7 (needs 3 and 4), then Task 8 (e2e), then Task 9 (docs + deploy, controller).

## Review Focus

1. A project with its own `node_modules/typescript`: the server must use the project's TS (typescript-language-server does this by default); the fallback `typescript@^5` only when the project has none. Task 3 real-install test opens a temp project without TS; Task 8 e2e uses one without TS too.
2. A page reload while a server runs: the new page's `initialize` must not hit a server that is already initialized. `open {fresh: true}` restarts it. Task 3 pool test `fresh restarts an initialized server`.
3. A server that crashes on start (bad install, missing dotnet): the chip says stopped with Retry, the editor still edits and saves. Task 3 test `crash loop stops after 3 restarts in 5 minutes`, Task 7 unit test of the chip text.
4. Messages split across stdout chunks, or several in one chunk, with multi-byte UTF-8 in the body: Content-Length counts bytes. Task 1 framing tests.
5. Go to definition into a file outside the session folder (`node_modules`, TS lib): opens read-only, no Save. Task 7 test `definition outside the folder opens read-only`.

---

### Task 1: Contract, catalog, root finding, framing

**Files:**
- Create: `shared/harness/lspSchemas.ts` (the block above, verbatim)
- Create: `client/harness/lsp/catalog.ts` (pure; used by page and task)
- Create: `client/harness/lsp/framing.ts` (pure; task side)
- Test: `tests/unit/harness/lsp/catalog.test.ts`, `tests/unit/harness/lsp/framing.test.ts`

**Interfaces (produces):**
- `serverForPath(path: string): LspServerId | null` (by extension, case-insensitive: ts tsx js jsx mjs cjs mts cts -> typescript; py pyi -> pyright; css scss less -> css; html htm -> html; json jsonc -> json; cs -> csharp; go -> gopls; rs -> rust-analyzer; c cc cpp cxx h hh hpp -> clangd; swift -> sourcekit).
- `languageIdForPath(path: string): string` (LSP languageId: typescript, typescriptreact, javascript, javascriptreact, python, css, scss, less, html, json, jsonc, csharp, go, rust, c, cpp, swift; `''` otherwise).
- `SERVER_LABEL: Record<LspServerId, string>` (TypeScript, Python, CSS, HTML, JSON, C#, Go, Rust, C/C++, Swift).
- `ROOT_MARKERS: Record<LspServerId, string[]>` (typescript: tsconfig.json, jsconfig.json, package.json; pyright: pyrightconfig.json, pyproject.toml, setup.py, setup.cfg; csharp: `*.csproj`, `*.sln`; gopls: go.mod; rust-analyzer: Cargo.toml; clangd: compile_commands.json, CMakeLists.txt; css/html/json/sourcekit: none). `.git` counts for every server.
- `findRoot(io: { readdir(p: string): Promise<string[]> }, filePath: string, sessionRoot: string, serverId: LspServerId): Promise<string>`: walk up from the file's folder; first folder holding a marker (glob `*.ext` matches by suffix) wins; never above `sessionRoot`; default `sessionRoot`. Normalise trailing slashes; works with `\` paths too.
- `fileUri(path: string): string` and `uriToPath(uri: string): string` (percent-encoding; Windows `C:\a b` -> `file:///C:/a%20b`).
- `encodeMessage(json: string): Uint8Array` (header `Content-Length: <utf8 bytes>\r\n\r\n` + body).
- `class MessageReader { push(chunk: Uint8Array): string[] }` (byte-accurate, buffers partial headers and bodies, ignores other headers like Content-Type).

- [ ] **Step 1: Write failing tests.** catalog: `serverForPath('/a/B.TSX') === 'typescript'`, `'/a/x.rb' -> null`, `languageIdForPath('/a/x.tsx') === 'typescriptreact'`; `findRoot` with a fake io: file `/s/pkg/src/a.ts`, `/s/pkg/package.json` exists -> `/s/pkg`; marker above the session root ignored -> `/s`; `*.csproj` match; `fileUri('/a b/c.ts') === 'file:///a%20b/c.ts'` and round-trip; Windows path round-trip. framing: two messages in one chunk -> 2 strings; one message split at every byte offset -> same string; body with `é` and an emoji -> correct; header with `Content-Type` also present.
- [ ] **Step 2:** `pnpm exec vitest run tests/unit/harness/lsp` -> FAIL (modules missing).
- [ ] **Step 3:** Implement the three files.
- [ ] **Step 4:** Same command -> PASS. `pnpm run typecheck` clean.
- [ ] **Step 5:** Commit `Add the LSP contract, catalog and message framing`, push to main.

### Task 2: Registry installer (no npm)

**Files:**
- Modify: `package.json` + `pnpm-lock.yaml` (add `semver`, `tar@^7`, dev `@types/semver`)
- Create: `client/harness/lsp/registryInstall.ts`, `client/harness/lsp/servers.ts`
- Test: `tests/unit/harness/lsp/registryInstall.test.ts`, `tests/unit/harness/lsp/servers.test.ts`

**Interfaces (produces):**
- `interface RegistryDeps { fetchJson(url: string): Promise<unknown>; fetchBytes(url: string): Promise<Uint8Array>; registry?: string /* default https://registry.npmjs.org */ }`
- `resolveTree(roots: { name: string; range: string }[], deps: RegistryDeps): Promise<PlannedPackage[]>` where `PlannedPackage = { name: string; version: string; tarball: string; integrity: string; dir: string /* relative, e.g. node_modules/a/node_modules/b */ }`. Hoist to top-level `node_modules/<name>` unless a different version is already there, then nest under the dependent. Skip `optionalDependencies` and `peerDependencies`. Packuments parsed with zod (`versions`, `dist.tarball`, `dist.integrity`, `dependencies`). Range picks `semver.maxSatisfying` over non-prerelease versions.
- `installTree(plan: PlannedPackage[], target: string, deps: RegistryDeps): Promise<void>`: download each tarball, verify sha512 integrity (reject on mismatch), extract with `tar` stripping the first path component into `<tmp>/<dir>`, then `rename(<tmp>, target)`; on any failure remove `<tmp>`. Never run scripts. Writes `<target>/.installed.json` `{ packages, at }` last before the rename.
- `servers.ts`:
  - `NPM_SERVERS: Partial<Record<LspServerId, { packages: { name: string; range: string }[]; entry: string /* relative to version dir */; args: string[] }>>`: typescript `[{typescript-language-server, ^<current major>}, {typescript, ^5}]`, entry `node_modules/typescript-language-server/lib/cli.mjs`, args `['--stdio']`; pyright `[{pyright, ^1.1}]` entry `node_modules/pyright/langserver.index.js` args `['--stdio']`; css/html/json `[{vscode-langservers-extracted, ^4}]` entries `node_modules/vscode-langservers-extracted/bin/vscode-<css|html|json>-language-server` args `['--stdio']`. (Check the current majors with `npm view` when you write this and record them in a comment.)
  - `PATH_SERVERS: Partial<Record<LspServerId, { exe: string; args: string[] }>>`: gopls `[]`, rust-analyzer `[]`, clangd `[]`, sourcekit `sourcekit-lsp` `[]`.
  - `interface ServerLaunch { command: string; args: string[]; env: Record<string, string> }`
  - `interface InstallIo { home: string; now(): number; registry: RegistryDeps; which(exe: string): Promise<string | null>; run(cmd: string, args: string[]): Promise<{ code: number; stderr: string }>; execPath: string; platform: NodeJS.Platform }`
  - `ensureServer(id: LspServerId, io: InstallIo, onState: (s: 'installing') => void): Promise<ServerLaunch | { unavailable: string }>`: npm servers: newest complete version dir under `<home>/.ugly-code/lsp/<id>/` (skip `*.tmp`), else resolve+install `<version of first package>`; launch = `{ command: io.execPath, args: [<abs entry>, ...args], env: { ELECTRON_RUN_AS_NODE: '1' } }`. csharp: `which('dotnet')` absolute, else `{ unavailable: 'C# needs the .NET SDK.' }`; install with `run(dotnet, ['tool','install','csharp-ls','--tool-path', <dir>])`; launch the absolute `csharp-ls` (`.exe` on win32). PATH servers: `which(exe)` absolute, else `{ unavailable: 'No <Label> language server found.' }`.
  - `maybeUpdate(id: LspServerId, io: InstallIo): Promise<'none' | 'updated' | 'failed'>`: at most once per 24 h per server (stamp `<home>/.ugly-code/lsp/<id>/.checked`); installs a newer version side by side; deletes version dirs older than the newest two.
  - `which` default implementation (exported `whichAbsolute(exe, env, platform, exists)`) scans PATH with PATHEXT on win32; returns absolute paths only.

- [ ] **Step 1: Write failing tests** (fake registry in-memory, tarballs built in-test with `tar.create` into a buffer, integrity computed in-test; temp HOME via `mkdtemp`): resolves a 3-package tree with one version conflict -> nested dir; integrity mismatch -> throws and leaves no `<target>` nor `.tmp`; install produces `node_modules/a/package.json`; optional dependency skipped; `ensureServer('typescript')` installs once then reuses (registry fetch count unchanged on second call); `ensureServer('csharp')` with `which` -> null returns the .NET message; `maybeUpdate` within 24 h returns `'none'` without fetching; newer version installed side by side and the third-oldest removed; `whichAbsolute('node', {PATH:'/x:/y'}, 'linux', p => p==='/y/node') === '/y/node'`; win32 PATHEXT finds `C:\\t\\gopls.EXE`.
- [ ] **Step 2:** Run -> FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run -> PASS. Also run once by hand (not in CI) a real install into a temp HOME to prove the pins: `node --import tsx -e "..."` calling `ensureServer('typescript', realIo)` then spawning `<execPath> <entry> --version`; record the result in the commit body.
- [ ] **Step 5:** Commit `Install language servers from the npm registry without npm`, push.

### Task 3: Server pool, `harness-lsp` task, page transport

**Files:**
- Create: `client/harness/lsp/pool.ts` (task side), `client/harness/lsp/harness-lsp-task.ts` (task entry), `client/harness/lsp/lspTaskClient.ts` (page side)
- Modify: `.uglyapp` (`tasks["harness-lsp"] = "client/harness/lsp/harness-lsp-task.ts"`)
- Test: `tests/unit/harness/lsp/pool.test.ts` (uses a fake server script written to a temp dir and run with `process.execPath`), `tests/unit/harness/lsp/lspTaskClient.test.ts`

**Interfaces:**
- Consumes: Task 1 contract, framing; Task 2 `ensureServer`, `maybeUpdate`, `ServerLaunch`, `InstallIo`.
- Produces (task): `class LspPool { constructor(deps: PoolDeps); open(req: LspOpenRequest): Promise<LspOpenReply>; send(key: string, message: string): { ok: boolean; error?: string }; close(key: string): void; status(): LspStatusEvent[]; dispose(): void }`, `interface PoolDeps { ensure(id: LspServerId): Promise<ServerLaunch | { unavailable: string }>; spawn(l: ServerLaunch, cwd: string): ChildLike; emit(event: 'lsp' | 'status', data: unknown): void; now(): number; idleMs?: number /* 600_000 */; maxServers?: number /* 6 */ }`, `ChildLike = { stdin: { write(b: Uint8Array): void }, onStdout(cb: (b: Uint8Array) => void): void, onExit(cb: (code: number | null) => void): void, kill(): void }`.
  - `open` while installing returns `{state:'installing'}` immediately and emits `status` as it progresses; a second `open` for the same key reuses. `fresh: true` on a running server kills and respawns it.
  - Server-to-client requests answered by the pool (and NOT forwarded): `workspace/configuration` -> `params.items.map(() => null)`, `window/workDoneProgress/create` -> null, `client/registerCapability` / `client/unregisterCapability` -> null. Everything else forwarded as event `lsp`.
  - Idle: no `send` for `idleMs` -> stop (`status stopped`). Over `maxServers`: stop the least recently used. Crash: `status error`; `open` restarts; 3 crashes within 5 minutes -> `error` with detail `Stopped after 3 crashes.` until `open {fresh:true}`.
- Produces (task entry): `defineTask({ onCall: { open, send, close, status } })`, payloads zod-parsed with the contract; `lspHome` from task params (default `os.homedir()`); runs `maybeUpdate` for a server after it reaches `ready`, never blocking.
- Produces (page): `ensureLspTask(): Promise<void>` (like `ensureIndexTask`: `native.task.ensure({ id: LSP_TASK_ID, entry: taskEntryUrl('harness-lsp', buildId), kind: 'harness-lsp' })` + `waitForTaskRunning`); `lspOpen(req: LspOpenRequest): Promise<LspOpenReply>`; `taskTransport(key: string): Transport` (`@codemirror/lsp-client` Transport: `send` -> `native.task.call(LSP_TASK_ID,'send',{key,message})`, `subscribe`/`unsubscribe` over one shared `native.task.listen(LSP_TASK_ID, ...)` filtered by key, parsed with `LspMessageEventSchema`); `onLspStatus(cb: (e: LspStatusEvent) => void): () => void`.

- [ ] **Step 1: Write failing tests.** pool (fake server echoes `initialize` with capabilities, sends a `workspace/configuration` request and a `textDocument/publishDiagnostics` notification): open -> ready, message round trip, configuration answered by the pool and not emitted, diagnostics emitted with the key, second open reuses (one spawn), `fresh restarts an initialized server` (two spawns), idle stop with fake clock, LRU stop at maxServers 2, `crash loop stops after 3 restarts in 5 minutes`, `unavailable` passes through as state with detail. client: transport sends through a fake `native` and delivers only its key's messages; malformed event logged and dropped.
- [ ] **Step 2:** Run -> FAIL.
- [ ] **Step 3:** Implement. Add `@codemirror/lsp-client@^6.3.2` to dependencies here (the page transport types).
- [ ] **Step 4:** Run -> PASS. `pnpm run build:tasks` succeeds and emits a `harness-lsp` bundle; then a real smoke in a temp HOME: a short script that builds `LspPool` with real `ensureServer`, opens `typescript` on a temp project (no TS in it) with `a.ts`/`b.ts`, sends initialize/didOpen/definition, and gets a location in `b.ts`. Record the output in the commit body.
- [ ] **Step 5:** Commit `Run language servers in a harness-lsp task`, push.

### Task 4: Lazy editor and highlighting for every file type

**Files:**
- Create: `client/harness/ui/LazyFileEditor.tsx`
- Modify: `client/studio/components/CodeMirrorFileEditor.tsx`, `client/studio/components/editorLsp.ts` (`languageForPath` callers), `client/harness/ui/CodeView.tsx`, `client/harness/ui/FileEditorPopup.tsx`, `package.json` (add `@codemirror/language-data`, `@codemirror/language`, `@codemirror/autocomplete`, `@codemirror/lint`)
- Test: `tests/unit/harness/lazyEditor.test.ts`, existing `tests/e2e/harness-*.spec.ts` must stay green

**Interfaces:**
- Produces: `LazyFileEditor` = `React.lazy(() => import('../../studio/components/CodeMirrorFileEditor'))` wrapped in `Suspense` with a muted "Loading editor..." line (`data-id="code-editor-loading"`), forwarding the `CmEditorHandle` ref; same props as `CodeMirrorFileEditor`. Neither `CodeView.tsx` nor `FileEditorPopup.tsx` imports `CodeMirrorFileEditor` or any `@codemirror/*` value (type-only imports allowed).
- `CodeMirrorFileEditor` gains prop `extraExtensions?: Extension[]` (reconfigured through a Compartment when it changes) for Task 7, and loads the grammar with `LanguageDescription.matchFilename(languages, basename)` from `@codemirror/language-data` (async, into the existing language Compartment); keep the current hand-picked languages as the fast path for ts/js/py/css/html/md so those stay synchronous.
- Ruling 7: `CodeView` starts in Edit when `canEditFile(readOnly, loaded)`; Read stays as a toggle. Update `tests/e2e` specs that assumed Read first.

- [ ] **Step 1: Write failing test** `lazyEditor.test.ts`: read `CodeView.tsx` and `FileEditorPopup.tsx` source and assert no non-type import from `@codemirror/` or `CodeMirrorFileEditor`; and a unit test that a `.cs`, `.yaml`, `.go`, `.rs` and `Dockerfile` path each match a `LanguageDescription`.
- [ ] **Step 2:** Run -> FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** PASS; `pnpm run build` then `ls dist/client/assets | grep -i session` and `grep -l "cm-editor" <the SessionPage chunk>` prints nothing (CodeMirror is in its own chunk). Run `pnpm exec playwright test harness-session harness-files harness-ai-tray` green.
- [ ] **Step 5:** Commit `Load the code editor on demand and highlight every file type`, push.

### Task 5: Media viewers in the Code tab

**Files:**
- Create: `client/harness/ui/MediaViewer.tsx`, `client/harness/native/mediaKind.ts`
- Modify: `client/harness/ui/CodeView.tsx`, `client/harness/native/loadPreview.ts` (add `bmp`, `ico` mimes), `client/harness/assets/sessionAssets.ts` only if `assetKind` lacks these extensions
- Test: `tests/unit/harness/mediaKind.test.ts`, add a case to `tests/e2e/harness-files.spec.ts` or a new `tests/e2e/harness-media.spec.ts`

**Interfaces:**
- `mediaKindForPath(path: string): { kind: 'image' | 'video' | 'audio'; mime: string } | null` (image: png jpg jpeg gif webp bmp ico avif svg; video: mp4 webm mov m4v; audio: mp3 wav ogg m4a flac aac).
- `MEDIA_CAP_BYTES = { image: 20 * 1024 * 1024, audio: 20 * 1024 * 1024, video: 100 * 1024 * 1024 }`.
- `MediaViewer({ path, kind, mime, local }: {...})`: local -> stat, refuse over cap with "It is over N MB." + "Open in Studio" (`openInStudioTab`), else `readFileBytes` -> Blob -> object URL (revoked on unmount/path change); renders `<img data-id="code-media-image">` (contain, checkerboard background for transparency), `<video controls data-id="code-media-video">`, `<audio controls data-id="code-media-audio">`. Not local (phone) -> "Open this file on your computer." (`data-id="code-media-remote"`).
- CodeView: when `mediaKindForPath(selected)` is non-null it renders `MediaViewer` instead of reading text; for svg a Preview/Source pair like markdown (Source = the text editor).

- [ ] **Step 1: Failing tests** for `mediaKindForPath` (case-insensitive, svg is image, `.ts` null) and an e2e: open a png, an mp4 and a wav from the tree; each element visible; at width 390 too.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS (unit + e2e).
- [ ] **Step 5:** Commit `Show images, video and audio in the Code tab`, push.

### Task 6: Files changed on disk: Reload or Keep mine

**Files:**
- Modify: `client/harness/ui/CodeView.tsx` (the `code-disk-changed` notice), `client/harness/ui/FileEditorPopup.tsx` (same notice there)
- Test: extend the existing Code tab e2e that covers the disk-change notice (grep `code-disk-changed` in `tests/e2e`)

**Interfaces:** the notice gets two buttons: `data-id="code-disk-reload"` "Reload" (re-read, drop the buffer, clear the flag) and `data-id="code-disk-keep"` "Keep mine" (hide the notice; the save-time overwrite confirm stays). Copy: "This file changed on disk." (no em dash).

- [ ] **Step 1:** Failing e2e: dirty buffer, external write, notice shows; Reload -> buffer equals disk text and `code-dirty` gone; second run: Keep mine -> notice gone, buffer kept, Save asks "This file changed on disk".
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5:** Commit `Let the user reload or keep edits when a file changes on disk`, push.

### Task 7: Wire the language servers into the editor

**Files:**
- Create: `client/harness/lsp/editorLspSession.ts` (page; lazy-imported with the editor), `client/harness/lsp/harnessWorkspace.ts`, `client/harness/lsp/crossFileRename.ts`, `client/harness/ui/LspStatusChip.tsx`
- Modify: `client/harness/ui/CodeView.tsx`, `client/harness/ui/FileEditorPopup.tsx`, `client/studio/components/CodeMirrorFileEditor.tsx` (keymaps: F12 / Mod-click definition, Shift-F12 references, F2 rename; Mod-S save stays)
- Test: `tests/unit/harness/lsp/harnessWorkspace.test.ts`, `tests/unit/harness/lsp/crossFileRename.test.ts`, `tests/unit/harness/lsp/statusChip.test.ts`

**Interfaces:**
- Consumes: Task 3 `ensureLspTask`, `lspOpen`, `taskTransport`, `onLspStatus`; Task 1 `serverForPath`, `languageIdForPath`, `findRoot`, `fileUri`, `uriToPath`; Task 4 `extraExtensions`.
- `useEditorLsp(o: { path: string; sessionRoot: string; enabled: boolean; openPath(path: string, line?: number, col?: number): Promise<EditorView | null>; readFile(path: string): Promise<string | null> }): { extensions: Extension[]; status: { label: string; state: LspState | 'none'; detail?: string; errors: number; warnings: number }; retry(): void; didSave(text: string): void }`. One `LSPClient` per server key per page (module-level map keyed by key is fine: page-local, not per-user server state), created with `rootUri: fileUri(root)`, `workspace: c => new HarnessWorkspace(c, deps)`, extensions = `languageServerExtensions()` minus its rename keymap plus `serverDiagnostics()`; first connect uses `lspOpen({..., fresh: true})` so a reloaded page starts a clean session; later files on the same key reuse it. `enabled` false (phone / remote file source / readOnly view) -> no task calls at all and `state: 'none'`.
- `HarnessWorkspace extends Workspace`: tracks open files; `requestFile(uri)` reads unopened files through `readFile` into a `WorkspaceFile` with `getView: () => null` (so references in other files list); `displayFile(uri)` calls `openPath` (CodeView: same as picking the file in the tree, with the unsaved-changes confirm; resolves the new view once mounted; returns null when cancelled); outside the session folder -> opens read-only (ruling 9).
- `crossFileRename(view, newName, deps: { writeFile(path, text): Promise<void>; confirm(n: number): Promise<boolean> })`: sends `textDocument/rename`; accepts `changes` and `documentChanges` (TextDocumentEdit only); open file -> buffer edit; others -> read, apply edits bottom-up, write via the CodeView save path (containment check) after `confirm(files)` when files > 1. Confirm copy: title "Rename in N files?", body "The other files are saved right away.", button "Rename".
- `LspStatusChip` (`data-id="code-lsp-status"`): label per ruling 17, errors/warnings count (`data-id="code-lsp-problems"`), Retry button (`data-id="code-lsp-retry"`) on error/stopped. Muted colors only.
- CodeView: after a successful save call `didSave(text)`; the remote phone CodeView passes `enabled: false`.

- [ ] **Step 1: Failing tests:** workspace `requestFile` returns a file for an unopened uri via `readFile`; `displayFile` calls `openPath` with the decoded path; rename applies `documentChanges` across two fake files bottom-up and calls confirm with 2; rename with only the open file does not confirm; chip label for `installing` is `Setting up TypeScript...`, for `unavailable` shows the detail, for `error` shows Retry; `definition outside the folder opens read-only` (openPath receives readOnly true for `/other/x.ts` with session `/s`).
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS; existing Code e2e specs green (they run with the canned native; `harness-lsp` calls there must fail quietly to state `none`/`error` without console errors: make the canned mock's unknown task calls reject and check the chip copes).
- [ ] **Step 5:** Commit `Connect the Code tab to language servers`, push.

### Task 8: Real end-to-end editor test at desktop and phone widths

**Files:**
- Create: `tests/e2e/helpers/realLsp.ts`, `tests/e2e/harness-editor.spec.ts`
- Modify: `tests/e2e/helpers/realNative.ts` (route `task.ensure/enum/call/listen` for `harness-lsp` to an in-process `LspPool` with the real `ensureServer`, `lspHome` = a temp dir, events pushed to the page with `page.evaluate`)

**Spec content:**
- Project in `mkdtemp`: `tsconfig.json`, `src/util.ts` (`export function addNumbers(a: number, b: number): number { return a + b; }`), `src/main.ts` (`import { addNumbers } from './util';\n`). No `node_modules/typescript` in it.
- Desktop 1280x800: open `src/main.ts` in the Code tab; wait for `code-lsp-status` to read `TypeScript` (allow 120 s for the first install, `test.setTimeout(180_000)`); click end of file, type `addNu` with `page.keyboard.type`; expect `.cm-tooltip-autocomplete` to contain `addNumbers`; press Enter; buffer contains `addNumbers`; type `(1, 2);` and Mod-S; disk content updated. Then put the cursor in `addNumbers` and press F12: `code-path` becomes `src/util.ts`. Type `const x: string = 1;` in util.ts, expect `.cm-lintRange-error` and `code-lsp-problems` shows 1. Rename `addNumbers` to `sum` with F2 in util.ts, confirm "Rename in 2 files?", both files on disk contain `sum`.
- Phone width 390x844 on the same desktop session page (compact): open `src/main.ts`, type `addNu`, completion shows (LSP works on a narrow desktop window).
- Remote phone (existing `remote-phone.spec.ts` pattern): open a `.ts` file, editor is read-only (`.cm-content[contenteditable=false]`), highlighted (`.cm-line span` with a token class), and no `harness-lsp` call was made (count calls in the mock).
- Every test ends with `expectClean` from `ugly-app/playwright` and no console errors.

- [ ] **Step 1:** Write the spec. **Step 2:** Run `pnpm exec playwright test harness-editor --project=chromium` (start the dev server the way the other harness specs do). Fix real bugs found in the owning code (note them in the commit). **Step 3:** green twice in a row.
- [ ] **Step 4:** Commit `Prove completion, go to definition and rename end to end`, push.

### Task 9 (controller): docs, deploy, verify

- [ ] Update `docs/superpowers/plans/2026-12-19-harness-ui-phase-1-followups.md` "Full code editor" entry to point at this plan and the spec, with status shipped.
- [ ] Full gate in the worktree: `pnpm run typecheck && pnpm run lint && pnpm exec vitest run` (baseline failures compared against origin/main before the wave).
- [ ] Deploy from the main checkout under the deploy lock, verify the served build id, push the deploy record, release the lock.
