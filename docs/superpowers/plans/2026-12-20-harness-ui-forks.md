# Harness UI forks Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fork a Claude session from any finished turn into its own git worktree, compare two forks side by side, keep one, and get told when a fork finishes; on desktop, narrow widths and the phone.

**Architecture:** A harness-neutral fork interface (`shared/harness/forks.ts`, `client/harness/forks/forkers.ts`) where a harness only copies the conversation. The harness-index task does everything else (worktrees, fork records in `~/.ugly-code/forks.json`, compare data, keep). The UI calls the index task through `indexClient.ts`; the phone reaches the same methods through the relay.

**Tech Stack:** TypeScript ESM, React 19, ugly-app (native tasks, router, client components), @anthropic-ai/claude-agent-sdk 0.3.353, git CLI via `client/studio/agent/finish/gitExec.ts`, zod, vitest, Playwright with a scripted UglyNative.

**Spec:** `docs/superpowers/specs/2026-12-20-harness-ui-forks-design.md` (read it fully; its rulings are binding). Parent: `docs/superpowers/specs/2026-12-19-harness-ui-redesign-design.md`.

## Global Constraints

- Work in `/Users/admin/Documents/GitHub/.worktrees/ugly-code/forks`; guard every `cd` (`cd X || exit 1`); pnpm only; never `git stash`; stage explicit paths only (`git add <paths>`, then `git diff --cached --name-only`).
- Per task: `git fetch origin && git rebase origin/main`, then `git push origin HEAD:main`. Sibling controllers (Codex, Full code editor) push to the same main: resolve conflicts keeping their work.
- Never patch ugly-app / ugly-game; never add `.env`.
- Launch CLIs by absolute path only (`/Users/admin/.local/bin/claude` resolves to `/Users/admin/.local/share/claude/versions/<v>`).
- Copy: no em dashes, short sentences; amber (`v('warn')`) only for "needs you"; fork-finished uses the indigo accent.
- Framework components with `data-id` and `aria-label`; popups via `useRouter().openPopup(..., { mode: 'transient' })`.
- Every task payload crossing a task boundary is zod `safeParse`d; no `as` on external JSON; no `any`.
- Before each commit: `pnpm run typecheck`, `pnpm run lint`, and the task's vitest files pass. Commit bodies end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Forks need a git repo; worktrees live at `~/.ugly-code/forks/<forkId>/`; base ref `refs/ugly-code/<forkId>/fork-base`; summary cap 300 chars; diff cap `MAX_DIFF_CHARS` (2 MiB) from `client/harness/git/changesQueries.ts`; narrow layout below 700 px.

## Review Focus

1. Session cwd is a subfolder of the repo: the fork's cwd must be `<worktree>/<same subpath>`, not the worktree root. (Task 3 test `forkCreate keeps the subfolder`.)
2. Repo with untracked, non-ignored files at the fork point: the worktree must contain them (the base is a snapshot commit, not HEAD). (Task 2 test `worktree has untracked files of the base`.)
3. Keep while a side is running or waiting: refused, nothing written. (Task 3 test `keep refuses while a side is busy`.)
4. A fork's worktree deleted by hand (or a reboot cleaned it): Home and compare must not crash; the fork reopens in the main folder. (Task 3 test `missing worktree falls back to repo cwd`.)
5. Paths with spaces and deleted files in Keep: a file deleted in the kept side is deleted in main; one with spaces is copied. (Task 2 test `keepSide copies spaced paths and deletes removed ones`.)

---

### Task 1: The fork interface and Claude's conversation forker (land first)

**Files:**
- Create: `shared/harness/forks.ts`, `client/harness/forks/forkers.ts`, `client/harness/forks/claudeForker.ts`
- Modify: `client/harness/claude/adapter.ts` (add `lastUuidOfTurn`), `shared/harness/types.ts` (add optional `fork?: SessionFork` to `SessionRow`)
- Test: `tests/unit/harness/forks.test.ts`

