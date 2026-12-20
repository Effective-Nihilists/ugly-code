# Harness UI: Review (notes, send sheet, plan review)

Date: 2026-12-19
Status: Draft, awaiting the user's answers (see "Questions for the user")
Parent spec: `2026-12-19-harness-ui-redesign-design.md` (section "Notes (review
comments)", "Plans and forks", goal 9). Follow-ups: `plans/2026-12-19-harness-ui-phase-1-followups.md`.

## Why

ugly-code's promise is "the harness writes the code, ugly-code makes it easy to look
at the result and send considered feedback back". Phase 1 shipped the looking part
(turn snapshots, Changes with scopes, Code view, Explain/Ask on a selection, commit,
ExitPlanMode cards). What is missing is the considered feedback: today every remark
is a one-off chat message typed while reading, so a review of a big change is either
a wall of text written from memory or ten interrupting messages.

Review gives the user a place to collect remarks on exact lines (Claude's diff, their
own code, a plan), over hours or days and across sessions, and then hand them to
the harness as one clean prompt they have read before it goes. The beginner uses the
same thing to ask "is this a good way to do it?" about code they wrote; the
professional uses it to review a large turn without losing their place.

## Decisions already made by the user (binding)

1. Notes are not sent when written. They live in a local JSON file so work on them
   can span sessions. Sending pre-fills the composer in a clean format; the user
   reads exactly what will go and presses the normal Send.
2. Users write code themselves and put comments in it asking Claude for feedback;
   there must be an easy way to add such comments and send them. This has to work
   for unstructured learning. Learning mode is noted, not built.
3. Either the user or Claude may commit. Worktree contention is Claude's job.
4. Local state lives under `~/.ugly-code/`; nothing goes to ugly-code's server; no
   server-side history.
5. One background proxy task per active session; any number of webviews attach; no
   read-only mode.
6. Light, calm, minimal look; amber only for "needs you"; no em dashes anywhere.
7. Phone parity matters; the user wants to code from the phone eventually.

## Goals

1. Add a note to any line range in: a diff in Changes (any scope), a file in Code,
   a plan. Also a note on a whole file, and a general note with no location.
2. Notes survive reloads, Studio restarts, session switches, commits (by the user or
   by Claude) and edits that move the lines.
3. Comments the user types in their own code with a marker (`@claude`) are found and
   offered for sending next to the notes, with no extra step.
4. A send sheet shows the open notes, lets the user tick which go, shows the exact
   prompt (editable), picks the session, and puts the prompt in that session's
   composer. The user presses Send.
5. After sending, each note shows it was sent (where and when), shows when the code
   it points at changed afterwards, and can be resolved, reopened or resent.
6. Plan review: notes on a pending plan, and a one-step "revise with these notes".
7. Phone: see the notes, send them, and note a plan from the phone in this phase.
8. Turns reopened from history get their Review and Undo row back (open follow-up,
   and Review is the main entry point to notes).

## Non-goals

- Forks and the compare view (moved to their own phase, see "Forks").
- Learning mode (still deferred; this phase only makes the unstructured version work).
- Syncing notes between computers or to the server.
- A code review bot: ugly-code does not generate review comments itself.
- Notes on images, PDFs or rendered HTML (text files and plans only).
- Changing how Claude commits or uses worktrees.

## Anti-goals (failure even if it works)

