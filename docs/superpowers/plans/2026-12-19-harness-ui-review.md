# Harness UI, Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Feedback becomes `@ai` comments written into the files themselves: one step to add one from Code, Changes or the phone, a tray that lists the open ones, a send sheet that puts one exact message in the composer, outcome cards parsed from the agent's reply and checked against the files, plan revision through the plan card, and Review/Undo rows back on reopened turns.

**Architecture:** Everything text-shaped (the matcher, the per-language syntax table, the insert/edit/remove transforms, the message builder, the sent-message and reply parsers, outcome derivation) is pure code in `shared/harness/`, unit tested, and shared by desktop and phone. The `harness-index` task (one per desktop, it already runs git for the views and hosts the phone link) does every scan (`git grep` + origin checks) and every narrow file write (read, check, temp file, atomic rename), and keeps an in-memory record of comments ugly-code itself inserted. The UI talks to it through one `AiCommentsApi` interface: the desktop implementation calls the task, the phone implementation calls new relay methods that the same task answers. Outcomes are derived from the transcript (`snap.items`) plus a fresh scan, so nothing new is stored.

**Tech Stack:** TypeScript, React, zod 4, CodeMirror 6 (`@codemirror/view` gutter, decorations, keymap), git CLI through `client/studio/agent/finish/gitExec.ts` (`git(cwd, args)`), `node:fs/promises` inside the index task, ugly-app (`ugly-app/native`, `ugly-app/client` components, `MdastViewer`), Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-19-harness-ui-review-design.md` (replaces the "Notes (review comments)" section of `docs/superpowers/specs/2026-12-19-harness-ui-redesign-design.md`).

**Not in this plan:** forks and the compare view (own phase); learning mode; comments on images, binaries or plain JSON (they get Ask in chat); Codex plan mode; full phone Code and Changes (unattended-desktop phase; this plan's phone file view and sheets are reused there).

## Verified facts (main at 36cf3d2, 2026-12-19)

- Composer pre-fill is a per-webview bus: `subscribePrefill(sessionId, cb: (text: string) => void)` / `prefillComposer(sessionId, text)` in `client/harness/ui/sessionController.ts`; `Composer.tsx:38` replaces its text. `SessionPage` (`Loaded`, line ~264) holds `pendingPrefill` and fills the composer after switching to Chat.
- `HomePage.startNew` opens `NewSessionPopup({ root, onStart(cwd), onClose })` and pushes `'s/:sessionId'` with `{ sessionId: sessionIdFromNew(), cwd, new: '1' }`. Route params of `'s/:sessionId'`: `sessionId, cwd?, new?, tab?, agent?` (`shared/pages.ts`).
- `PlanCard` (`client/harness/ui/QuestionCards.tsx:351`) has Approve (`plan-approve`) and `Deny…` (`plan-deny`) opening an `Input` (`plan-deny-reason`) with `Send back` (`plan-deny-confirm`); empty text sends `'The user did not approve this plan. Keep planning.'`. The plan renders through `PlanMarkdown` (`MdastViewer`, needs a pixel width).
- `CodeView` (`client/harness/ui/CodeView.tsx`) has the selection bar (`selection-bar`, `selection-input`, `selection-explain`, `selection-ask`), a `save()` that confirms when the disk mtime moved, `hasDirty`, and the `code-disk-changed` notice. `CodeMirrorFileEditor` (`client/studio/components/CodeMirrorFileEditor.tsx`) exposes `CmEditorHandle { revealLine, selectLines }`, a keymap built once (callbacks via `cb.current`), and `onSelectionChange(CmSelection | null)`.
- `ChangesView.tsx`: `FileBody({ file })` renders each `DiffLine { kind, oldNo?, newNo?, text }` with two number columns; `CommitModal({ paths, cwd, onClose, onDone })` says "N files will be committed" and calls `commitFiles(cwd, paths, msg, { exact: true })`; `commitPaths(files)` gives the paths.
- History reload: `SessionProxy.start()` rebuilds items with `itemsFromHistory(msgs, cwd)` (`client/harness/claude/adapter.ts:880`), which never yields `turnEnd` items (transcripts have no result records). `onResult` builds a turn row as `{ kind: 'turnEnd', id: 'turnEnd-<n>', turn, summary: summarize(lastText), paths }` (`summarize` is module-private at `adapter.ts:247`). `listTurnSnapshots(repo, sid)` and `turnChangedPaths(repo, sid, turn)` exist in `client/harness/git/turnSnapshots.ts`; `turnEndRef(sid, n)` is exported, `refExists` is not.
- The index task (`client/harness/index/harness-index-task.ts`) is a `defineTask({ onCall })` with node fs; page calls go through `indexClient.ts` (`ensureIndexTask`, `parseReply(schema, raw, what)`, `native.task.call(INDEX_TASK_ID, method, payload)`). The phone link (`startComputerLink` -> `createRemoteHost`) runs in the same task.
- Relay: `COMPUTER_METHODS = ['list', 'start']`, `SESSION_METHODS = [...]` in `shared/harness/remote.ts`; `RemoteCallInputSchema.method` is `z.enum([...COMPUTER_METHODS, ...SESSION_METHODS])` and the **server** parses it (`shared/api.ts:411` `remoteCall`), so new methods reach phones only after ugly-code's server is deployed. `SendPayloadSchema.text` is capped at 16 000 characters; `MAX_CALL_BYTES = 48 KB`, `MAX_FRAME_BYTES = 90 KB`. Computer calls are dispatched in `createRemoteHost.handleCall` (`remoteHost.ts:305`).
- The phone renders the same `ChatList` and `Composer` (`RemoteSessionPage.tsx:381-391`).
- `git(cwd, args)` never throws and has no timeout; `decodeFile(bytes)` (`client/harness/native/textDecode.ts`) and `resolveInside(path, cwd, realpath)` (`client/harness/native/containment.ts`) take no native calls when given a realpath function. `isInside` / `normalize` live in `shared/harness/paths.ts`.
- Theme: `v('accent')` is indigo `#4F46E5` / `#8B85FF`, `v('accentSoft')` its soft tone; amber is reserved for "needs you".

## Global Constraints

- Phase 1's constraints stay binding (`docs/superpowers/plans/2026-12-19-harness-ui-phase-1.md`): **pnpm only**, framework components with `data-id` and `aria-label`, popups via `router.openPopup(..., { mode: 'transient' })`, `pnpm run lint`, `pnpm run typecheck` and `pnpm test` pass before every commit, work lands on `main` (worktree per the workspace AGENTS.md, deploy only from the main checkout).
- **No em dashes** anywhere (code, copy, commit messages). Light, calm look; **amber only for "needs you"** (session waiting). Status pills use neutral and indigo tones.
- **Never render with three.js. Never patch ugly-app or ugly-game** in node_modules (source change, publish, bump). This plan needs no framework change.
- The marker is **`@ai` only** (decision 8). Comments live **in the files**, in each language's own syntax; **no notes file, nothing under `~/.ugly-code/reviews/`, no per-repo JSON** (decision 9). Git and the files are the only storage.
- **In-memory "inserted by ugly-code" record (user decision 2026-12-19, approved):** the index task remembers, in memory only, each comment it or the Code view inserted (absolute path + normalized body). A comment in that record starts ticked even when it falls inside a turn diff. The record is never written to disk, is lost when the task restarts (then Call 16 applies unchanged), and matches by body, so a comment the agent rewrites loses the mark. This replaces the spec's sentence "there is no local record of who inserted it".
- **Nothing reaches the agent unseen:** sending only fills the composer (append after a blank line when it has text, Call 10); the user presses Send. The message text is exactly the spec's template (Task 4 fixes it verbatim).
- A comment starts ticked only if (uncommitted, or committed by `git config user.email`) **and** not introduced by the agent, **or** it is in the inserted record (Calls 7, 16 + the record). Ticked comments always show in full.
- Inserts must never break a file (Call 2): unknown style asks, `none` style (plain JSON, lockfiles, CSV, binaries, read-only files) offers **Ask in chat** instead (Call 3).
- Every write (desktop and phone) is the index task's narrow operation: real path inside the session folder, not gitignored, under 2 MB, text, `expectLine` / unchanged comment lines checked, temp file in the same directory, mtime re-checked, atomic rename, the file's own line endings kept (Call 15).
- Identity is **absolute path + line** (Call 18); repo-relative paths are display and message only.
- No `any`; zod `safeParse` for every task payload, relay payload and the reply's JSON block. Exact copy: `'The file changed; reload and try again.'`, `'File changed, try again.'`, `'This code is no longer in the file'`, `'Save to include it'`, `'Still in the file'`, `'Comment was removed'`, `'The reply had no summary block; read it above'`, `'Added by the agent'`, `'Written by others'`, `'How do comments start in this file?'`, `'Send for revision'`, `'Quote'`.
- Limits: comment continuation capped at **20 lines**; scan timeout **10 s**, stops past **500** matches; body in the message cut at **300** characters with ` (continues in the file)`; removed-line quote cut at **60** characters; size warning past **40 000** characters; tray refresh every **30 s** while open; phone `file.read` capped at **256 KB**; writes refused over **2 MB**.