**Interfaces:**
- Produces (in `shared/harness/forks.ts`, no SDK imports):
  - `type ForkStatus = 'active' | 'kept' | 'discarded'`
  - `ForkRecordSchema` / `type ForkRecord = { forkId; harness: HarnessKind; sourceSessionId; rootSessionId; sourceTurn: number; repoRoot; sourceCwd; cwd /* fork cwd in its worktree */; worktree; baseCommit; baseIsTurnEnd: boolean; title; createdAt: number; status: ForkStatus; endedAt?: number }`
  - `type SessionFork = { sourceSessionId: string; rootSessionId: string; status: ForkStatus; sourceTitle?: string }`
  - `interface ConversationForker { harness: HarnessKind; fork(req: { sourceSessionId: string; sourceCwd: string; turn: number; title: string; newCwd: string }): Promise<{ sessionId: string }> }`
  - Payload schemas: `ForkCreatePayloadSchema {harness, sessionId, cwd, turn, title, prompt?}`, `ForkListPayloadSchema {rootSessionId?}`, `ForkComparePayloadSchema {a: {sessionId, cwd}, b: {sessionId, cwd}}`, `ForkDiffPayloadSchema` (same as compare), `ForkKeepPayloadSchema {keep: string, other: string, live: string[] /* busy session ids */}`.
  - Result types: `ForkSide = { sessionId; title; cwd; status: ForkStatus | 'source'; summary: string; files: { path: string /* repo-relative */; abs: string; added: number; removed: number; kind: 'added' | 'modified' | 'deleted' }[]; added: number; removed: number; baseNote?: string }`, `ForkCompare = { a: ForkSide; b: ForkSide; baseCommit: string }`, `ForkDiff = { text: string; truncated: boolean }`, `ForkKeepResult = { ok: true; recoveryRef: string; written: string[]; deleted: string[] } | { ok: false; error: string }`.
- Produces (in `client/harness/forks/forkers.ts`): `registerForker(f: ConversationForker): void`, `forkerFor(h: HarnessKind): ConversationForker | undefined`, `canFork(h: HarnessKind): boolean`. The Claude forker is registered by importing `./claudeForker` from the index task (Task 3), not from forkers.ts, so the page bundle never pulls in the SDK.
- Produces (adapter): `lastUuidOfTurn(msgs: SessionMessage[], turn: number): string | null` using the same reducer and `ownTurnCounter` as `itemsFromHistory` (the uuid of the last message whose reduced state has `turn === n`).
- `claudeForker.fork`: turn 0 returns `{ sessionId: crypto.randomUUID() }` (a new session the proxy starts with `resume: false`); else `forkSession(sourceSessionId, { dir: sourceCwd, upToMessageId: lastUuidOfTurn(await getSessionMessages(...), turn), title })`; throws `Turn N not found` when null.