- Anything reaches the harness without the user having seen the exact text.
- Review notes written into the repo (`git status` must not change because of a
  note; only the user's own typed marker comments live in the repo).
- A note silently pointing at the wrong lines after the code moved. Showing "could
  not find these lines, here is what you quoted" is fine; guessing wrong is not.
- An IDE-style review panel with threads, avatars, badges and filters everywhere.
  The default view is the code with a few quiet note cards and one small tray pill.
- Note UI coloured amber. Amber stays "needs you".

## Constraints and verified facts (from the code on main, 5564132)

- Composer pre-fill exists: `prefillComposer(sessionId, text)` in
  `client/harness/ui/sessionController.ts` is a module-level bus per webview and
  **replaces** the composer text. It is local to one webview: a pre-fill on the
  desktop does not appear on the phone, and the proxy knows nothing about drafts.
  `SessionPage` already has a `pendingPrefill` path that switches to Chat first.
- `SessionProxy.send` **queues** a message while the session is running or in
  `needs_you`. So while an ExitPlanMode approval is pending, a composer Send does not
  reach Claude until that approval is answered.
- ExitPlanMode renders in `QuestionCards.tsx` as the full plan markdown
  (`MdastViewer`) with Approve and "Deny..." plus a reason box; the reason goes back
  as the denial message.
- Code view (`CodeView.tsx`) uses `CodeMirrorFileEditor`; a selection shows a bar
  with an input, Explain and Ask, which pre-fill via `selectionPrompt` in
  `askAboutSelection.ts` (fences sized to the code, caps of 400 lines / 20 000 chars,
  repo-relative paths, language from extension). Reuse it for note quotes.
- Changes (`ChangesView.tsx`) has scope pills (turn, session, uncommitted, commit),
  per-file "reviewed" checkboxes, a commit modal, "ask Claude to commit". Diffs are
  parsed by `diffModel.ts` into files/hunks/lines with `oldNo`/`newNo`.
- Turn snapshots: `refs/ugly-code/<sid>/turn-<n>` (before the prompt) and
  `turn-<n>-end`, plus `recovery-<ts>`; refs are never overwritten and are pruned on
  session delete (`client/harness/git/turnSnapshots.ts`). Turn diffs are therefore
  immutable, which makes them good anchors.
- Local files: the `harness-index` task owns `~/.ugly-code/favorites.json` and
  `seen.json` with injected fs, temp-file-and-rename writes, and a corrupt file moved
  to `.bak` (`client/harness/index/seen.ts`, `favorites.ts`); views call it through
  `indexClient.ts`. Notes follow the same pattern.
- Phone relay: `shared/harness/remote.ts` allows only `list`, `start` on the computer
  and `attach`, `send`, `answer`, `interrupt`, `ping` on a session. Calls are capped
  at 48 KB (`MAX_CALL_BYTES`), frames at 90 KB. The phone has chat only; the
  unattended-desktop design adds read-only Code and Changes to the phone later.
- Sessions can span several repos ("folder of repos" in `sessionRepos.ts` and the
  repo pills in Changes).
- Claude Code also writes plans to `~/.claude/plans/<name>.md`; the ExitPlanMode
  input carries the plan text, which is what we anchor to.

## Approaches

**A. Local notes file per repo, anchored by quote and context, shown as overlays,
sent through the composer (recommended).** Notes live in
`~/.ugly-code/reviews/<repo-key>.json`, owned by the index task. Each note stores the
quoted lines plus a little context so it can be re-found when code moves. Code and
Changes draw them as small cards; a tray collects them; the send sheet builds the
prompt. Matches every binding decision, works for diffs of deleted lines, commits and
plans, never touches the repo. Cost: a re-anchoring routine and its tests.

**B. Every note becomes a marker comment written into the file.** Claude would see
notes simply by reading the code, and anchoring is free. But it writes into the repo
(anti-goal), notes can get committed by Claude or the user, it cannot express a note
on a deleted line, a past commit or a plan, and a note on a file the harness is
editing races with the harness. Rejected as the main store; kept only for the
comments the user chooses to type themselves (goal 3).

**C. Store notes in git (git notes or hidden refs).** Travels with the repo, but git
notes attach to commits, not lines or the working tree, the phone cannot read them,
and it writes review data into `.git` where other tools see it. Rejected.

Recommendation: A, with the user's own typed `@claude` comments read live from the
files (not copied into the JSON) so B's one good property is kept where it is wanted.

## The design

### Where notes live

- **One file per repo:** `~/.ugly-code/reviews/<repo-key>.json`.
  `<repo-key>` = basename of the repo root, a dash, and the first 12 hex chars of
  sha1 of the realpath of `git rev-parse --git-common-dir`. Call 1 (designer's call):
  keying on the common dir puts a repo and all its worktrees in one file, so notes
  made while Claude works in a worktree are not lost when it merges back.
- Each note records the worktree root it was made in. Views show notes for their own
  worktree in place; notes from other worktrees of the same repo appear in the tray
  under "Other worktrees" and still send fine (the prompt uses the full path in that
  case).
- **Writer:** only the `harness-index` task reads and writes the file (one task per
  desktop, so no two writers). Views and the phone call it with small operations
  (`add`, `update`, `remove`, `markSent`, `resolve`), never a whole-file write, so
  two views editing different notes do not clobber each other. Writes are atomic
  (temp file and rename), a corrupt file is moved to `.bak` and a fresh one started,
  same as `seen.json`. The file carries a `rev` counter; views refresh when it
  changes (the index task's `listen()` stream, or a cheap poll; builder's choice).
- A session whose cwd is not in a git repo keys its file on the realpath of the cwd
  (`nogit-<basename>-<hash>`); notes work the same, minus diff scopes and renames.
- A session that spans several repos shows the notes of all of them in its tray,
  grouped by repo; the send sheet can mix repos in one prompt.

### JSON shape (v1)

```jsonc
{
  "v": 1,
  "rev": 17,
  "repo": { "root": "/Users/me/chat-app", "commonDir": "/Users/me/chat-app/.git" },
  "notes": [
    {
      "id": "n_k3f9a2",                // random, stable
      "createdAt": 1797800000000,
      "updatedAt": 1797800000000,
      "text": "Why a Map here and not the DB? Is this safe with two servers?",
      "status": "open",                // "open" | "sent" | "resolved"
      "target": {
        "kind": "lines",               // "lines" | "file" | "plan" | "general"
        "worktree": "/Users/me/chat-app",
        "path": "server/rooms.ts",     // repo-relative, forward slashes
        "side": "new",                 // "new" (the code as it is / was added) | "old" (a removed line)
        "startLine": 42,
        "endLine": 45,
        "quote": "const rooms = new Map<string, Room>();\n...",
        "before": ["import { Room } from './types';", ""],   // up to 3 lines
        "after": ["", "export function join(id: string) {"], // up to 3 lines
        "madeOn": {                    // what the user was looking at
          "kind": "worktree",          // "worktree" | "turn" | "commit"
          "sessionId": "abc",          // turn only
          "turn": 3,                   // turn only
          "sha": "9f1c..."             // commit only (or the turn-end commit)
        }
      },
      "anchor": { "startLine": 44, "endLine": 47, "state": "moved", "checkedAt": 1797800100000 },
      "sends": [
        { "at": 1797800200000, "sessionId": "abc", "number": 2, "turn": 5, "quoteHash": "a41c..." }
      ],
      "changedAfterSend": false,
      "resolvedAt": null
    }
  ],
  "markers": {
    // typed @claude comments the user already sent, keyed by sha1(path + "\n" + comment text)
    "5e1b...": { "sentAt": 1797800200000, "sessionId": "abc", "path": "client/Chat.tsx" }
  }
}
```

- `kind: "file"`: `path` only, no lines ("review this whole file").
- `kind: "general"`: no location ("is the overall design OK?").
- `kind: "plan"`: `sessionId`, `toolUseId` of the ExitPlanMode call, `planHash`
  (sha1 of the plan text), `planTitle` (first heading), `startLine`/`endLine` in the
  plan's markdown source, `quote`. Plan notes also go into the repo file of the
  session's cwd.
- Caps (Call 2, designer's call: keeps the phone's 48 KB call limit safe and the
  file small): `quote` at most 40 lines or 4 000 chars (longer selections keep the
  first and last 15 lines with a "(N lines omitted)" line); `text` at most 4 000
  chars; at most 500 notes per file (the tray warns at 400).
- Resolved notes are kept 30 days, then dropped by the index task on its next write
  (Call 3, designer's call: a short "Resolved" history is useful, an endless one is
  noise).
- Schema in `shared/harness/schemas.ts` as zod, parsed with `safeParse`; unknown
  fields kept on rewrite so a newer build's fields survive an older one.

### Anchoring: keeping notes on the right lines

A pure function `reanchor(target, currentText) -> { startLine, endLine, state }`,
run in the client whenever a file is shown and in the index task before a send:

1. **exact:** the quote is still at the stored lines (compare with trailing
   whitespace trimmed per line).
2. **moved:** the quote occurs elsewhere in the file. Pick the occurrence nearest the
   old position; when the quote occurs more than once, require at least one of the
   `before`/`after` context lines to match as well, else go to step 4.
3. **fuzzy:** the quote is not there, but the `before` and `after` context both
   match with the region between them no longer than the old quote plus 20 lines.
   The note points at that region and the card says "The code here changed since
   your note."
4. **detached:** none of the above. The card moves to the top of the file (or the
   tray, if the file is gone) with the original quote shown and "Could not find these
   lines any more". It can still be sent: the prompt then says "(this code has since
   changed; original below)".

- **Renames:** if `path` no longer exists, run `git diff -M --name-status` from the
  note's `madeOn` commit (or HEAD) to the working tree; if a rename maps it, update
  `path` and anchor in the new file.
- **Diff notes on immutable diffs** (`madeOn.kind` = `turn` or `commit`): inside that
  diff the note is always exact (the refs never change). Outside it (Code view, the
  Uncommitted scope, the prompt) it is re-anchored against the working tree like any
  other note. Notes on `side: "old"` (removed lines) only ever show inside a diff
  that contains that removal, and in the prompt as "removed lines".
- Never silently "fix" a note: `anchor` is cached in the file for speed, but the
  stored `target` (what the user actually quoted) is never rewritten except for a
  rename. Call 4 (designer's call): the quote is the user's evidence of what they
  meant; overwriting it with drifted code would make a wrong anchor permanent.

### Adding notes

**In Changes (any scope).** Hovering a diff line shows a small "+" in the gutter;
click for one line, drag (or shift-click) for a range. A compact inline editor opens
under the range: text box, "Save note" (Cmd/Ctrl-Enter), "Cancel". Saved notes show
as quiet cards under their lines (neutral surface, small indigo dot, the first two
lines of the text, click to expand/edit/delete/resolve). Notes from other scopes whose
anchor lands in the visible lines show too.

**In Code.** The existing selection bar gains "Note" next to Explain and Ask
(keyboard: Mod-Shift-M while a selection exists; Call 5, designer's call: the Code
view is an editable CodeMirror, so a bare letter would replace the selection; in
Changes, which is read-only, plain `N` works too). Notes show as a gutter
dot plus the same inline card (CodeMirror line widget). The file tree shows a small
count on files with open notes. "Note this file" in the Code view's file header makes
a `file` note.

**On a plan.** See "Plan review".

**General note.** "New note" in the tray, no location.

**Typed comments in the user's own code (`@claude` markers).** For the beginner who
writes code and wants feedback, and for anyone who thinks better in the editor:

- A comment containing `@claude` (case-insensitive, also `@ai` so the same habit works
  for Codex sessions; Call 6, designer's call) in any common comment syntax (`//`,
  `#`, `--`, `/* */`, `<!-- -->`, `;`) is a marker. Example:
  `// @claude is it OK to keep the socket in a global here?`
- Found by the index task scanning files that are modified or untracked in
  `git status` (cheap, and that is where new code is), plus a "Scan whole repo" link
  in the tray that runs `git grep -n -i -E '@(claude|ai)\b'`. Markers are read live;
  they are not copied into the notes file except for their sent state (`markers`).
- The Code view highlights marker lines like notes (same dot, label "Your comment").
  The Code editor's existing editing (Code view can edit files) is the "easy way to add
  comments": the user just types one; there is also "Insert @claude comment" in the
  selection bar, which inserts a comment line in the file's syntax above the
  selection and puts the cursor in it (this is the user's own edit to their file).
- In the prompt, a marker sends its path and line, the comment text, and the code it
  sits on: the following lines up to the next blank line, at most 30 (Call 7,
  designer's call: a comment usually describes the block right below it; Claude can
  open the file for more).
- After sending, a marker shows as "sent" (by its hash) and is not offered again
  unless its text changes. What happens to the comment itself is Question 2.

### The tray

- A small pill at the bottom right of the session page, above the composer on
  narrow screens: "3 notes" (plus "2 comments" when markers exist). Neutral or indigo,
  never amber. Hidden when there is nothing open.
- Opens a side panel (desktop) / bottom sheet (phone): open notes grouped by file in
  file order, then general and plan notes, then "Comments in your code", then "Sent"
  (collapsed), "Other worktrees" (collapsed), and a "Resolved" link. Each row: path
  and line, first line of the text, anchor state if not exact, click to jump to it in
  Code (or Changes for `old`-side notes).
- One primary action: "Review and send".

### The send sheet

A popup (`router.openPopup`, transient) with three parts:

1. **What goes.** Checkboxes for every open note and every unsent marker in the
   session's repos, all ticked by default (Call 8, designer's call: the common case is
   "send everything I wrote"; unticking is one click). Sent notes are listed unticked
   under "Send again".
2. **To which session.** Defaults to the session the sheet was opened from. Other
   sessions in the same repo (running first, then recent) are listed, plus "New
   session". Choosing another session navigates there and pre-fills its composer via
   the existing `pendingPrefill` path.
3. **The exact text.** A read-only preview of the prompt, with "Edit text" turning it
   into a textarea. Edits change only what is sent, not the notes. A size line shows
   the character count; past 40 000 characters it warns and suggests sending in two
   batches (phone sends must stay under 48 KB).

Button: "Put in chat box". The sheet closes, the composer holds the text, and a
small chip above the composer reads "From 4 notes" with an x to detach it. Nothing is
sent until the user presses Send.

**Composer change.** Pre-fill currently replaces the text. For notes it **appends**
after a blank line when the composer is not empty (Call 9, designer's call: losing a
half-written message is worse than an extra paragraph; the undo pre-fill keeps its
replace behaviour). The pre-fill carries a batch `{ batchId, noteIds, markerKeys }`.
When the composer's Send is accepted (sent or queued) with the chip still attached,
the composer calls the index task's `markSent(batch, sessionId, turn)`. If the user
clears the box or removes the chip, nothing is marked. Notes go from `open` to `sent`
only then.

### Prompt format

Plain markdown the harness reads well and the user can read at a glance. Numbered so
Claude can answer per item.

````text
Review notes (3). Please go through them in order. For each, change the code if it
needs it, then reply with the number and either what you changed or why you left it.
Only change what the notes ask for.

1. server/rooms.ts:44-47
```ts
const rooms = new Map<string, Room>();
```
Why a Map here and not the DB? Is this safe with two servers?

2. client/Chat.tsx:12 (my comment in the code)
```tsx
// @claude is it OK to keep the socket in a global here?
let socket: WebSocket | null = null;
```

3. General
Is the overall split between client and server sensible for a beginner project?
````

Rules for the builder:

- Paths repo-relative to the target session's cwd when inside it, else absolute
  (reuse `displayPath`/`fenceFor`/`languageForExt` from `askAboutSelection.ts`).
- Line numbers are the **current** anchored lines. Detached notes say
  `(this code has since changed; this is what I was looking at)` and show the quote.
  `old`-side notes say `(lines removed in turn 3)` or `(lines removed in commit 9f1c2ab)`.
- `madeOn` turn/commit is mentioned only when it helps: `(in your turn 3 change)`
  for a note made on a turn diff, `(in commit 9f1c2ab)` for a commit diff.
- File notes: `N. path (whole file)` with no code block. Plan notes in a non-pending
  plan: `N. Plan "<title>", section "<nearest heading>"` with the quoted lines.
- Marker items include the comment and the code under it, no separate text line.
- Items sorted by repo, then path, then line; general notes last.
- The header sentence is one fixed string (no model-specific wording), so Codex gets
  the same text.

### After sending

- Sent notes stay visible on the code with a muted "Sent to <session title>, turn 5"
  line, and move to the tray's "Sent" group.
- Each send stores `quoteHash`, the hash of the anchored lines as they were sent.
  When the note is listed and the anchored lines now hash differently (or the note
  went detached), the index task sets `changedAfterSend` and the card says "Changed
  after you sent this". This catches Claude's edits and the user's own alike, with no
  turn bookkeeping. It is a hint, not a verdict.
- `sends[].turn` is the turn the message started, filled in when known; a message
  that was queued gets it when the proxy reports the turn start (or stays null, and
  the link goes to the first user message after `at`).
- Resolve: per note ("Resolve"), or "Resolve all sent" in the tray. Reopen and
  "Send again" put a note back to `open`. No automatic resolving (Call 10,
  designer's call: "Claude touched the lines" is not "the remark was addressed",
  and a wrong auto-resolve hides feedback).
- Each sent note links to the chat turn it was sent in (`sends[].turn`), so the user
  can read Claude's numbered reply. Whether the reply also shows on the note is
  Question 3.

### Plan review

Today the plan arrives as an ExitPlanMode card with the full markdown, Approve and
Deny with a reason.

- The card gets "Review plan" which opens the plan as a document view (full height
  on the session page, `MdastViewer`). Notes anchor to **blocks** (paragraph, list
  item, heading, code block): hover or tap a block, "+ Note". Block anchoring works
  the same with a mouse and a thumb, so plan review is identical on the phone (Call
  11, designer's call). Anchors use the block's source lines and text as the quote.
- The card shows "2 notes on this plan" once there are any, and its actions become
  **Approve**, **Revise with notes**, and **Deny...**.
- "Revise with notes" builds the same prompt format (plan items only, header "Plan
  notes (2). Please revise the plan to address them, then present it again.") and
  shows it in the place where it will go, for the user to read and send. Where that
  is (the plan card's reason box, or the composer acting as the reply to the plan) is
  Question 1, because a normal composer Send queues behind a pending approval.
- When the plan is answered (approved, denied, revised) its notes are marked sent
  (if sent) and stay in the file; a revised plan has a new `planHash`, so old plan
  notes show in the tray under that plan's title, not on the new plan.
- Plans that were already approved can still be opened from their card in history
  and noted; those notes go through the normal send sheet.
- Codex: no plan mode yet, so plan review is Claude-only (as in the parent spec).

### Turn rows after a reopen (prerequisite)

Open follow-up: turns loaded from history get no turn-end row, so no Review or Undo.
This phase rebuilds them: when the proxy loads history, it lists
`refs/ugly-code/<sid>/turn-*` and emits a `turnEnd` item after each turn that has a
`turn-<n>-end` ref (paths from the turn diff). Turns without refs get no row (the
session was started outside ugly-code, or the snapshot failed).

### Phone

- **This phase:** the tray (as a bottom sheet), the send sheet (target is the
  current session, "New session" excluded), the composer chip and batch marking,
  resolving and editing notes, and full plan review (block notes, Revise with notes)
  because plan cards are already on the phone.
- **Relay:** add computer-level methods `notes.list` (by session's repos, returns
  open and sent notes with their cached anchors and quotes, capped to the 90 KB
  frame; paged by file if larger), `notes.add` (plan and general notes only from the
  phone in this phase), `notes.update`, `notes.resolve`, `notes.markSent`, and
  `notes.prompt` (the index task builds the prompt text so desktop and phone produce
  exactly the same string). Each is checked like `start`: the computer belongs to the
  caller and Phone access is on. Note text and code quotes pass through the relay
  like chat text already does (never stored, never logged).
- **Later (with phone Code/Changes from the unattended-desktop design):** line notes
  on the phone. The note card, editor and anchoring are built as shared components
  now so that phase only wires them in. Touch: long-press a line, drag handles to
  extend, "Note". Whether to pull this forward is Question 4.

### Codex

Notes, markers, the tray and the send sheet are harness-neutral and work for Codex
sessions at once (the prompt is plain text). Plan review waits for Codex plan mode.

## Forks: not in this phase

The parent spec groups "plan review and forks". Forks are moved to their own phase
(Call 12, designer's call), because:

- They share almost nothing with notes: forks are session branching (SDK
  `forkSession`), a compare view, "Keep A / Keep B", and interplay with Claude's
  worktrees; notes are a local file, anchoring and a composer pre-fill.
- Codex fork support is still an open question in the parent spec.
- Review is already a full phase, and its pieces (anchoring, prompt builder) are what
  a compare view would reuse ("Diff A against B" with notes on it).
- Notes are per repo, not per session, so forks get notes for free later.

The plan card keeps only Approve, Revise with notes and Deny in this phase; "Fork"
appears when forks land.

## Calls made (designer's calls, to check)

1. Notes file keyed by the git common dir, so worktrees share one file. Notes made in a worktree survive its merge.
2. Caps: quote 40 lines / 4 000 chars, text 4 000, 500 notes per file, prompt warning at 40 000 chars. Keeps phone calls under 48 KB.
3. Resolved notes kept 30 days. Useful history without clutter.
4. The stored quote is never rewritten (except a rename). It is the record of what the user meant.
5. Mod-Shift-M adds a note on a selection (plain `N` too in read-only Changes). A bare letter would type into the editable Code view.
6. Markers are `@claude` and `@ai` in any common comment syntax. Same habit across harnesses.
7. A marker sends the code under it up to a blank line, max 30 lines. Comments describe the block below.
8. Send sheet ticks everything open by default. The usual intent is "send all".
9. Notes pre-fill appends to a non-empty composer. Never destroy a half-written message.
10. No automatic resolve; "changed after you sent this" is only a hint. Touched lines are not proof of a fix.
11. Plan notes anchor to markdown blocks. Same interaction on desktop and phone.
12. Forks move to their own phase. Unrelated machinery, open Codex question.
13. The index task builds the prompt (`notes.prompt`) for both desktop and phone. One string, one place to test.
14. Rebuilding turn-end rows from refs is part of this phase. Review is the entry point to diff notes.

## Questions for the user

1. **How does "Revise with notes" send on a pending plan?** A normal composer Send
   waits behind the pending plan approval, so it cannot just use the composer as is.
   - (a) The plan card's own reason box is pre-filled with the notes; the user reads
     it and presses "Send for revision" (this is the plan's Deny-with-feedback).
   - (b) While a plan is waiting, the composer becomes the reply to the plan: notes
     pre-fill the composer, and its Send button reads "Send (revise plan)" and
     answers the plan with that text. Typing in the composer without notes does the
     same, like "No, keep planning" in the CLI.
   - Build impact of (b): while an ExitPlanMode approval is pending, the composer's
     Send calls the proxy's existing `answer` (deny with the text as the message)
     instead of `send`; the phone already has `answer`, so it works there too.
   - Recommendation: (b). It keeps "pre-fill the composer, press the normal Send"
     true everywhere, and lets the user revise a plan with plain words too.
2. **What happens to a typed `@claude` comment once it is sent?**
   - (a) Leave it; ugly-code dims it as "sent" and offers "Remove answered comments"
     (one click, the user's own edit).
   - (b) The prompt asks Claude to delete each marker comment when it has handled it.
   - (c) Leave it and do nothing; the user deletes it by hand.
   - Recommendation: (a). The user's file only changes when they say so, and a
     learner may want to keep the question next to the code for a while.
3. **Should Claude's answer to each note show on the note?**
   - (a) No: the note links to the chat turn, and the answer is read there.
   - (b) Yes: ugly-code finds Claude's numbered reply ("2. ...") in the next turn and
     shows that paragraph under the note, making each note a two-message thread.
   - Recommendation: (a) now, (b) as a follow-up. (b) is nice for learning but depends
     on Claude following the numbering, and a mis-split reply on the wrong note is
     worse than a link.
4. **Phone line notes: now or with phone Code/Changes?**
   - (a) This phase: phone gets tray, send, edit, resolve and plan notes; adding notes
     on code lines comes when phone Code/Changes lands (unattended-desktop design).
   - (b) Pull read-only phone Changes into this phase so the phone can note diff lines
     now.
   - Recommendation: (a). Phone Changes needs diff relaying and paging that the
     unattended-desktop phase already plans; the note components are built shared so
     it is wiring, not a redesign.

## Left to the builder

- Index task operation names and payloads beyond those listed; how views learn of a
  new `rev` (listen stream or poll).
- The repo-key hash details, temp-file naming, `.bak` handling (copy `seen.ts`).
- CodeMirror line-widget and gutter implementation; the diff gutter "+" and range
  drag in Changes; exact card styling within the light theme.
- The comment-syntax table for markers and the `git grep` pattern details.
- Paging `notes.list` over the relay when a repo has many notes.
- Task order inside the phase. Suggested: (1) turn rows from refs; (2) notes store,
  schema and `reanchor` with unit tests; (3) notes in Changes and Code; (4) tray, send
  sheet, prompt builder, composer chip and `markSent`; (5) markers; (6) plan review;
  (7) phone relay methods and phone UI; (8) e2e: add notes on a turn diff, edit the
  file so lines move, send, check the composer text byte for byte, press Send, check
  notes are `sent`.
- Tests to keep: `reanchor` on exact / moved / duplicate quote / fuzzy / detached /
  rename; prompt builder snapshots (including fences inside quoted code, removed
  lines, detached notes, multiple repos); `markSent` only after an accepted send;
  file corruption recovery; relay ownership checks for every new method.

## Deferred: learning mode

Still not built. This phase makes the unstructured version work end to end: ask
"what are the steps to build a chat app?", write code, leave `@claude` comments or
notes asking for design feedback, send them, read the numbered answers. A structured
mode (stubs, hints, "Check my code") would build on the same notes and prompt format.