## Planner's calls (decided here, check these)

1. **Trailing comments count.** An opener matches at line start or after whitespace (`x(); // @ai why`), never glued to other text, so `"// @ai"` inside a string literal right after a quote does not match. Continuations need the opener at line start.
2. **JSX form rule.** In tsx/jsx the `{/* @ai ... */}` form is used when the target line starts with `</`, or the previous non-blank line ends with `>` but not `=>`. Everything else gets `//` (including a target `<div>` right after `return (`, where `{/* */}` would be a syntax error).
3. **Scan shape.** `git grep -l` finds candidate files with the spec's exact pathspecs; each file (<= 2 MB) is then matched in JS, which gives continuations and block closes correctly. The 10 s timeout covers grep plus origin checks; on timeout the partial result is returned with `timedOut: true`.
4. **"Introduced by the agent"** uses turn diffs (`turn-<n>` to its end point, added lines matched by the comment's first line text) wherever the repo has turn snapshots; the session's assets list (files written by tool calls) is used only for repos with no turn snapshots (folder of repos, non-git), where it is the only signal. Using both everywhere would untick every comment the user left in any file the agent touched.
5. **Code view target for comments in read mode.** The editor inserts programmatically even in read mode (CodeMirror blocks only user input); the comment then follows the normal save path. Locked files (CRLF, BOM, outside the folder) get Ask in chat in the Code view, while the narrow task write (used by Changes, tray and phone) does keep CRLF files as CRLF.
6. **Code view gutter "+"** is a dedicated narrow CodeMirror gutter (marker visible on hover), not a second line-number gutter. **Changes range** is a drag on the "+" column within one file (pointerdown, pointerenter, pointerup); shift-click also extends.
7. **Changes mapping** always locates the target line in the working file by text (first at the diff's `newNo`, then the nearest exact match whose neighbours match the two surrounding diff lines, then the nearest exact match), for every scope; the uncommitted scope simply hits on the first probe. One rule, no "end side equals working tree" query.
8. **Another target session** gets its draft through `sessionStorage` (`ugly-code:draft:<sessionId>`); its `SessionPage` takes it on mount and appends it to the composer. "New session" opens the existing `NewSessionPopup` and stashes the draft under the new id before pushing the route. The phone send sheet targets **this session only** (the phone cannot start new sessions today).
9. **Phone send size.** `SendPayloadSchema.text` max is raised from 16 000 to 40 000 characters; the phone sheet also disables "Put in chat box" when the UTF-8 size passes `MAX_CALL_BYTES - 2048`.
10. **Phone relay methods are computer-level** names with a dot (`aiComments.list` etc., as the spec writes them) and include `sessionId` in the payload; the host resolves the session's cwd from `listSessionRows`. Paging: the host caches the last scan per session for 60 s under a `scanId`; `cursor` indexes into it.
11. **Index task method names:** `aiScan`, `aiInsert`, `aiEdit`, `aiRemove`, `aiNote`, `aiReadFile`.
12. **Where outcome rows render.** With a parsed block: right under the assistant text that carried it (the block itself removed from the markdown). Without one (fallback): above that turn's `TurnEndRow`, once the turn has ended. The `TurnEndRow` line gains the summary ("2 done, 1 needs you").
13. **Plan "Quote"** works on blocks: in revision mode the plan renders as its top-level blocks (`planBlocks`), each tappable; a tapped block shows a `Quote` pill. Selection-based quoting inside one `MdastViewer` is not attempted.
14. **Turn rows after reopen** are added only for turns that have both history items and a `turn-<n>-end` ref; their summary comes from the turn's last assistant text, like a live row.

## Review Focus

1. **A comment inserted into JSX, Vue or a CRLF file breaks it.** A `//` line inside JSX markup or a `<!--` inside a Vue `<script>` is a broken file; a CRLF file must stay CRLF. Owner: Task 2 tests `tsx markup gets the brace form`, `return paren gets a line comment`, `vue script and style sections`; Task 3 test `crlf file keeps crlf`; Task 5 test `insert into a crlf file writes crlf`.
2. **The file moved under the user between scan and write** (the agent is running, Call 6). The insert must refuse with the exact copy, never write at a stale line. Owner: Task 5 tests `expectLine mismatch refuses` and `mtime change between read and rename refuses`.
3. **A planted comment is sent with the user's permissions.** Another author's committed comment, and one in a turn-diff hunk, start unticked; a UI-inserted one mid-turn starts ticked; an agent rewrite of a UI-inserted body loses the mark. Owner: Task 6 tests `another author's committed comment is not mine`, `comment in a turn hunk is byAgent`, `inserted record wins over a turn hunk`, `edited body loses the inserted mark`; Task 9 test `default ticks`.
4. **The reply has no block, bad JSON, missing numbers, or claims done while the comment is still there.** Owner: Task 4 tests `no block`, `malformed json`, `missing numbers fall back per comment`, `done but still present is flagged`; Task 12 e2e both variants.
5. **The user edited the list before sending, or a queued message.** An edited list is a normal message; a queued one anchors on its real send. Owner: Task 4 tests `edited list is not a sent message` and `queued message anchors on its user item, not earlier text`.

---

## Part A: prerequisite

### Task 1: Turn rows after a reopen

**Files:**
- Modify: `client/harness/claude/adapter.ts` (export `turnEndsFromHistory`), `client/harness/proxy/SessionProxy.ts` (`ProxyDeps.historyTurnEnds`, used in `start()`), `client/harness/proxy/harness-proxy-task.ts` (wire the dep), `client/harness/git/turnSnapshots.ts` (export `listTurnEnds`)
- Test: `tests/unit/harness/SessionProxy.test.ts` (new `describe('history turn rows')`), `tests/unit/harness/adapter.test.ts`, `tests/unit/harness/turnSnapshots.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // turnSnapshots.ts
  export function listTurnEnds(repo: string, sessionId: string): Promise<{ turn: number; paths: string[] }[]>; // turns with a turn-<n>-end ref; paths = turnChangedPaths
  // adapter.ts
  export function turnEndsFromHistory(items: ChatItem[], ends: { turn: number; paths: string[] }[]): ChatItem[];
  //   returns items with a turnEnd item (id `turnEnd-<n>`, summary = summarize(last assistant text of turn n), paths)
  //   placed right after the last item of turn n; skips turns with no items or an existing turnEnd
  // SessionProxy ProxyDeps gains (optional so older fakes type):
  historyTurnEnds?(): Promise<{ turn: number; paths: string[] }[]>;
  ```
- `start()` with `resume` calls it after `itemsFromHistory`; a rejection logs `console.warn` and leaves items as they are.

- [ ] **Step 1: Write the failing tests:** adapter `turnEndsFromHistory adds a row after the turn's last item with its summary`; `skips a turn with no items and a turn that already has a row`; turnSnapshots (real git temp repo, like the existing file) `listTurnEnds lists only turns with an end ref, with absolute paths`; SessionProxy `resume adds turn rows from historyTurnEnds and they appear in attach()`; `a failing historyTurnEnds keeps history and warns`.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/adapter.test.ts tests/unit/harness/turnSnapshots.test.ts tests/unit/harness/SessionProxy.test.ts` -> FAIL (`turnEndsFromHistory is not a function`).
- [ ] **Step 3: Implement** as above; wire `historyTurnEnds: () => listTurnEnds(params.cwd, params.sessionId)` in `harness-proxy-task.ts`.
- [ ] **Step 4: Run** the three files, then `pnpm test` and `pnpm run typecheck` -> PASS.
- [ ] **Step 5: Commit** `feat(harness): rebuild turn rows from snapshot refs when a session reopens` (body: why; Review and Undo were missing after every idle stop).

## Part B: the shared text core

### Task 2: `@ai` matcher and the comment syntax table

**Files:**
- Create: `shared/harness/aiComments.ts`
- Test: `tests/unit/harness/aiComments.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const AI_OPENERS = ['//', '#', '--', ';', '%', '/*', '{/*', '<!--'] as const;
  export type AiOpener = (typeof AI_OPENERS)[number];
  export interface AiMatch {
    line: number;          // 1-based line of the opener
    endLine: number;       // last line of the comment (continuations / block close), <= line + 19
    opener: AiOpener;
    body: string;          // text after "@ai" and an optional ":", continuation lines joined with single spaces, closers stripped, trimmed
    rawLines: string[];    // the exact lines line..endLine (no EOL)
  }
  export function findAiComments(text: string): AiMatch[];      // text may be LF or CRLF
  export type CommentStyle =
    | { kind: 'line'; open: '//' | '#' | '--' | ';' | '%' }
    | { kind: 'block'; open: '/*' | '{/*' | '<!--'; close: '*/' | '*/}' | '-->' };
  export function commentStyleFor(path: string, lines: string[], beforeLine: number): CommentStyle | 'none' | 'unknown';
  export function styleFromOpener(o: AiOpener): CommentStyle;   // for the "How do comments start in this file?" pick
  ```
- Match rule (planner's call 1): `(^|\s)(\{\/\*|\/\/|\/\*|<!--|#|--|;|%)\s*@ai(?=[\s:]|$)` (alternation order as written). Continuation: same line-kind opener at line start with no `@ai`, up to 20 lines total; a block runs to its closer, also capped at 20.
- Table (spec "Comment syntax by file type", verbatim): `//` for ts js mjs cjs go rs java kt swift c h cpp cs dart php scss less jsonc json5 and tsconfig*.json, jsconfig.json, `.vscode/*.json`, devcontainer.json; tsx/jsx by planner's call 2; `#` for py rb sh bash zsh yaml yml toml r pl Dockerfile Makefile .gitignore .env.example ini conf; `--` for sql lua hs; `/* */` for css; `<!-- -->` for md mdx html htm xml svg, and vue/svelte outside `<script>` (`//`) and `<style>` (`/* */`) sections, found by the last `<script`/`</script>`/`<style`/`</style>` above `beforeLine`; `;` for clj lisp el asm; `%` for tex erl m. `'none'` for other `.json`, lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `Cargo.lock`, `poetry.lock`), csv, tsv and known binary/image/pdf extensions; `'unknown'` for anything else.

- [ ] **Step 1: Write the failing tests:** `matches each opener` (`// @ai x`, `# @ai: x`, `-- @ai x`, `; @ai x`, `% @ai x`, `/* @ai x */`, `{/* @ai x */}`, `<!-- @ai x -->`, bare `// @ai` with empty body); `does not match @ai-sdk, emails, urls or a quoted string` (`import { x } from '@ai-sdk/openai'`, `foo@ai.dev`, `"@ai"`, `const s = "// @ai x"`); `trailing comment after code matches`; `continuation lines join with spaces and stop at code or a new @ai`; `block comment runs to its close`; `continuation is capped at 20 lines`; `crlf text gives the same matches`; style: `tsx markup gets the brace form` (prev line `<div>`), `return paren gets a line comment` (prev `return (`, target `<div>`), `arrow line is not jsx` (prev ends `=>`), `vue script and style sections`, `tsconfig.app.json is jsonc`, `package.json is none`, `pnpm-lock.yaml is none`, `clock.ts is not a lockfile`, `Dockerfile and Makefile by name`, `.foo is unknown`.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/aiComments.test.ts` -> FAIL (module not found).
- [ ] **Step 3: Implement** `findAiComments`, `commentStyleFor`, `styleFromOpener` in `shared/harness/aiComments.ts` (no imports beyond `./paths` if needed).
- [ ] **Step 4: Run** the file -> PASS; `pnpm run typecheck` -> PASS.
- [ ] **Step 5: Commit** `feat(harness): @ai comment matcher and per-language comment syntax`.

### Task 3: Insert, edit and remove as text transforms

**Files:**
- Create: `shared/harness/aiCommentEdits.ts`
- Test: `tests/unit/harness/aiCommentEdits.test.ts`

**Interfaces:**
- Consumes: Task 2 `CommentStyle`, `AiMatch`, `findAiComments`.
- Produces:
  ```ts
  export function aiCommentLines(style: CommentStyle, indent: string, body: string): string[];
  //   multi-line body -> continuation lines (line kinds) or one block (block kinds);
  //   in block kinds "*/" -> "* /" and "-->" -> "-- >" so the comment cannot close early
  export function aiBody(o: { text: string; rangeLines?: number; removedQuote?: string }): string;
  //   rangeLines > 1 appends ` (next ${rangeLines} lines)`; removedQuote prefixes `(about removed: "<quote cut at 60>") `
  export type EditResult = { ok: true; text: string; lines: string[] } | { ok: false; reason: 'expect' | 'changed' | 'range' };
  export function insertAiComment(file: string, beforeLine: number, expectLine: string, style: CommentStyle, body: string): EditResult;
  //   expectLine must equal the current text of beforeLine (or '' when beforeLine = lines + 1, appending at the end);
  //   copies the target line's leading whitespace; keeps the file's EOL (\r\n if the file has any)
  export function editAiComment(file: string, at: { line: number; rawLines: string[] }, body: string): EditResult;
  export function removeAiComment(file: string, at: { line: number; rawLines: string[] }): EditResult;
  //   both: 'changed' unless lines at..at+len-1 equal rawLines exactly; edit keeps the comment's own opener style
  ```

- [ ] **Step 1: Write the failing tests:** `line comment copies indentation (spaces and tabs)`; `multi-line text becomes continuation lines`; `block text becomes one block`; `*/ in typed text cannot close a comment`; `--> in typed text cannot close an html comment`; `range adds (next N lines)`; `removed quote is cut at 60`; `expectLine mismatch returns expect`; `crlf file keeps crlf`; `insert at end of file`; `edit replaces the body and keeps the opener`; `edit and remove refuse when the comment lines changed`; `remove deletes exactly the comment lines`; round trip `findAiComments sees the inserted comment with the same body`.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/aiCommentEdits.test.ts` -> FAIL.
- [ ] **Step 3: Implement** the four functions.
- [ ] **Step 4: Run** -> PASS; typecheck -> PASS.
- [ ] **Step 5: Commit** `feat(harness): insert, edit and remove @ai comments as pure text transforms`.

### Task 4: The message, the sent-message parser, the reply parser and outcomes

**Files:**
- Create: `shared/harness/aiCommentsMessage.ts` (re-exported from `shared/harness/aiComments.ts`, so `aiCommentsMessage` is importable from there as the spec names it)
- Test: `tests/unit/harness/aiCommentsMessage.test.ts`

**Interfaces:**
- Consumes: Task 2 `AiMatch`; `ChatItem` from `shared/harness/types.ts`; `isInside`, `normalize` from `shared/harness/paths.ts`.
- Produces:
  ```ts
  export const AI_FIRST_LINE = 'Please handle these @ai comments. Each one is a request or a question from me,';
  export interface AiMessageInput { absPath: string; line: number; body: string }
  export interface AiSentRef { n: number; path: string /* as shown */; line: number; body: string /* as shown, may end in " (continues in the file)" */ }
  export function aiCommentsMessage(comments: AiMessageInput[], targetCwd: string): { text: string; refs: AiSentRef[] };
  export function parseSentMessage(text: string): AiSentRef[] | null;   // null unless first line is AI_FIRST_LINE and every list line parses
  export type AiStatus = 'done' | 'answered' | 'declined' | 'needs_you';
  export const AiReplyBlockSchema; // z.array(z.object({ n: z.number().int().positive(), status: z.enum([...]), reply: z.string() }))
  export type AiReplyEntry = z.infer<typeof AiReplyBlockSchema>[number];
  export function findReplyBlock(text: string): { entries: AiReplyEntry[] } | { error: 'bad-json' } | null; // fenced ```ai-comments (any fence length >= 3)
  export function stripReplyBlock(text: string): string;
  export interface AiRound {
    userItemId: string; turn: number; refs: AiSentRef[];
    replyItemId: string | null;          // assistant item that carried the block
    result: 'parsed' | 'no-block' | 'bad-json' | 'waiting';
    entries: Map<number, AiReplyEntry>;  // by n; missing numbers absent
    ended: boolean;                      // a later user item or the turn's turnEnd exists
  }
  export function aiRounds(items: ChatItem[]): AiRound[];
  export type FileCheck = 'present' | 'gone' | 'unknown';
  export function refAbsPath(ref: AiSentRef, cwd: string): string;  // relative -> joined to cwd
  export function checkRef(ref: AiSentRef, cwd: string, scan: { absPath: string; body: string }[] | null): FileCheck;
  //   present if same path + same body, else same body anywhere; bodies compared whitespace-collapsed, and a cut body by prefix
  export type OutcomeFlag = 'still-in-file' | 'comment-removed' | null;
  export function outcomeFlag(status: AiStatus | undefined, check: FileCheck): OutcomeFlag;
  //   done/answered + present -> 'still-in-file'; declined/needs_you + gone -> 'comment-removed'
  export function outcomeSummary(round: AiRound): string; // "2 done, 1 needs you" (order: done, answered, declined, needs you; zero counts omitted; '' when none parsed)
  ```
- The message text is the spec's template verbatim (section "The message"), list lines `${n}. ${path}:${line} "${body}"`, paths relative to `targetCwd` when inside it, else absolute; bodies over 300 characters cut to 300 plus ` (continues in the file)`.
- `aiRounds`: a user item whose text parses is a round; the reply is the first assistant item after it, before the next user item, whose text has a block. A message the user edited so it no longer parses is not a round.

- [ ] **Step 1: Write the failing tests:** `builds the exact text` (three comments from the spec's example, assert the full string byte for byte against a literal copied from the spec); `paths outside the target cwd stay absolute`; `long body is cut with (continues in the file)`; `parseSentMessage round trips the builder`; `edited list is not a sent message`; `body containing quotes and a path with a colon round trip`; `findReplyBlock parses the block`; `no block`; `malformed json` -> `{ error: 'bad-json' }`; `wrong status is bad-json`; `stripReplyBlock removes only the block`; `aiRounds takes the first block after the anchor and stops at the next user item`; `queued message anchors on its user item, not earlier text` (an assistant block before the user item is ignored); `missing numbers fall back per comment` (entries lacks n=2); `done but still present is flagged`; `declined but removed is flagged`; `outcomeSummary`.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/aiCommentsMessage.test.ts` -> FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** -> PASS; typecheck -> PASS.
- [ ] **Step 5: Commit** `feat(harness): @ai message builder and reply parser with outcome checks`.

## Part C: the index task

### Task 5: Narrow writes and the inserted record

**Files:**
- Create: `shared/harness/aiCommentSchemas.ts`, `client/harness/index/aiCommentWrite.ts`, `client/harness/index/aiInserted.ts`
- Modify: `client/harness/index/harness-index-task.ts` (`aiInsert`, `aiEdit`, `aiRemove`, `aiNote`, `aiReadFile`), `client/harness/index/indexClient.ts`
- Test: `tests/unit/harness/aiCommentWrite.test.ts` (real temp dirs and a real git repo, like `turnSnapshots.test.ts`), `tests/unit/harness/aiInserted.test.ts`

**Interfaces:**
- Consumes: Task 3 transforms, Task 2 `commentStyleFor`, `styleFromOpener`; `resolveInside` (`client/harness/native/containment.ts`) with a node `realpath`; `decodeFile`; `git`.
- Produces (`shared/harness/aiCommentSchemas.ts`, each with its type):
  ```ts
  AiInsertRequestSchema   // { cwd, path (absolute), beforeLine: int >= 1, expectLine: string, text: string.min(1).max(4000),
                          //   rangeLines?: int, removedQuote?: string, opener?: AiOpener }  (opener only for an 'unknown' style)
  AiEditRequestSchema     // { cwd, path, line, rawLines: string[].max(20), text }
  AiRemoveRequestSchema   // { cwd, path, line, rawLines }
  AiNoteRequestSchema     // { path, body }
  AiReadFileRequestSchema // { cwd, path, maxBytes: int <= 262144 }
  AiWriteResultSchema     // { ok: true; line: number } | { ok: false; error: string; askInChat?: true }
  AiReadFileResultSchema  // { ok: true; text: string; mtime: number } | { ok: false; error: string }
  ```
- Produces (`aiCommentWrite.ts`):
  ```ts
  export const FILE_CHANGED = 'The file changed; reload and try again.';
  export const MTIME_MOVED = 'File changed, try again.';
  export const COMMENT_CHANGED = 'This comment changed in the file; reload and try again.';
  export const NO_COMMENTS = 'This file cannot hold comments. Ask in chat instead.';
  export interface WriteFs { realpath(p: string): Promise<string>; stat(p: string): Promise<{ mtimeMs: number; size: number; mode: number }>;
    readFile(p: string): Promise<Uint8Array>; writeFile(p: string, d: string): Promise<void>; chmod(p: string, m: number): Promise<void>;
    rename(a: string, b: string): Promise<void>; rm(p: string): Promise<void>; isIgnored(repoOrCwd: string, p: string): Promise<boolean> }
  export function aiInsert(fs: WriteFs, r: AiInsertRequest, inserted: AiInsertedRecord): Promise<AiWriteResult>;
  export function aiEdit(fs: WriteFs, r: AiEditRequest, inserted: AiInsertedRecord): Promise<AiWriteResult>;
  export function aiRemove(fs: WriteFs, r: AiRemoveRequest): Promise<AiWriteResult>;
  export function aiReadFile(fs: WriteFs, r: AiReadFileRequest): Promise<AiReadFileResult>;
  export function nodeWriteFs(): WriteFs; // node:fs/promises; isIgnored = `git check-ignore -q -- <path>` exit 0
  ```
  Order inside each write: contained by real path in `cwd` (else `OUTSIDE_NOTE` from `editableFile.ts`), not ignored, size <= 2 MB, no NUL byte, strict UTF-8 and no BOM (CRLF allowed), style not `'none'` (else `{ ok: false, error: NO_COMMENTS, askInChat: true }`), transform (`expect` -> `FILE_CHANGED`, `changed` -> `COMMENT_CHANGED`), write `.<name>.ugly-code-<random>.tmp` in the same directory with the original mode, stat again (mtime or size moved -> remove the temp file, `MTIME_MOVED`), rename.
- Produces (`aiInserted.ts`, in memory only, one instance in the task):
  ```ts
  export interface AiInsertedRecord { note(absPath: string, body: string, now: number): void; has(absPath: string, body: string): boolean; }
  export function createInsertedRecord(max?: number /* 2000, oldest dropped */): AiInsertedRecord; // bodies whitespace-collapsed
  ```
  `aiInsert` and `aiEdit` note the new body; `aiNote` (Code view saves) notes `{ path, body }`.
- Produces (`indexClient.ts`): `insertAiCommentViaTask(r)`, `editAiCommentViaTask(r)`, `removeAiCommentViaTask(r)`, `noteAiCommentViaTask(r)`, `readFileViaTask(r)`, each `parseReply` with the schemas above, via `callFresh` (an older task has no such method).

- [ ] **Step 1: Write the failing tests:** `inserts above the line and returns its line`; `expectLine mismatch refuses` (exact `FILE_CHANGED`); `mtime change between read and rename refuses` (a `WriteFs` whose second `stat` reports a new mtime; temp file removed, original untouched); `insert into a crlf file writes crlf`; `a symlink out of the folder is refused`; `a gitignored file is refused`; `package.json returns askInChat`; `a BOM file is refused`; `over 2 MB is refused`; `edit and remove refuse when the comment lines changed`; `the file mode is kept`; `aiReadFile caps at maxBytes and refuses binary`; record: `has matches by path and collapsed body`, `oldest entries drop past max`, `insert notes the body`.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/aiCommentWrite.test.ts tests/unit/harness/aiInserted.test.ts` -> FAIL.
- [ ] **Step 3: Implement**, then register the five task methods (each `safeParse`s its payload; a bad payload returns `{ ok: false, error: 'Invalid <method> request' }`) and the client functions.
- [ ] **Step 4: Run** both files, `pnpm test`, `pnpm run typecheck`, `pnpm run build:tasks` -> PASS.
- [ ] **Step 5: Commit** `feat(harness): narrow @ai comment writes in the index task, with an in-memory inserted record`.

### Task 6: The scan with origins

**Files:**
- Create: `client/harness/index/aiCommentScan.ts`, `client/harness/ui/aiCommentsApi.ts`
- Modify: `shared/harness/aiCommentSchemas.ts` (scan schemas), `client/harness/index/harness-index-task.ts` (`aiScan`), `client/harness/index/indexClient.ts`
- Test: `tests/unit/harness/aiCommentScan.test.ts` (real git temp repo with two authors via `-c user.email=`)

**Interfaces:**
- Consumes: Task 2 `findAiComments`; Task 5 `AiInsertedRecord`; `listTurnSnapshots`, `turnRef`, `turnEndRef` (`turnSnapshots.ts`); `discoverSessionRepos` (`sessionRepos.ts`).
- Produces (types in `aiCommentSchemas.ts`):
  ```ts
  export type AiOrigin = { kind: 'uncommitted' } | { kind: 'committed'; author: string; at: number; mine: boolean };
  export interface AiComment { absPath: string; repo: string; relPath: string; line: number; endLine: number; opener: AiOpener;
    body: string; rawLines: string[]; origin: AiOrigin; byAgent: boolean; insertedHere: boolean; inSessionChange: boolean }
  export interface AiScan { comments: AiComment[]; truncated: boolean; timedOut: boolean; scannedAt: number; errors: string[] }
  AiScanRequestSchema // { cwd, sessionId, agentPaths: string[].max(5000) }
  AiScanSchema
  export function defaultTicked(c: AiComment): boolean; // insertedHere || ((uncommitted || committed.mine) && !byAgent)
  export function originLabel(c: AiComment, now: number): string;
  //   insertedHere or (uncommitted && !byAgent): "yours, not committed"; byAgent: "Added by the agent";
  //   committed mine: "committed by you, <age>"; else "committed by <author>, <age>" (age like "3 days ago")
  ```
- Produces (`aiCommentScan.ts`):
  ```ts
  export const SCAN_TIMEOUT_MS = 10_000; export const MAX_MATCHES = 500;
  export const SCAN_PATHSPECS = ['.', ':!*.min.*', ':!**/vendor/**', ':!**/third_party/**', ':!**/pnpm-lock.yaml',
    ':!**/package-lock.json', ':!**/yarn.lock', ':!**/Cargo.lock', ':!**/poetry.lock'];
  export function scanAiComments(r: AiScanRequest, inserted: AiInsertedRecord, o?: { now?: () => number; timeoutMs?: number }): Promise<AiScan>;
  ```
  Per session repo (`discoverSessionRepos(cwd, agentPaths)`: the single root or each multi root): `git grep -l -I -F --untracked -e @ai -- <SCAN_PATHSPECS>`, read each file (skip over 2 MB), `findAiComments`; origins per planner's call 4: `git diff -U0 HEAD -- <files>` added ranges and `git ls-files` for untracked (unborn HEAD: all uncommitted), `git blame -L n,n --porcelain -- <file>` for committed lines (author, author-mail, author-time; `mine` by case-insensitive email vs `git config user.email`), turn diffs `git diff -U0 <turn-n> <end point> -- <files>` for `byAgent` and `inSessionChange`; no turn snapshots in that repo: `byAgent = inSessionChange = agentPaths.includes(absPath)`. Not a git repo: only `agentPaths` files are read. `insertedHere = inserted.has(absPath, body)`.
- Produces (`aiCommentsApi.ts`, the one interface the tray, sheet and outcome cards use):
  ```ts
  export interface AiCommentsApi {
    scan(): Promise<AiScan>;
    insert(r: Omit<AiInsertRequest, 'cwd'>): Promise<AiWriteResult>;
    edit(r: Omit<AiEditRequest, 'cwd'>): Promise<AiWriteResult>;
    remove(r: Omit<AiRemoveRequest, 'cwd'>): Promise<AiWriteResult>;
    readFile(path: string): Promise<AiReadFileResult>;
  }
  export function desktopAiApi(o: { sessionId: string; cwd: string; agentPaths: () => string[] }): AiCommentsApi;
  ```

- [ ] **Step 1: Write the failing tests:** `finds comments in tracked and untracked files, skips gitignored and lockfiles`; `clock.ts and block.tsx are scanned`; `uncommitted vs committed`; `another author's committed comment is not mine`; `comment in a turn hunk is byAgent` (create `turn-1` / `turn-1-end` refs with the snapshot helpers); `inserted record wins over a turn hunk` (`defaultTicked` true); `edited body loses the inserted mark`; `no snapshots: agentPaths decide byAgent`; `stops past 500 matches with truncated`; `timeout returns partial with timedOut` (`timeoutMs: 1`); `multi-repo folder scans each repo and keys by absolute path`; `defaultTicked` and `originLabel` table.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/aiCommentScan.test.ts` -> FAIL.
- [ ] **Step 3: Implement** the scan, the `aiScan` task method, `scanAiCommentsViaTask(r)` in `indexClient.ts`, and `desktopAiApi`.
- [ ] **Step 4: Run** the file, `pnpm test`, `pnpm run typecheck`, `pnpm run build:tasks` -> PASS.
- [ ] **Step 5: Commit** `feat(harness): scan @ai comments with who wrote them and whether the agent added them`.

## Part D: desktop UI

### Task 7: Add a comment from the Code view

**Files:**
- Create: `client/harness/ui/AiCommentInput.tsx`
- Modify: `client/studio/components/CodeMirrorFileEditor.tsx`, `client/harness/ui/CodeView.tsx`, `client/harness/ui/CodeTree.tsx` (count per file), `client/harness/ui/SessionPage.tsx` (pass the api and scan)
- Test: `tests/unit/harness/codeViewAi.test.ts` (pure helpers), e2e in Task 12

**Interfaces:**
- Consumes: Tasks 2, 3, 5, 6.
- Produces:
  ```ts
  // CodeMirrorFileEditor
  // CmEditorHandle gains: insertBefore(line1: number, text: string): void   // one transaction, joins undo history, works in read mode
  // Props gain: markLines?: number[] (cm line decoration class 'cm-ai-line', background v('accentSoft'), via a Compartment);
  //             onAddAiComment?: (line1: number) => void  (Mod-Shift-A with the selection's first line; the "+" gutter with its line)
  // AiCommentInput.tsx
  export function AiCommentInput(p: { anchorTop: number; anchorLeft: number; askOpener: boolean;
    onSubmit(text: string, opener?: AiOpener): void; onCancel(): void; busy?: boolean; error?: string | null }): React.ReactElement;
  //   Input that grows to 4 lines; Enter submits a one-line text, Cmd/Ctrl-Enter a multi-line one, Escape cancels;
  //   askOpener shows "How do comments start in this file?" with the AI_OPENERS as a SelectView
  // CodeView props gain: ai?: { api: AiCommentsApi; scan: AiScan | null; refresh(): void; noteInserted(path: string, body: string): void }
  export function codeInsertPlan(path: string, text: string, startLine: number, endLine: number, typed: string, opener?: AiOpener):
    { kind: 'insert'; beforeLine: number; lines: string[]; body: string } | { kind: 'ask' } | { kind: 'pick' };
  ```
- Selection bar gains a `@ai` button (`data-id="selection-ai"`, `aria-label="Add @ai comment"`). Flow: `codeInsertPlan` -> `'ask'` (style `none` or the file is locked) prefills `selectionPrompt(...)` through `onAsk`; `'pick'` reopens the input with `askOpener`; `'insert'` calls `editorRef.insertBefore`; when the buffer had no unsaved edits before the insert, `save()` runs (normal mtime confirm); else a muted note `Save to include it` (`data-id="code-ai-save-note"`). After a successful save, `ai.noteInserted(path, body)` and `ai.refresh()`.
- `markLines` = every line `line..endLine` of the scan's comments for the open file. The file list (`CodeTree` rows and the changed-files list) shows a small `N @ai` count (`data-id="code-ai-count-<path>"`).

- [ ] **Step 1: Write the failing tests:** `codeInsertPlan inserts above the first selected line with (next N lines)`; `json file asks in chat`; `unknown extension asks for the opener`; `opener given for unknown inserts with it`; `tsx markup line gets the brace form`.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/codeViewAi.test.ts` -> FAIL.
- [ ] **Step 3: Implement** the helper, the editor handle and props, the gutter, `AiCommentInput`, and the CodeView wiring.
- [ ] **Step 4: Run** the file, `pnpm test`, `pnpm run typecheck`, `pnpm run lint` -> PASS.
- [ ] **Step 5: Commit** `feat(harness): add @ai comments from the Code view, highlighted in the editor`.

### Task 8: Add a comment from Changes, and the commit warning

**Files:**
- Create: `client/harness/ui/changesAnchor.ts`
- Modify: `client/harness/ui/ChangesView.tsx` (`FileBody` "+" column with drag, `CommitModal` warning), `client/harness/ui/SessionPage.tsx` (pass `ai`)
- Test: `tests/unit/harness/changesAnchor.test.ts`, `tests/unit/harness/changesCommit.test.ts` (warning count)

**Interfaces:**
- Consumes: Tasks 2, 3, 5, 6; `DiffFile`, `DiffLine` (`diffModel.ts`); `loadEditableFile` (`editableFile.ts`); `selectionPrompt`.
- Produces:
  ```ts
  export interface DiffPick { file: DiffFile; hunk: number; from: number; to: number } // line indexes inside the hunk, inclusive
  export type Anchor =
    | { kind: 'ok'; beforeLine: number; expectLine: string; rangeLines: number; removedQuote?: string }
    | { kind: 'gone' };   // UI: "This code is no longer in the file" + Ask in chat
  export function anchorInWorking(pick: DiffPick, working: string[]): Anchor;
  //   planner's call 7; a pick of only `del` lines targets the next surviving line of the hunk (or the line after the
  //   last surviving one) and quotes the first removed line; mixed picks use the first non-del line
  export function aiCountFor(paths: string[], repoRoot: string, scan: AiScan | null): number; // comments whose absPath is in the commit
  ```
- `FileBody` gains a 20 px "+" column (`data-id="diff-ai-add"`, `aria-label="Add @ai comment"`, visible on row hover) with pointer drag to extend within one hunk; release opens `AiCommentInput` under the last picked row. Submit: load the working file (`loadEditableFile`), `anchorInWorking`, then `ai.api.insert(...)`; `askInChat` or `gone` prefill `selectionPrompt(path, from, to, pickedText, '', cwd)` through a new `ChangesView` prop `onPrefill(text: string): void` (threaded to `RepoChanges`; `SessionPage` passes the same handler it gives `onAskClaudeToCommit`: `setPendingPrefill` then Chat). Errors show inline under the input.
- `CommitModal` gains `aiCount: number`; when > 0 it shows `${n} @ai comment${n === 1 ? '' : 's'} will be committed` (`data-id="commit-ai-warning"`) and the submit button reads `Commit anyway`.

- [ ] **Step 1: Write the failing tests:** `uncommitted scope maps newNo directly`; `past turn finds the moved line by text`; `repeated line is chosen by its neighbours`; `line gone returns gone`; `deleted lines anchor above the next surviving line with the quote`; `deleted lines at the end of a hunk anchor after the last surviving line`; `range of three added lines gives rangeLines 3`; `aiCountFor counts only committed paths`.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/changesAnchor.test.ts tests/unit/harness/changesCommit.test.ts` -> FAIL.
- [ ] **Step 3: Implement** the helpers and the view changes.
- [ ] **Step 4: Run** both files, `pnpm test`, `pnpm run typecheck`, `pnpm run lint` -> PASS.
- [ ] **Step 5: Commit** `feat(harness): add @ai comments from any diff scope, and warn before committing them`.

### Task 9: The tray, the send sheet and composer append

**Files:**
- Create: `client/harness/ui/useAiComments.ts`, `client/harness/ui/AiTray.tsx`, `client/harness/ui/AiSendSheet.tsx`, `client/harness/ui/aiSendModel.ts`
- Modify: `client/harness/ui/sessionController.ts` (append mode, draft stash), `client/harness/ui/Composer.tsx`, `client/harness/ui/useProxySession.ts` (also re-export `appendComposer`, next to `prefillComposer`), `client/harness/ui/SessionPage.tsx` (mount the tray, take a stashed draft on mount)
- Test: `tests/unit/harness/aiSendModel.test.ts`, `tests/unit/harness/useProxySession.test.ts` (prefill modes)

**Interfaces:**
- Consumes: Tasks 4, 5, 6; `listSessionRowsFromTask`; `NewSessionPopup`; `sessionIdFromNew` (`client/harness/proxy/proxyClient.ts`).
- Produces:
  ```ts
  // sessionController.ts (subscribePrefill's callback gains the mode; existing callers keep 'replace')
  export function subscribePrefill(sessionId: string, cb: (text: string, mode: 'replace' | 'append') => void): () => void;
  export function prefillComposer(sessionId: string, text: string): void;   // replace (unchanged behaviour)
  export function appendComposer(sessionId: string, text: string): void;    // Composer: empty -> text, else `${cur}\n\n${text}`
  export function stashDraft(sessionId: string, text: string): void;        // sessionStorage `ugly-code:draft:<id>`
  export function takeDraft(sessionId: string): string | null;              // reads and removes
  // useAiComments.ts
  export function useAiComments(api: AiCommentsApi | null, o: { open: boolean; turnEnds: number }): {
    scan: AiScan | null; loading: boolean; error: string | null; refresh(): void };
  //   scans on mount, when open turns true, when turnEnds changes, on window focus, every 30_000 ms while open, and after refresh()
  // aiSendModel.ts
  export type AiScope = 'repo' | 'session' | 'file';
  export function initialTicks(scan: AiScan): Set<string>;            // keys `${absPath}:${line}` of defaultTicked comments
  export function inScope(c: AiComment, scope: AiScope, filePath?: string): boolean;
  export function sizeNote(text: string): string | null;              // > 40_000 chars: "This message is long (N characters). The phone cannot send it."
  // AiSendSheet.tsx
  export function AiSendSheet(p: { scan: AiScan; sessionId: string; cwd: string; filePath?: string; phone?: boolean;
    sessions: { sessionId: string; cwd: string; title: string }[];   // other sessions in the repo; [] on the phone
    onPut(target: { kind: 'this' } | { kind: 'session'; sessionId: string; cwd: string } | { kind: 'new' }, text: string): void;
    onClose(): void }): React.ReactElement;
  ```
- Tray: pill `data-id="ai-tray-pill"` bottom right of the session page, `"${n} @ai"`, hidden at 0, neutral tones; panel `data-id="ai-tray"` grouped by repo then file; row `data-id="ai-row-<relPath>:<line>"` with `path:line`, body, `originLabel`, and when a sent round in this session has an outcome for it and it is still there, that outcome ("Needs you: <reply>"); row actions open (Code view at the line), edit (inline `AiCommentInput`, `api.edit`), remove (`api.remove`); primary action `Send to Claude` (`data-id="ai-send"`) opens `AiSendSheet` through `router.openPopup`.
- Sheet: checkboxes (`data-id="ai-tick-<relPath>:<line>"`) from `initialTicks`, unticked rows labelled `Added by the agent` / `Written by others`, full text of ticked rows; scope pills `All in repo` / `Files changed in this session` / `This file` (only with `filePath`); target picker (`This session`, other sessions, `New session`); the exact text read-only with `Edit text` (`data-id="ai-edit-text"`) and `sizeNote`; `Put in chat box` (`data-id="ai-put"`). `onPut` this -> `appendComposer`; session -> `stashDraft` + `router.push('s/:sessionId', { sessionId, cwd })`; new -> `NewSessionPopup`, then `stashDraft(newId)` + push with `new: '1'`.

- [ ] **Step 1: Write the failing tests:** `initialTicks ticks mine and uncommitted, not agent or others, and ticks insertedHere`; `inScope filters`; `sizeNote past 40000`; prefill: `append adds after a blank line`, `append into an empty composer`, `replace still replaces`, `stashDraft then takeDraft returns it once`.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/aiSendModel.test.ts tests/unit/harness/useProxySession.test.ts` -> FAIL.
- [ ] **Step 3: Implement**; `SessionPage` builds `desktopAiApi({ sessionId, cwd, agentPaths: () => rawAssets.map((a) => a.path) })`, mounts the tray, and on mount `takeDraft(sessionId)` -> append once Chat and the composer are up (the existing `pendingPrefill` path, append mode).
- [ ] **Step 4: Run** both files, `pnpm test`, `pnpm run typecheck`, `pnpm run lint` -> PASS.
- [ ] **Step 5: Commit** `feat(harness): @ai tray and send sheet that fill the composer, never send`.

### Task 10: Outcome cards in chat

**Files:**
- Create: `client/harness/ui/AiOutcomeCards.tsx`
- Modify: `client/harness/ui/ChatList.tsx` (user and assistant rows, rows before `TurnEndRow`), `client/harness/ui/TurnEndRow.tsx` (`aiSummary?: string`), `client/harness/ui/SessionPage.tsx` (pass `ai`)
- Test: `tests/unit/harness/aiOutcomeCards.test.tsx` (render with the existing markdown test setup in `markdown.test.tsx`)

**Interfaces:**
- Consumes: Task 4 `aiRounds`, `stripReplyBlock`, `checkRef`, `outcomeFlag`, `outcomeSummary`, `refAbsPath`; Task 6 `AiScan`.
- Produces:
  ```ts
  // ChatList props gain:
  ai?: { scan: AiScan | null; onOpenFile?(absPath: string, line: number): void; onOpenTurn?(turn: number): void };
  export function SentCommentsCard(p: { refs: AiSentRef[]; text: string }): React.ReactElement;
  //   "3 @ai comments sent", the list, "Show full text" (data-id ai-sent-<userItemId>, ai-sent-full)
  export function OutcomeList(p: { round: AiRound; cwd: string; scan: AiScan | null; fallback: boolean;
    onOpenFile?(absPath: string, line: number): void; onOpenTurn?(turn: number): void }): React.ReactElement;
  //   one row per ref (data-id ai-outcome-<n>): path:line, body, pill Done / Answered / Declined / Needs you
  //   (neutral; Needs you indigo), the reply, flag text "Still in the file" / "Comment was removed",
  //   links "Open" and "Turn diff"; fallback rows show only Removed / Still in the file plus the muted
  //   line "The reply had no summary block; read it above"
  ```
- `aiRounds(snap.items)` is computed once per render of `ChatList`; a user item that is a round renders `SentCommentsCard`; the reply's assistant item renders `stripReplyBlock(text)` then `OutcomeList`; a round with `result` `no-block` or `bad-json` and `ended` renders a fallback `OutcomeList` before its turn's `TurnEndRow`; `TurnEndRow` gets `aiSummary = outcomeSummary(round)` when non-empty. The phone passes `ai` without `onOpenTurn` (Task 14 supplies `scan` and `onOpenFile`).

- [ ] **Step 1: Write the failing tests:** `a sent message renders as a compact card`; `the reply block is replaced by outcome rows`; `done with the comment still present shows Still in the file`; `no block after the turn ended shows the fallback line`; `bad json shows the fallback`; `waiting round shows no fallback yet`; `no amber in any pill` (style check on rendered pills); `turn row shows 2 done, 1 needs you`.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/aiOutcomeCards.test.tsx` -> FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the file, `pnpm test`, `pnpm run typecheck`, `pnpm run lint` -> PASS.
- [ ] **Step 5: Commit** `feat(harness): show each sent @ai comment's outcome, checked against the files`.

### Task 11: Plan review: Send for revision and Quote

**Files:**
- Create: `client/harness/ui/planBlocks.ts`
- Modify: `client/harness/ui/QuestionCards.tsx` (`PlanCard`)
- Test: `tests/unit/harness/planBlocks.test.ts`, `tests/unit/harness/questionCards.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function planBlocks(markdown: string): string[]; // top-level blocks: headings, paragraphs, each list item, fenced code kept whole
  export function quoteBlock(block: string): string;      // every line prefixed "> ", then one blank line
  export const PLAN_DRAFT_KEY = (toolUseId: string) => `ugly-code:plan-feedback:${toolUseId}`;
  export const KEEP_PLANNING = 'The user did not approve this plan. Keep planning.';
  export function revisionMessage(text: string): string;  // trimmed text, or KEEP_PLANNING when empty
  ```
- `PlanCard` actions: `Approve plan` (`plan-approve`, unchanged) and `Send for revision` (`data-id="plan-revise"`). Plain Deny is removed. Revision mode: the plan renders as `planBlocks` (each a `PlanMarkdown`, `data-id="plan-block-<i>"`); tapping a block shows `Quote` (`data-id="plan-quote-<i>"`) that appends `quoteBlock(block)` to the box; the box (`data-id="plan-revise-text"`, multi-line) is kept in `sessionStorage` under `PLAN_DRAFT_KEY(approval.id)` on every change and cleared after answering; `Send for revision` (`data-id="plan-revise-send"`) answers `{ behavior: 'deny', message: revisionMessage(text) }`; `Back` (`plan-revise-back`) leaves the draft stored.

- [ ] **Step 1: Write the failing tests:** `planBlocks splits headings, paragraphs and list items`; `fenced code with blank lines stays one block`; `quoteBlock prefixes each line`; `revisionMessage empty means keep planning`; questionCards: `plan card has Approve and Send for revision, no Deny`.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/planBlocks.test.ts tests/unit/harness/questionCards.test.ts` -> FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both files, `pnpm test`, `pnpm run typecheck`, `pnpm run lint` -> PASS. Update the existing e2e `ExitPlanMode shows the whole plan` in `tests/e2e/harness-session.spec.ts` for the new buttons and run it.
- [ ] **Step 5: Commit** `feat(harness): plan card revises with quoted feedback; Deny becomes Send for revision`.

### Task 12: Desktop end to end

**Files:**
- Create: `tests/e2e/harness-review.spec.ts` (scripted UglyNative, modelled on `installScriptedNative` in `tests/e2e/harness-session.spec.ts`: the `harness-index` mock answers `turns`, `diff`, `repos`, `aiScan`, `aiInsert`, `aiNote`; the proxy mock answers `attach` and records `send`)

- [ ] **Step 1: Write the tests:**
  - `insert from a turn diff`: open Changes (turn scope), hover an added line, drag over two rows, type `make this a hook`, Enter; assert one `aiInsert` call with `beforeLine`, `expectLine`, `rangeLines: 2` and `text`.
  - `tray and send sheet fill the composer byte for byte`: the `aiScan` mock returns three comments (one mine uncommitted, one `byAgent`, one by another author); open `ai-tray-pill`, `ai-send`; assert only the first is ticked and the other two carry `Added by the agent` / `Written by others`; tick the agent one; `ai-put`; assert the composer's value equals the expected string (literal built in the test from the spec template) exactly.
  - `append keeps a half-written message`: type `hello` first, put; value is `hello\n\n<message>`.
  - `outcomes with a block`: `__emit` an `items` event (the user item with the sent text, an assistant item with an `ai-comments` block marking 1 done and 2 needs_you, a turnEnd); the next `aiScan` still contains comment 1; assert `ai-outcome-1` shows Done and `Still in the file`, `ai-outcome-2` shows `Needs you` with the reply, the turn row shows `1 done, 1 needs you`, and no ```` ```ai-comments ```` text is visible.
  - `outcomes without a block`: same without the block; assert the fallback line `The reply had no summary block; read it above` and per-row Removed / Still in the file.
  - `plan revision with a quote`: a pending ExitPlanMode; `plan-revise`, tap block 1, `plan-quote-1`, type, reload (the draft is still there), `plan-revise-send`; assert the `answer` call's deny message starts with `> `.
  - every test ends with `expectClean` from `ugly-app/playwright`; one run at a phone viewport (`setDevice`) for the tray and sheet.
- [ ] **Step 2: Run** `pnpm exec playwright test harness-review --project=chromium` -> PASS (fix the UI, not the test, when they differ from the spec).
- [ ] **Step 3: Run** the full gate: `pnpm test`, `pnpm run lint`, `pnpm run typecheck`, `pnpm run build:tasks`, `pnpm exec playwright test harness- --project=chromium` -> PASS (pre-existing failures named with their output, not hidden).
- [ ] **Step 4: Live check** in Studio on a scratch repo: add a comment from Code (saved, highlighted), from a past turn's diff, and by hand; send to a real Claude session; confirm the reply ends with the block, the comments were deleted, and the cards match. Reopen the session after the idle stop and confirm turn rows and cards are back.
- [ ] **Step 5: Commit** `test(harness): end to end for @ai insert, send and outcomes`.

## Part E: phone (required, built last)

### Task 13: Relay methods

**Files:**
- Modify: `shared/harness/remote.ts` (`COMPUTER_METHODS`, payload schemas, `SendPayloadSchema` max), `client/harness/remote/remoteHost.ts` (`HostTasks.ai`, dispatch), `client/harness/remote/computerLink.ts` (wire to Task 5/6 functions and the task's single `AiInsertedRecord`), `client/harness/index/harness-index-task.ts` (share the record with the link)
- Test: `tests/unit/harness/remoteHost.test.ts`, `tests/unit/harness/remoteProtocol.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const COMPUTER_METHODS = ['list', 'start', 'aiComments.list', 'aiComments.insert', 'aiComments.edit',
    'aiComments.remove', 'aiComments.message', 'file.read'] as const;
  AiListPayloadSchema    // { sessionId, scanId?: string, cursor?: int >= 0 }
  AiListResultSchema     // { scanId, comments: AiComment[], next: number | null, truncated, timedOut }
  AiPhoneInsertSchema    // AiInsertRequest without cwd, plus sessionId   (same for edit / remove)
  AiMessagePayloadSchema // { sessionId, keys: { absPath: string; line: number }[].max(500) }  -> { text: string }
  FileReadPayloadSchema  // { sessionId, path }  -> AiReadFileResult (maxBytes 262_144)
  // SendPayloadSchema.text max 40_000 (planner's call 9)
  // HostTasks gains:
  ai: { cwdOf(sessionId: string): Promise<string | null>; agentPaths(sessionId: string): Promise<string[]>;
        scan(r: AiScanRequest): Promise<AiScan>; insert(r: AiInsertRequest): Promise<AiWriteResult>;
        edit(r: AiEditRequest): Promise<AiWriteResult>; remove(r: AiRemoveRequest): Promise<AiWriteResult>;
        readFile(r: AiReadFileRequest): Promise<AiReadFileResult> };
  ```
- Host rules: unknown session (no row) -> `'This session is not on <computer name>.'`; `cwd` always comes from the session row, never from the phone; `agentPaths` = file paths of Write/Edit tool items in the live snapshot when the session runs, else `[]`; `aiComments.list` pages by JSON size under `MAX_FRAME_BYTES - 4096` and caches the scan for 60 s per session (planner's call 10); `aiComments.message` rescans (or uses the cached scan), keeps only the named keys in order, and returns `aiCommentsMessage(picked, cwd).text`.

- [ ] **Step 1: Write the failing tests:** remoteProtocol `new methods parse in RemoteCallInputSchema`; `send accepts 40000 characters`; remoteHost `aiComments.list pages under the frame cap and the next page continues`; `insert uses the session cwd, not a phone-sent one` (payload with a `cwd` key is ignored); `expectLine mismatch reply carries the exact error`; `file.read refuses a path outside the session`; `aiComments.message builds the same string as the desktop builder`; `unknown session is refused`.
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/remoteHost.test.ts tests/unit/harness/remoteProtocol.test.ts` -> FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both, `pnpm test`, `pnpm run typecheck`, `pnpm run build:tasks` -> PASS.
- [ ] **Step 5: Commit** `feat(remote): relay methods for @ai comments and a read-only file read`.

### Task 14: Phone UI, phone e2e, ship

**Files:**
- Create: `client/harness/remote/phoneAiApi.ts`, `client/harness/remote/PhoneFileView.tsx`
- Modify: `client/harness/remote/RemoteSessionPage.tsx` (tray as a bottom sheet, send sheet with `phone`, `ChatList` `ai` prop, file links open `PhoneFileView`)
- Test: `tests/unit/harness/phoneAiApi.test.ts`, `tests/e2e/remote-phone.spec.ts` (new test in the existing `phone access` describe)

**Interfaces:**
- Consumes: Task 13 methods; Task 9 `AiTray`, `AiSendSheet` (`phone` true: target this session only, `Put in chat box` disabled past `MAX_CALL_BYTES - 2048` UTF-8 bytes); Task 10 `ChatList` `ai`; `PageRelay.call`.
- Produces:
  ```ts
  export function phoneAiApi(relay: PageRelay, computerId: string, sessionId: string): AiCommentsApi; // list pages followed until next === null
  export function PhoneFileView(p: { api: AiCommentsApi; path: string; line?: number; scan: AiScan | null;
    onClose(): void; onChanged(): void }): React.ReactElement;
  //   read-only monospace lines with numbers, @ai lines highlighted, scrolled to `line`; long-press a line (500 ms)
  //   -> "Add @ai comment" (data-id phone-ai-add) -> AiCommentInput -> api.insert; style 'unknown' asks the opener;
  //   askInChat errors prefill the composer with selectionPrompt for that line
  ```

- [ ] **Step 1: Write the failing tests:** `phoneAiApi follows pages`; `phoneAiApi maps relay errors to friendlyError text`; e2e `the phone lists @ai comments, adds one from the file view, and puts the message in the composer` (desktop session with a real temp repo as in the existing phone tests: open the tray sheet, open a row, long-press a line, add, see the count go up, send sheet, `ai-put`, assert the composer text equals the desktop builder's output for the same comments).
- [ ] **Step 2: Run** `pnpm vitest run tests/unit/harness/phoneAiApi.test.ts` and `pnpm exec playwright test remote-phone --project=chromium` -> FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both -> PASS; then the full gate from Task 12 Step 3 -> PASS.
- [ ] **Step 5: Commit** `feat(remote): @ai comments on the phone: tray, file view, add and send`.
- [ ] **Step 6: Ship.** Push to `origin/main` (`git fetch origin && git rebase origin/main && git push origin HEAD:main`), then from the **main checkout** (`git pull --ff-only origin main`) run `pnpm run deploy` so the relay server accepts the new methods and the larger send. Verify by the served bundle, not the tick: a phone call to `aiComments.list` on code.ugly.bot succeeds. Commit `shared/Build.ts` and anything else the deploy wrote, push, remove the worktree.