- [ ] **Step 1: Failing tests** in `tests/unit/harness/forks.test.ts`: `lastUuidOfTurn returns the last message of turn 2` (fixture of 3 turns with tool_use/tool_result pairs, assert the uuid of turn 2's final assistant text), `lastUuidOfTurn returns null past the last turn`, `ForkRecordSchema rejects a relative worktree path`, `forkerFor('codex') is undefined until registered` and `registerForker replaces by harness`.
- [ ] **Step 2:** `pnpm vitest run tests/unit/harness/forks.test.ts` fails (module not found).
- [ ] **Step 3:** Implement the files above; add a short header comment in `shared/harness/forks.ts` pointing Codex at `registerForker` and the design doc.
- [ ] **Step 4:** Tests, typecheck, lint pass.
- [ ] **Step 5:** Commit the design doc, this plan and the code ("Add the harness-neutral fork interface"), rebase, push to main immediately (the Codex controller builds on it).

### Task 2: Git side: worktrees, trees, compare stats, keep

**Files:**
- Create: `client/harness/git/forkTrees.ts`
- Test: `tests/unit/harness/forkTrees.test.ts` (real temp git repos, like `turnSnapshots.test.ts`)

**Interfaces:**
- Consumes: `git`, `gitEnv` from `client/studio/agent/finish/gitExec.ts`; `turnEndRef`, `takeTurnSnapshot` internals of `turnSnapshots.ts` (export a `snapshotTree(repo): Promise<string /* tree sha */>` helper from there if needed, reusing its temp-index logic and untracked-size cap).
- Produces:
  - `repoRootOf(cwd: string): Promise<string | null>` (git toplevel; null when not a repo)
  - `forkBase(repo: string, sessionId: string, turn: number): Promise<{ commit: string; isTurnEnd: boolean }>` (turn-end ref commit, else a fresh snapshot commit of the working tree)
  - `addForkWorktree(repo: string, path: string, commit: string, forkId: string): Promise<void>` (`git worktree add --detach`, then `update-ref refs/ugly-code/<forkId>/fork-base <commit>`, then copy `.claude/settings.local.json` if present)
  - `removeForkWorktree(repo: string, path: string): Promise<void>` (`worktree remove --force`, `worktree prune`; no throw when already gone)
  - `treeOf(dir: string): Promise<string>` (working tree incl. untracked non-ignored, as a tree sha)
  - `sideStats(repo: string, base: string, tree: string, root: string): Promise<ForkSide['files']>` (from `diff --numstat -z` and `--name-status -z`; binary counts 0/0)
  - `diffTrees(repo: string, a: string, b: string): Promise<ForkDiff>` (capped with `capDiff`)
  - `keepSide(o: { repo: string; base: string; keepTree: string; otherTree: string; mainDir: string; sessionId: string }): Promise<ForkKeepResult>`: records `mainDir` as a recovery point with the existing recovery helper in `turnSnapshots.ts` (kind `'restore'`), then for every path changed base→keepTree or base→otherTree writes keepTree's blob (mode kept) into mainDir or deletes it when absent there.

- [ ] **Step 1: Failing tests:** `forkBase uses the turn-end ref`, `forkBase snapshots now without one (isTurnEnd false)`, `worktree has untracked files of the base`, `addForkWorktree leaves git status of the repo clean` (assert `git status --porcelain` empty before and after in the main repo), `sideStats counts added modified deleted`, `diffTrees shows b's change against a`, `keepSide copies spaced paths and deletes removed ones`, `keepSide records a recovery point that restores the replaced files`, `removeForkWorktree twice does not throw`.
- [ ] **Step 2:** Run, see failures.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Tests, typecheck, lint pass.
- [ ] **Step 5:** Commit ("Add fork worktrees, compare trees and keep"), rebase, push.

### Task 3: Fork records and index task methods

**Files:**
- Create: `client/harness/forks/forkStore.ts` (read/write `~/.ugly-code/forks.json`, atomic like `client/harness/index/favorites.ts`), `client/harness/forks/forkService.ts` (create/list/compare/diff/keep, pure over injected deps)
- Modify: `client/harness/index/harness-index-task.ts` (methods `forkCreate`, `forkList`, `forkCompare`, `forkDiff`, `forkKeep`; import `../forks/claudeForker` to register it), `client/harness/index/sessionIndex.ts` (`listSessionRows` sets `row.fork` and, for `active` forks whose worktree exists, `row.cwd = record.cwd`), `client/harness/index/indexClient.ts` (`createFork`, `listForks`, `compareForks`, `diffForks`, `keepFork` wrappers, results zod-parsed)
- Test: `tests/unit/harness/forkService.test.ts`

**Interfaces:**
- Consumes: Task 1 types and `forkerFor`; Task 2 functions.
- Produces (indexClient): `createFork(p: ForkCreatePayload): Promise<{ ok: true; record: ForkRecord } | { ok: false; error: string }>`, `listForks(rootSessionId?: string): Promise<ForkRecord[]>`, `compareForks(p): Promise<ForkCompare | { error: string }>`, `diffForks(p): Promise<ForkDiff | { error: string }>`, `keepFork(p): Promise<ForkKeepResult>`.
- `forkCreate`: root = source's own record's `rootSessionId` or the source id; worktree `~/.ugly-code/forks/<forkId>`, created at a temp path then the record written with the real forkId (the forker returns the id, so create the worktree under a random id first and keep that path in the record); `cwd = worktree + relative(repoRoot, sourceCwd)`. On forker failure the worktree is removed. Returns the record; `prompt` is not sent here (the page sends it, ruling 8).
- `forkKeep`: refuses with `Wait for both to finish` when `keep` or `other` is in `live`; stops the fork proxies with `native.task.stop(proxyTaskId(harness, id))` (ignore not-running), runs `keepSide` into the repo root, removes the worktrees of both sides that are forks, marks `kept` / `discarded` with `endedAt`.
- Compare side summary: last assistant text after the fork point (`getSessionMessages`, skip the first `sourceTurn` turns), 300 chars; the source side's status is `'source'`; a side whose worktree is gone uses the repo root.

- [ ] **Step 1: Failing tests** (fake deps, real temp repo where git is involved): `forkCreate keeps the subfolder`, `forkCreate removes the worktree when the forker throws`, `forkCreate refuses outside a git repo with "Forks need a git repo"`, `keep refuses while a side is busy`, `keep marks kept and discarded and removes worktrees`, `missing worktree falls back to repo cwd` (listSessionRows), `forkStore survives a corrupt file` (starts empty, logs).
- [ ] **Step 2:** Run, see failures.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Tests, typecheck, lint pass; `pnpm run build:tasks` succeeds (the index task bundle now includes the SDK's forkSession).
- [ ] **Step 5:** Commit ("Create, compare and keep forks in the index task"), rebase, push.

### Task 4: Fork from the session page

**Files:**
- Create: `client/harness/ui/ForkPopup.tsx`, `client/harness/ui/ForksPill.tsx`, `client/harness/ui/useForks.ts`
- Modify: `TurnEndRow.tsx` (a "Fork" ghost button, `data-id="fork-turn-<n>"`, only when `onFork` is given), `QuestionCards.tsx` `PlanCard` (a "Fork" button, `data-id="plan-fork"`), `SessionMenu.tsx` ("Fork from the last turn"), `SessionHeader.tsx` (renders `ForksPill`), `SessionPage.tsx` (wires them; `canFork(harness)`; hides Fork on the running turn; after create, navigates to `s/<forkId>?cwd=<record.cwd>` and, when the popup had text, sends it once the proxy attaches, via the existing pending-send path or `prefill` + send)
- Test: `tests/e2e/harness-forks.spec.ts` (scripted UglyNative, as in `harness-subagents.spec.ts`)

**Interfaces:**
- Consumes: Task 3 indexClient wrappers; `liveProxyStatuses()` for statuses.
- `ForkPopup({ turn, defaultText, onFork(text: string, title: string): Promise<void> })`: heading "Fork from turn N" (turn 0: "Fork from the start"), textarea "What should the fork try?", primary "Fork", shows the error inline. Title defaults to `<source title> (fork)`.
- `ForksPill({ forks: ForkRecord[]; live: LiveStatus[]; unseenDone: Set<string>; onOpen(id); onCompare(a, b) })`: hidden with no forks; text "1 fork" / "N forks"; a dot (accent) when any fork finished unseen; list rows with status dot, title, "Open"; "Compare" picks the source and that fork.
- Plan card Fork opens the popup with `turn = planTurn - 1` and `defaultText` = that turn's user prompt (ruling 5).

- [ ] **Step 1: Failing e2e** at 1280 px and 390 px: `fork button on a finished turn opens the popup and creates a fork` (scripted index `forkCreate` returns a record; assert navigation to the fork's session URL with its cwd and that the first message was sent), `no fork button on the running turn`, `plan card Fork prefills the plan prompt`, `forks pill lists forks and opens compare`, `fork disabled outside a git repo shows the reason`. Run `expectClean` on each.
- [ ] **Step 2:** Run `pnpm exec playwright test tests/e2e/harness-forks.spec.ts`, see failures.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** e2e, existing `harness-session.spec.ts` and `harness-review.spec.ts`, typecheck, lint pass.
- [ ] **Step 5:** Commit ("Fork a session from a turn or a plan"), rebase, push.

### Task 4b: Keep a fork in its own folder (design ruling 18)

**Files:**
- Create: `client/harness/forks/forkGuard.ts` (pure: `forkPromptNote(rec: ForkRecord): string`, `guardEditPath(rec: ForkRecord, toolName: string, input: Record<string, unknown>): { block: false } | { block: true; reason: string }`)
- Modify: `client/harness/proxy/harness-proxy-task.ts` (at start, read the session's record from `~/.ugly-code/forks.json` with `readForks`; when it is an `active` fork whose worktree exists, merge the note into the `systemPrompt.append` (keep the asset tools' append, joined by a blank line) and add a `hooks.PreToolUse` entry with matcher `Write|Edit|MultiEdit|NotebookEdit` that calls `guardEditPath`), `client/harness/proxy/SessionProxy.ts` only if `ExtraQueryOptions` needs `hooks` added to its pick list
- Test: `tests/unit/harness/forkGuard.test.ts`, extend `tests/unit/harness/SessionProxy.test.ts` if the options merge lives there

**Interfaces:**
- Consumes: `ForkRecord`, `readForks` (Task 3 store).
- `guardEditPath`: reads `file_path` (Write/Edit/MultiEdit) or `notebook_path` (NotebookEdit); blocks when the realpath-normalised target is inside `rec.repoRoot` and not inside `rec.worktree`; reason: `This session is a fork. Edit <same relative path under the worktree> instead.` Relative paths and paths elsewhere pass.

- [ ] **Step 1: Failing tests:** `blocks an edit in the main checkout and names the worktree path`, `allows an edit inside the worktree`, `allows a path outside the repo`, `reads notebook_path for NotebookEdit`, `note names the fork cwd and the repo root`, and a proxy-options test `fork proxy appends the note after the asset prompt and adds the hook`.
- [ ] **Step 2:** Run, see failures.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Tests, typecheck, lint, `pnpm run build:tasks` pass.
- [ ] **Step 5:** Commit ("Keep a fork's edits in its own folder"), rebase, push.

### Task 5: The compare page

**Files:**
- Create: `client/harness/ui/ComparePage.tsx`, `client/harness/ui/compareModel.ts`, `client/pages/ComparePage.tsx`
- Modify: `shared/pages.ts` (`'compare/:a/:b': definePage<{ a: string; b: string; acwd?: string; bcwd?: string }>({ auth: false })`, placed before `':computerId/:sessionId'`), `client/allPages.ts`
- Test: `tests/unit/harness/compareModel.test.ts`, extend `tests/e2e/harness-forks.spec.ts`

**Interfaces:**
- Consumes: `compareForks`, `diffForks`, `keepFork`, `listForks`; `FilePreview` / `FileLink` for asset previews (images, markdown, HTML, video via their existing renderers, absolute paths); the existing diff renderer used by `ChangesView.tsx` (via `diffModel.ts`) for "Diff A against B"; `openUndoConfirm`-style confirm via `ConfirmPopup.tsx`.
- `compareModel.ts`: `keepBlockedReason(a: LiveStatus | undefined, b: LiveStatus | undefined): string | null` ("Wait for both to finish"), `statsLine(side: ForkSide): string` ("4 files, +120 -8 since the fork point"), `previewable(files): ForkSide['files']` (assets first: image, video, markdown, html, pdf by extension, max 12).
- Layout: two columns at >= 700 px; below, a `TabPicker` "A | B" and a sticky bottom bar (safe-area padded) with "Diff A against B", "Keep A", "Keep B". Each column: title ("A" / "B" label + session title), status dot, "Open", summary, stats line, base note when `baseNote` is set, previews grid, then the remaining file list.
- Keep confirm: "Keep A? The main folder gets A's version of N files. B's worktree is removed. You can restore from Undo history." Buttons "Keep A" / "Cancel". After success: toast-free, navigate to the kept session in the repo folder.

- [ ] **Step 1: Failing unit tests** for the three model functions; **failing e2e**: `compare shows both sides with stats and previews` (desktop), `phone width switches A and B and keeps the action bar visible` (390x844, `expectClean` with no overlaps / safe-area violations), `diff A against B opens the diff`, `keep is disabled while a side works`, `keep A confirms and calls forkKeep then opens A`.
- [ ] **Step 2:** Run, see failures.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** All pass, typecheck, lint.
- [ ] **Step 5:** Commit ("Compare two forks and keep one"), rebase, push.

### Task 6: Fork-finished notifications

**Files:**
- Modify: `client/harness/ui/homeModel.ts` (inbox gains `forkDone: SessionRow[]`: rows with `fork.status === 'active'` that are `isNew` and idle), `HomePage.tsx` (rows under "Waiting on you" with text "Fork finished", accent colour, `data-id="inbox-fork-<id>"`, click opens compare of the fork against its source), `client/harness/remote/notifyPolicy.ts` (add `decideForkDone(now, live: (LivePresence & { forkOf?: string; lastTurnEndedAt?: number; state: string })[]): string[]`, once per `lastTurnEndedAt`, same grace/cooldown, skipped when looking now), `client/harness/remote/remoteHost.ts` (calls it and posts the push with `kind: 'fork_done'`), `shared/harness/remote.ts` and `server/remoteRelay.ts` (push request carries `kind?: 'needs_you' | 'fork_done'`; `fork_done` title "A fork finished", body "Open it to compare.", no session content)
- Test: `tests/unit/harness/notifyPolicy.test.ts` (extend), `tests/unit/harness/homeModel` cases (new file `tests/unit/harness/forkInbox.test.ts`), relay unit test next to the existing relay tests, extend `tests/e2e/harness-home.spec.ts`

**Interfaces:**
- Consumes: `SessionRow.fork` (Task 1/3), `sessionMarks.isNew`, `listForks`.
- The remote host needs `forkOf` for live sessions: it gets fork records from the index task's store directly (same process).

- [ ] **Step 1: Failing tests:** `fork done pushes once per turn end`, `fork done does not push while looking`, `needs-you push is unchanged`, `inbox lists a finished unseen fork in accent, not amber`, `relay fork_done push carries no session text`, e2e `home shows Fork finished and opens compare`.
- [ ] **Step 2:** Run, see failures.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Pass, typecheck, lint.
- [ ] **Step 5:** Commit ("Tell the user when a fork finishes"), rebase, push.

### Task 7: Forks on the phone

**Files:**
- Modify: `client/harness/remote/remoteHost.ts` (session methods `forkList`, `forkCreate`, `forkCompare`, `forkDiff`, `forkKeep` forwarded to the index service; the host resolves cwd from the session as for `@ai` methods), `shared/harness/remote.ts` (method names and result schemas), `client/harness/remote/RemoteSessionPage.tsx` (Fork on turn rows using `ForkPopup`; forks pill; a compare view), `client/harness/remote/RemoteHomePage.tsx` ("Fork of" line, "Fork finished" inbox), create `client/harness/remote/phoneForksApi.ts` (same shape as the desktop wrappers so `ComparePage` content can be shared: extract the body of `ComparePage` into `CompareView({ api, a, b, onOpen })` and use it in both)
- Test: `tests/unit/harness/phoneForksApi.test.ts`, extend `tests/e2e/remote-phone.spec.ts`

**Interfaces:**
- `ForksApi = { list(root): Promise<ForkRecord[]>; create(p): ...; compare(p): ...; diff(p): ...; keep(p): ... }` with a desktop implementation over indexClient and a phone one over `PageRelay`.
- Asset previews on the phone: file list rows that open the existing `PhoneFileView` (ruling 16).

- [ ] **Step 1: Failing tests:** unit `phone forks api parses compare and refuses bad replies`; e2e at 390x844 `phone forks a turn`, `phone compares and keeps`, `phone home shows Fork finished`, with `expectClean`.
- [ ] **Step 2:** Run, see failures.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Pass, plus the whole `remote-phone.spec.ts`, typecheck, lint.
- [ ] **Step 5:** Commit ("Fork and compare from the phone"), rebase, push.

### Task 8 (controller): real fork, review, deploy

- [ ] Run a real fork end to end in a scratch repo with the real CLI through `forkService` (create from turn 1, send a turn in the fork, compare, keep), then delete the transcripts it made under `~/.claude/projects/<scratch slug>`.
- [ ] Whole-branch review; fix findings.
- [ ] Full `pnpm test`, the harness e2e specs, typecheck, lint.
- [ ] Deploy from the main checkout under the deploy lock; verify the build id; commit and push the deploy record.
