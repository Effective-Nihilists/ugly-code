# ugly-code harness UI: forks and the compare view

Date: 2026-12-20
Status: approved by the user in advance ("Build the rest using parallel agents"); rulings below are the controller's.
Parent spec: `2026-12-19-harness-ui-redesign-design.md`, section "Plans and forks (professional)".
The review design (`2026-12-19-harness-ui-review-design.md`, "Forks: not in this phase") moved forks here.
Plan: `../plans/2026-12-20-harness-ui-forks.md`.

## What it does

Branch a session from any finished turn to try another approach, let both run, then
compare them side by side and keep one.

- **Fork** from a turn row ("Fork"), from the plan card ("Fork"), or from the session
  menu ("Fork from the last turn"). A small popup asks "What should the fork try?"
  (optional) and starts the fork. The fork opens in its own session page; the source
  keeps running where it was.
- **Forks pill** in the session header: "2 forks", a list with status dots and
  "Compare".
- **Compare** (`/compare/<a>/<b>`): two columns, each with title, status, a short
  summary (the side's last reply), diff stats since the fork point, and previews of
  the files it changed. Actions: "Diff A against B", "Keep A", "Keep B". Below 700 px
  the columns become an A | B switch with a sticky action bar.
- **Notifications** when a fork finishes a turn: a row in Home's inbox ("Fork
  finished", indigo, not amber), a dot on the forks pill, and one push when no view of
  that fork is visible.
- **Phone** (code.ugly.bot/<computer>/<session>): forks list, Fork on turn rows,
  compare (summary, stats, file list, diff A against B), Keep. Same relay as the rest.

## Verified facts (real CLI 2.1.353, SDK 0.3.353, scratch repo, 2026-12-20)

- `forkSession(id, { dir, upToMessageId, title })` copies the transcript to a new
  session id in the same project folder.
- `query({ resume: forkId, cwd: <git worktree of the same repo> })` finds the fork,
  runs in the worktree (its files land there), and appends to the transcript in the
  **main repo's** project folder. `getSessionMessages(forkId, { dir: worktree })`
  finds it too.
- `listSessions()` reports the fork's `cwd` as the main repo, so ugly-code must keep
  the worktree path itself.

## Harness-neutral interface (landed first, for the Codex controller)

`shared/harness/forks.ts` (types and zod schemas, no SDK imports) and
`client/harness/forks/forkers.ts` (the registry). Git, worktrees, compare, keep and
the UI are harness-neutral; a harness supplies only the conversation copy:

```ts
export interface ConversationForker {
  harness: HarnessKind;
  /** Copy the conversation through `turn` (0 = none) into a new session that will run in `newCwd`. */
  fork(req: {
    sourceSessionId: string;
    sourceCwd: string;
    turn: number;
    title: string;
    newCwd: string;
  }): Promise<{ sessionId: string }>;
}
// client/harness/forks/forkers.ts
export function registerForker(f: ConversationForker): void;
export function forkerFor(h: HarnessKind): ConversationForker | undefined;
```

Claude's forker is registered there. **Codex**: register a `ConversationForker` with
`harness: 'codex'` (from `codex app-server`'s thread fork, if it has one); everything
else works unchanged. Without one, Fork is hidden for Codex sessions
(`canFork(harness)` is false).

A fork is described by `ForkRecord` (see `shared/harness/forks.ts`), kept in
`~/.ugly-code/forks.json` by the harness-index task.

## Rulings (what, why, cost if wrong)

1. **Forks write into their own git worktree, made by ugly-code.** Detached (no
   branch), at `~/.ugly-code/forks/<forkId>/`, outside the repo, so nothing shows in
   `git status`. Why: compare and Keep A / Keep B need two file trees at once;
   snapshots give one tree at a time, so two forks could not run together. The parent
   spec left worktrees to the harness, but in SDK mode Claude makes none, and Claude's
   own worktree option writes under `.claude/worktrees/` inside the repo. Cost if
   wrong: gitignored files (node_modules, .env, build output) are not in the fork, so
   the agent may need to install; disk grows by one checkout per fork.
2. **Forks need a git repo.** Outside one, Fork is shown disabled with "Forks need a
   git repo". Why: worktrees and compare are git. Cost: non-git folders cannot fork.
3. **The fork point's files are the turn's end snapshot** (`turn-<n>-end`). If that
   snapshot is missing (sessions started outside ugly-code, old turns), the fork starts
   from the working tree as it is now and the fork page says "Files are from when you
   forked, not from turn N". The base is pinned at `refs/ugly-code/<forkId>/fork-base`.
   Cost: a mislabeled base would make diff stats wrong; the note makes it visible.
4. **The fork's conversation keeps turns 1..N.** Claude: `forkSession` with
   `upToMessageId` = the last message of turn N, counted with the adapter's own turn
   rules. Turn 0 means an empty conversation (a new session id in the worktree).
5. **The plan card's Fork forks from before the plan's turn** (turn N-1) and puts the
   plan's prompt in the popup to edit. Why: the plan turn is still open (ExitPlanMode is
   waiting), and copying a half-finished turn would leave a dangling tool call. Cost:
   the fork re-plans from scratch.
6. **Only finished turns can be forked.** The running turn has no Fork button.
7. **`.claude/settings.local.json` is copied into the worktree** when the repo has
   one. Why: it is gitignored, so the fork would otherwise lose the user's local
   permission allow-list. It stays gitignored there.
8. **The popup's text is sent as the fork's first message** when the user presses
   "Fork": they typed and saw it. Empty text: the fork opens idle.
9. **A family is the root session plus every fork made from it or its forks.** Compare
   picks any two members. The source stays in its own folder.
10. **Keep A makes the main folder hold A's version of every path either side changed
    since A's fork point in the main folder**, after recording the main folder as a
    recovery point ("Restore what Undo replaced" in A's session). A fork of a fork
    counts from the top of its chain, so the parent's work comes along. A's untracked
    files too large for a snapshot (50 MiB) are copied. A main-folder file the recovery
    point cannot hold (ignored, or too large) is never replaced: the path is reported as
    left alone. Files git ignores in a fork are not copied; the confirm names them (also
    a folder too big to compare). Keep is all or nothing: new files are staged first and
    renamed in, replaced ones are moved aside, and a failure moves everything back. A
    failed Keep leaves no recovery point in the forks' menus: restoring there would
    replace the fork's own files.
    Keeping the original writes nothing. Keep is refused while either side, or a session
    of the family that works in the main folder, is busy or silent (the index task asks
    the proxies itself), and when a fork's proxy will not stop. Why: deterministic, no
    merge conflicts, undoable. Cost: the user's own edits to those paths since the fork
    point are replaced (recoverable).
11. **After Keep, the forks involved leave their worktrees.** Each fork's files are first
    saved as a recovery point under its own id, so its session menu can bring them into
    the main folder. A worktree is removed only when everything in it is saved; one with a
    skipped path, a nested repo, a large file that was not copied, or files that changed
    meanwhile stays, and the result names it. Records are marked `kept` / `discarded`;
    the conversations stay and reopen at the fork's place in the main folder, where the
    agent is told it moved. Cost: ignored files go with the folder (the confirm says so),
    and a folder that was left is the user's to remove.
12. **Summary is the side's last reply since the fork point, first 300 characters**,
    read from the transcript by the index task. Why: works for forks with no running
    proxy, starts nothing. Cost: sometimes less useful than a written summary.
13. **Diff stats and "Diff A against B" compare working trees** (snapshotted into tree
    objects with a temporary index, untracked non-ignored files included), capped at
    the Changes view's 2 MiB. The source side's tree includes the user's own edits since
    the fork point; the column says "since the fork point".
14. **A fork finishing pushes once** per turn end when no view of it is visible and
    focused (same visibility rule and 60 s per-session cooldown as needs-you); text
    "A fork finished", no session content. The parent spec skipped "done" pushes; forks
    are the exception because the user forks precisely to wait for them. Cost: one more
    kind of push.
15. **Forks are listed on Home like any session**, with a "Fork of <title>" line under
    the title and their worktree folder as cwd while active.
16. **Phone gets forks over the relay** (list, Fork, compare, diff, Keep), built last,
    because the user wants all coding from the phone (review design decision 21). Asset
    previews on the phone are the file list with the existing phone file view.
17. **Worktree removal uses `git worktree remove --force`** then `git worktree prune`.
    The fork-base ref stays until the session is deleted (pruneSessionRefs covers it).

18. **A fork is kept in its own folder** (added after the real-CLI test). The copied
    history names the main repo's absolute paths, and in the test the fork's agent
    quoted `<repo>/b.txt` as its file. So a fork's proxy (a) appends to Claude's system
    prompt: "This session is a fork. Work only in <fork cwd>. Files from earlier turns
    are at the same paths relative to it. Never edit files under <repo root>." and (b)
    blocks Write, Edit, MultiEdit and NotebookEdit on paths inside the repo root or any
    other fork's worktree (a fork of a fork knows its parent's paths) with a PreToolUse
    hook (hooks run even when settings auto-allow the tool), telling the agent the
    matching worktree path. Codex gets the note only. A kept or discarded fork gets a
    replacing note instead: it now works in the main folder and its old folder is gone.
    Bash is not policed. Why: without it a fork can silently change the main checkout,
    which breaks compare and Keep. Cost if wrong: a fork that deliberately needs the
    main checkout is refused and must be told to use Bash.

## Not in this phase

- Merging two forks hunk by hunk (Keep is whole-side).
- Forking sub-agents.
- Codex forks (the interface is ready; the Codex controller adds the forker).
