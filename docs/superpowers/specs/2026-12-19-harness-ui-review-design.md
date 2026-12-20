# Harness UI: Review (`@ai` comments, send, outcomes, plan review)

Date: 2026-12-19
Status: Draft. The user's answers to the first draft are recorded below and this
version is rebuilt around them; no open questions remain.
Parent spec: `2026-12-19-harness-ui-redesign-design.md` (section "Notes (review
comments)", "Plans and forks", goal 9). Follow-ups: `plans/2026-12-19-harness-ui-phase-1-followups.md`.
This design **replaces** the parent spec's "Notes (review comments)" section (the
`~/.ugly-code/reviews/<repo-key>.json` notes file is dropped).

## Why

ugly-code's promise is "the harness writes the code, ugly-code makes it easy to look
at the result and send considered feedback back". Phase 1 shipped the looking part
(turn snapshots, Changes with scopes, Code view, Explain/Ask on a selection, commit,
ExitPlanMode cards). What is missing is the considered feedback: today every remark
is a one-off chat message typed while reading.

Review makes feedback a comment in the code itself: `// @ai make this a hook`,
`# @ai why is this slow?`, `<!-- @ai add Windows steps -->`. Every language already
has comments, every coding agent can read and delete them, git already tracks them,
and they move with the code for free. ugly-code's job is to make adding them one
click from any diff or file, list them, send one clean message asking the agent to
handle them, and show what happened to each one.

## Decisions by the user (binding)

From the original brief:

1. Feedback is not sent when written; it can be worked on across sessions. Sending
   pre-fills the composer; the user reads exactly what will go and presses Send.
2. Users write code themselves and ask for feedback on it, including unstructured
   learning. Learning mode is noted, not built.
3. Either the user or the agent may commit. Worktree contention is the agent's job.
4. Local state lives under `~/.ugly-code/`; nothing goes to ugly-code's server.
5. One background proxy task per active session; any number of webviews; no
   read-only mode.
6. Light, calm, minimal look; amber only for "needs you"; no em dashes anywhere.
7. Phone parity matters.

Answers to the first draft (2026-12-19):

8. **The marker is `@ai`** (only), so it works for every coding agent: Claude now,
   Codex later.
9. **Comments live in the files, in each language's own comment syntax. There is no
   notes file.** No `~/.ugly-code/reviews/`, no quoted-line anchoring, no per-repo
   JSON. Git and the files are the only storage.
10. Adding feedback from a diff, the Code view or the phone means ugly-code inserts an
    `@ai` comment into the file at that spot. The user can also just type one.
11. Sending is a short message asking the agent to handle the listed `@ai` comments,
    with instructions and an exact reply format, so ugly-code can parse the reply
    and show each comment's outcome. Still pre-filled into the composer.
12. **The agent deletes each `@ai` comment once it has handled it** (first-draft Q2,
    option b).
13. **A pending plan is revised through the plan card's own feedback box**, "Send for
    revision" (first-draft Q1, option a). Plans are not files; plan feedback is
    typed text.
14. Outcomes are shown in the UI (first-draft Q3), via the reply format, with a
    graceful fallback when the reply does not parse.
15. Phone feedback uses the same mechanism (first-draft Q4).

## Goals

1. Add an `@ai` comment at any line from Changes (any scope), Code, or the phone, in
   the file's own comment syntax, in one step.
2. A live list of the open `@ai` comments in the session's repos (the tray).
3. A send sheet that picks which comments go and puts one clear, exact message in the
   composer. The user presses Send.
4. After the agent's turn, each sent comment shows its outcome (done, answered,
   declined, needs you) with the agent's one-line reply, checked against the files.
5. Plan review through the plan card's feedback box, with an easy way to quote a part
   of the plan.
6. Phone: list, add, edit, remove and send `@ai` comments in this phase.
7. Turns reopened from history get their Review and Undo row back (open follow-up).

## Non-goals

- Any stored notes outside the files (user decision 9).
- Forks and the compare view (moved to their own phase, see "Forks").
- Learning mode (deferred; this phase makes the unstructured version work).
- Comments on images, binaries or plain JSON (see "Files without comments").
- A review bot: ugly-code never writes comments on its own initiative.
- Teaching other sessions' agents to ignore `@ai` comments they come across.

## Anti-goals (failure even if it works)

- Anything reaches the agent without the user having seen the exact text.
- ugly-code inserting a comment that breaks the file (a `//` line inside JSX markup,
  a comment in plain JSON, a comment that splits a string).
- Sending `@ai` comments someone else wrote (a cloned repo, a teammate's commit)
  without the user deliberately choosing them. A repo comment is otherwise a prompt
  injection with the user's permissions.
- An outcome card that claims "done" while the comment is still in the file, without
  saying so.
- IDE-style review chrome. The default is the code, a quiet highlight on `@ai`
  lines, and one small tray pill. Amber stays "needs you" (session waiting), not
  "an agent asked something in a reply".

## Constraints and verified facts (from the code on main, 803585b)

- Composer pre-fill: `prefillComposer(sessionId, text)` in
  `client/harness/ui/sessionController.ts` is a per-webview bus and **replaces** the
  text; `SessionPage` has a `pendingPrefill` path that switches to Chat first. The
  proxy knows nothing about drafts, so a desktop pre-fill does not reach the phone.
- `SessionProxy.send` queues a message while the session is running or in
  `needs_you`.
- ExitPlanMode renders in `QuestionCards.tsx` as the full plan (`MdastViewer`) with
  Approve and "Deny..." plus a reason box; the reason goes back as the denial.
- Code view (`CodeView.tsx`, `CodeMirrorFileEditor`) is editable while a session
  runs. Saves follow `editableFile.ts`: write only inside the session folder by real
  path (`containment.ts`), read-only for bytes the editor cannot round-trip (invalid
  UTF-8, BOM, CRLF), confirm before overwriting a file whose mtime moved. The
  selection bar has an input, Explain and Ask (`askAboutSelection.ts` builds the
  prompt: repo-relative paths, fences sized to the code, language by extension).
- Changes (`ChangesView.tsx`) has scopes (turn, session, uncommitted, commit),
  per-file "reviewed" checkboxes, a commit modal and "ask Claude to commit"; diffs are
  parsed by `diffModel.ts` with `oldNo`/`newNo` per line.
- Turn snapshots `refs/ugly-code/<sid>/turn-<n>` and `turn-<n>-end` are immutable;
  `TurnEndRow` shows Review and Undo (absent on the phone).
- The `harness-index` task (one per desktop) runs git for the views
  (`readScopeDiff`, `listRecentCommits` in `indexClient.ts`).
- Phone relay (`shared/harness/remote.ts`): computer methods `list`, `start`; session
  methods `attach`, `send`, `answer`, `interrupt`, `ping`. Calls capped at 48 KB,
  frames at 90 KB. The phone has chat only today; the unattended-desktop design adds
  read-only Code and Changes later.
- Sessions may span several repos (`sessionRepos.ts`).
- `@ai` is also the start of real npm scopes (`@ai-sdk/openai`) and appears in
  emails and URLs, so a bare text search over-matches.

## Approaches

**A. Notes in a local JSON file per repo, anchored by quoted lines (rejected by the
user).** The first draft. It kept the repo untouched and could note deleted lines,
commits and plans, but it needed its own store, a writer task, a re-anchoring
routine with four states, and a relay API for the phone. The user rejected it: code
comments already exist in every language, move with the code, survive commits and
work for every agent with no extra machinery.

**B. `@ai` comments in the files, read live with git grep, one message to handle
them, a parseable reply (chosen).** Storage, anchoring, history and sharing between
worktrees come from git. ugly-code adds: inserting a comment in the right syntax,
finding open comments, the message, and parsing the outcome. Costs: comments show in
`git status` and diffs (they are real edits by the user), can be committed before
they are handled, and repo comments written by others must not be sent blindly.

**C. Instructions installed once (an `AGENTS.md` / `CLAUDE.md` rule or a skill)
instead of in each message.** Shorter messages, but it writes ugly-code's protocol
into the user's repo or config, differs per agent, and the user would not see the
instructions that drive the reply. Rejected; the instructions travel in the message
(Call 9).

## The design

### What counts as an `@ai` comment

- A line where a comment opener is followed (after optional spaces) by `@ai` and then
  a space, a colon, or end of line. Openers: `//`, `#`, `--`, `;`, `%`, `/*`, `{/*`,
  `<!--`. The text after `@ai` (and an optional `:`) is the comment body.
  `@ai-sdk/...`, `foo@ai.dev` and `"@ai"` without an opener do not match.
- **Continuation:** following lines that are the same single-line comment kind with
  no code (`// more text`) belong to the comment; a block comment (`/* ... */`,
  `<!-- ... -->`, `{/* ... */}`) runs to its close. Capped at 20 lines.
- **What it is about:** the code right below it (up to the next blank line), or the
  whole file when it is at the top of the file before any code. This is a convention
  told to the agent, not something ugly-code enforces.
- **Inside strings:** a match inside a string literal (for example a test fixture
  containing `"// @ai ..."`) is possible because the scan is line-based. Call 1
  (designer's call): accept it; the send sheet shows every comment's text and file,
  so the user unticks the odd one, and a full parser per language is not worth it.

### Comment syntax by file type (Call 2, designer's call)

A table in `shared/harness/aiComments.ts`, by extension and well-known file names:

| Files | Inserted as |
| --- | --- |
| ts, js, mjs, cjs, go, rs, java, kt, swift, c, h, cpp, cs, dart, php, scss, less, jsonc, json5 | `// @ai ...` |
| tsx, jsx | `// @ai ...`, or `{/* @ai ... */}` when the target line is inside JSX markup (it starts with `<`, `</`, `{` or the line above ends a JSX tag) |
| py, rb, sh, bash, zsh, yaml, yml, toml, r, pl, Dockerfile, Makefile, .gitignore, .env.example, ini, conf | `# @ai ...` |
| sql, lua, hs | `-- @ai ...` |
| css | `/* @ai ... */` |
| md, mdx, html, htm, xml, svg, vue and svelte templates | `<!-- @ai ... -->` (vue/svelte use `//` inside `<script>`) |
| clj, lisp, el, asm | `; @ai ...` |
| tex, erl, m (matlab) | `% @ai ...` |
| tsconfig*.json, jsconfig.json, .vscode/*.json, devcontainer.json | `// @ai ...` (JSONC) |

- The inserted line copies the target line's indentation.
- Multi-line text typed in the UI becomes continuation lines (`//` kinds) or one
  block comment (block kinds). A `*/` or `-->` in the text is broken up (`* /`,
  `-- >`) so the comment cannot close early.
- Unknown extensions: the UI offers the openers above as a one-time pick ("How do
  comments start in this file?"), not remembered (no local file).

### Files without comments (Call 3, designer's call)

Plain JSON, lockfiles, CSV, images, PDFs, binaries and files the editor treats as
read-only (`editableFile.ts` rules) get no inserted comment. Their "Add @ai comment"
action is replaced by **Ask in chat**: it pre-fills the composer with the path, line
and selected text (the existing `selectionPrompt`), for the user to finish and send.
Why: writing a comment would break the file, and a sidecar store is exactly what the
user ruled out.

### Adding a comment

One action, "Add @ai comment", in three places. It opens a one-line input (grows to a
few lines) anchored at the line; Enter (Cmd/Ctrl-Enter for multi-line) inserts.

- **Code view.** The selection bar gains "@ai" next to Explain and Ask; also a "+"
  in the gutter on hover. Keyboard: Mod-Shift-A with a selection (Call 4,
  designer's call: Code is editable, so a bare letter would type into the file). The
  comment goes **above the first selected line**; for a range of more than one line
  it ends with ` (next N lines)` so the agent knows the extent. It is inserted
  through the editor so it joins the editor's undo. If the buffer had no unsaved
  edits it is saved right away with the normal save rules; if it did, the comment
  stays in the buffer with "Save to include it" (never save the user's unfinished
  edits for them). Inserts from the tray, Changes or the phone go through the index
  task; an open editor on that file then shows its existing "This file changed on
  disk" banner.
- **Changes view.** "+" in the gutter on hover of any line, click or drag a range.
  The insert targets the **working file**:
  - Uncommitted scope, or a turn/session scope whose end side equals the working
    tree for that file: the line numbers map directly.
  - Otherwise (a past turn, a commit): find the target line's text in the working
    file, using the two lines around it to choose between repeats. If found, insert
    there; if not, say "This code is no longer in the file" and offer Ask in chat.
- **Deleted lines** (the `-` side of a diff): the comment goes at the place the lines
  were removed (above the next surviving line), with the first removed line quoted:
  `// @ai (about removed: "const cache = new Map()") bring this back?` (quote cut at
  60 characters). Call 5, designer's call: the gap is the only place in the file that
  refers to the deletion.
- **Typing one by hand** anywhere, in any editor, works the same; ugly-code finds it
  on the next scan.

**Safety of every insert** (desktop and phone): one narrow operation
`insertAiComment { repo, path, beforeLine, expectLine, text }` run by the index task:
the real path must be inside one of the session's repos, not gitignored, editable by
the `editableFile.ts` rules, under 2 MB; `expectLine` (the target line's current
text) must still match, or the insert is refused with "The file changed; reload and
try again". It writes with the file's own line endings. A matching
`removeAiComment` / `editAiComment` exist for the tray and the phone and refuse
unless the comment lines are unchanged.

**Who writes (Call 15, designer's call).** The `harness-index` task performs every
insert, edit and remove (it already has the native fs facade); the phone's writes go
through it over the existing phone link. Each write: read the file and its mtime,
check `expectLine` (or the unchanged comment lines), write a temp file in the same
directory, check the mtime again, atomic rename. An mtime change between read and
write refuses with "File changed, try again". Open Code views on that file take
their normal changed-on-disk path. (The Code view's own selection insert edits its
buffer and saves through the editor's existing save path, as described above.)

**While the agent is running** inserts are allowed (Call 6, designer's call: the
user wants to queue feedback while it works). The agent's edit tools re-read a file
that changed under them. A comment added mid-turn lands inside that turn's diff, so
by Call 16 it starts unticked as "Added by the agent"; the user ticks it (there is
no local record of who inserted it, by design).

### Finding comments: the tray

- **Scan:** the index task runs, per session repo,
  `git grep -n -I -F --untracked -e '@ai' -- . ':!*.min.*' ':!**/vendor/**' ':!**/third_party/**' ':!**/pnpm-lock.yaml' ':!**/package-lock.json' ':!**/yarn.lock' ':!**/Cargo.lock' ':!**/poetry.lock'`
  then applies the comment regex in JS. `--untracked` adds new files but still skips
  gitignored ones (node_modules, dist and build output are normally ignored). Name
  lockfiles exactly: a `*lock*` glob would also drop `clock.ts` and `block.tsx`. Timeout 10 s; past 500 matches it
  stops and says so. Outside a git repo it scans only the session's assets.
- **When:** on opening the tray, on turn end, after an insert/edit/remove, when the
  session page regains focus, and every 30 s while the tray is open. No cache file;
  results live in memory in the view.
- **Who wrote it:** for each match the index task asks git whether the line is
  uncommitted (working tree differs from HEAD at that line, via
  `git diff -U0 HEAD -- <files>`) or committed, and for committed lines the author
  (`git blame -L n,n --porcelain`, only for those lines). It also checks whether the
  agent introduced it: the line falls in an added hunk of any of this session's turn
  diffs (`turn-<n>` to `turn-<n>-end` refs, mapped to the current line by the
  comment's text), or the file was written by the agent through a tool call this
  session (the session's assets list). This drives the default ticks (see "The send
  sheet").
- **Identity (Call 18, designer's call):** a comment is identified by its absolute
  path plus line. The repo-relative form is for display and the message only.
  Multi-repo sessions map every path by absolute path, never by a relative one.
- **The tray:** a small neutral pill bottom right of the session page, "4 @ai"
  (hidden at zero). It opens a panel (desktop) or bottom sheet (phone): comments
  grouped by repo and file, each row `path:line`, the body, and a muted origin line
  ("yours, not committed" / "committed by Sam, 3 days ago"). Row actions: open (Code
  view at the line), edit, remove. If a comment was in a message sent in this session
  and is still there, the row shows that outcome ("Needs you: Postgres or SQLite?").
  One primary action: "Send to <agent>".
- Code view highlights `@ai` lines (soft indigo background on the comment lines);
  the file tree shows a count per file.

### The send sheet

A popup (`router.openPopup`, transient):

1. **Which comments.** Every found comment with a checkbox. A comment starts
   ticked only if it is (uncommitted, or committed by the current git user per
   `git config user.email`) **and** was not introduced by the agent (see "Who wrote
   it"). Everything else starts unticked, labelled "Added by the agent" or "Written
   by others". The sheet always shows the full text of every ticked comment, not a
   cut preview. Calls 7 and 16, designer's calls: `@ai` comments are instructions
   with the user's permissions; ones the user did not write themselves (another
   author, or the agent, which could plant one from a fetched page or a dependency)
   must be a deliberate tick.
2. **Scope filter:** "All in repo" (default), "Files changed in this session" (turn
   snapshots or the session's assets), "This file" (when opened from Code). Call 8,
   designer's call: the list makes the cost visible and the scan is one git grep, so
   the whole repo is the honest default; the filters cover big repos.
3. **Target session:** this session by default; other sessions in the repo, or "New
   session". Picking another session opens that session and pre-fills its composer
   there; "New session" opens the new-session flow with the text as the first
   message draft. Never auto-sent (Call 17, designer's call).
4. **The exact text**, read-only with "Edit text". A size line warns past 40 000
   characters (the phone's 48 KB call limit).

"Put in chat box" closes the sheet and pre-fills the composer. If the composer has
text, the message is appended after a blank line (Call 10, designer's call: never
lose a half-written message; the undo pre-fill keeps replacing). Nothing is sent
until Send.

### The message

Short list first, fixed instructions after. Numbered, each with location and the
comment's own text, so the agent can find it even if lines moved, and the reply can
refer to numbers.

````text
Please handle these @ai comments. Each one is a request or a question from me,
written as a code comment about the code right below it.

1. server/rooms.ts:44 "Why a Map here and not the DB? Is this safe with two servers?"
2. client/Chat.tsx:12 "make the socket a hook"
3. README.md:5 "add setup steps for Windows"

How to handle them:
- A request: make the change, then delete the comment.
- A question: answer it in your reply, then delete the comment. Change code only if
  the answer shows a bug I would want fixed, and say so.
- If you think it should not be done: leave the comment and the code as they are,
  and say why.
- If you need a decision from me: leave the comment and ask.
- Only touch the @ai comments listed here; leave any others. Do not commit unless a
  comment asks you to.
- End your reply with this block, one entry per number:
```ai-comments
[{"n":1,"status":"answered","reply":"..."},{"n":2,"status":"done","reply":"..."}]
```
status is one of: done, answered, declined, needs_you. reply is one or two
sentences: what you changed, your answer, why not, or your question.
````

- Call 9, designer's call: the instructions go in every message. Any agent follows
  them with no setup, they survive `/clear` and compaction, and the user sees
  everything the agent is told.
- Paths are shown repo-relative to the target session's cwd when inside it, else
  absolute; ugly-code keeps the absolute path behind each number (Call 18).
  Bodies over 300 characters are cut with "(continues in the file)". Continuation
  lines are joined with spaces.
- The first line is fixed text and the list format is fixed, so ugly-code can
  recognise a sent message in the transcript (see "Outcomes").
- The same builder function (`aiCommentsMessage` in `shared/harness/aiComments.ts`)
  runs on desktop and phone, so both send the same string.

### Question vs request (Call 11, designer's call)

The agent decides from the wording, as a person would. Questions are answered in the
reply and the comment deleted (user decision 12); the answer stays readable in the
outcome card and in the chat. A question that reveals a bug is answered and the fix
is offered, not made silently, unless the comment also asks for it. Declined and
needs-you comments stay in the file and so stay in the tray; the user answers by
editing the comment (`// @ai yes, use Postgres`) and sending again.

### Outcomes (no new storage)

Everything is derived from the transcript (already on disk) plus a fresh scan:

- **Recognising a sent message:** a user message whose first line is the fixed
  first line; the numbered lines are parsed back into `{ n, path, line, body }`.
- **Anchor (Call 19, designer's call):** the sent user message (its user-turn id) is
  the anchor. A queued message anchors on when it is actually sent, not when it was
  queued.
- **Parsing the reply:** the first assistant text after the anchor that contains a
  fenced block with info string `ai-comments`, looking only within that turn, up to
  the next user message. No block by then: the scan fallback below. Its JSON is
  checked with zod
  (`[{ n: number, status: 'done'|'answered'|'declined'|'needs_you', reply: string }]`).
- **Checking against the files:** after the turn, a scan looks for each sent comment
  (same path, same body; else same body anywhere in the repo, for moved files).
  `done`/`answered` with the comment still present shows "Still in the file";
  `declined`/`needs_you` with the comment gone shows "Comment was removed".
- If the user edited the list lines before sending so they no longer parse, the
  message is treated as a normal message (no outcome cards).
- **Fallback:** no block, bad JSON, or numbers missing: each comment shows only the
  file-based result ("Removed" or "Still in the file"), plus a muted line "The reply
  had no summary block; read it above". The reply text itself always renders.
- **Display:** in chat, the sent message renders as a compact card ("3 @ai comments
  sent", the list, "Show full text"); the reply's `ai-comments` block is replaced by
  an outcome list: one row per comment with `path:line`, the body, a status pill
  (Done, Answered, Declined, Needs you; neutral and indigo tones, no amber), the
  reply, and links to the file in Code and to the turn's diff. The `TurnEndRow`
  summary adds "2 done, 1 needs you". The phone renders the same cards.
- Because it all comes from the transcript, reopened sessions show outcomes too.

### Committing with open comments

The commit modal lists `@ai` comments in the files being committed ("2 @ai comments
will be committed") with "Commit anyway" (Call 12, designer's call: a warning, not a
block; the user may want to commit work in progress). When the agent commits, the
instructions already tell it to delete handled comments and only commit when asked.

### Plan review (user decision 13)

- The ExitPlanMode card has two actions: **Approve** and **Send for revision** (the
  existing deny-with-reason, renamed). Empty text is allowed and means "keep
  planning". Plain Deny is removed; to abandon a plan the user presses Stop (Call
  20, designer's call: a plan with no feedback is still a request to keep planning,
  and Stop already ends the turn).
- "Send for revision" opens the feedback box. Tapping or selecting any block of the
  rendered plan (heading, paragraph, list item, code block) offers "Quote", which
  adds `> <block text>` and a blank line to the box, so feedback can point at parts
  of the plan. The box text is kept in the view's `sessionStorage` keyed by the
  tool-use id, so a reload does not lose it (Call 13, designer's call: the plan is
  pending in the proxy anyway; no local file).
- The user reads the box and presses Send for revision; the text goes back as the
  denial message, and Claude revises and presents the plan again. Works the same on
  the phone (the plan card is already there and `answer` is already relayed).
- Codex has no plan mode yet; plan review is Claude-only.

### Phone (Calls 14 and 21: required in this phase)

The user wants to do all coding from the phone, so the phone work is required for
this phase, not a cut line. It is ordered last in the build because it reuses every
desktop piece. The narrow write keeps it cheap:

- **Relay methods** (computer level, same ownership and Phone-access checks as
  `start`): `aiComments.list { sessionId }` (the scan result, paged to fit 90 KB),
  `aiComments.insert`, `aiComments.edit`, `aiComments.remove` (the index task's
  operations above, with the same `expectLine` checks), `aiComments.message` (the
  builder output for the ticked set), and `file.read { sessionId, path }` (text files
  inside the session repos only, capped at 256 KB, read-only).
- **Phone UI:** the tray as a bottom sheet; the send sheet; outcome cards in chat;
  and a plain read-only file view reached from any file link in chat, any tray row,
  or an outcome row. Long-press a line, "Add @ai comment", type, done. No tree, no
  diffs, no editing beyond `@ai` comments; full phone Code and Changes stay in the
  unattended-desktop phase and reuse these pieces.

### Turn rows after a reopen (prerequisite)

Open follow-up: turns loaded from history get no turn-end row, so no Review or Undo.
When the proxy loads history it lists `refs/ugly-code/<sid>/turn-*` and emits a
`turnEnd` item after each turn that has a `turn-<n>-end` ref (paths from the turn
diff). Turns without refs get no row.

### Codex

Comments, the tray, the message and outcomes are plain text and work for Codex
sessions once Codex sessions exist. Plan review waits for Codex plan mode.

## Forks: not in this phase

Forks (SDK `forkSession`, compare view, Keep A / Keep B, worktree interplay) share
nothing with comments, Codex fork support is still open in the parent spec, and the
Review phase is full. They get their own phase. `@ai` comments live in the files, so
a fork's worktree carries them with no extra work. The plan card gets "Fork" when
forks land.

## Calls made (designer's calls, to check)

1. A line-based match can hit `@ai` inside a string; accepted, since the user sees and ticks every comment.
2. The syntax table above, with a JSX-aware form for tsx/jsx and JSONC for known config files. Inserts must never break a file.
3. Files without comments (plain JSON, binaries, read-only files) get "Ask in chat" instead. No sidecar storage.
4. Mod-Shift-A adds a comment from a selection in Code. Code is editable, so no bare key.
5. A comment on deleted lines goes at the gap with the first removed line quoted. The only place that refers to the deletion.
6. Inserts are allowed while the agent runs. Users queue feedback while it works.
7. Comments by other authors are unticked by default. Repo comments are otherwise a prompt injection.
8. Default scope is the whole repo, with "changed in this session" and "this file" filters. One git grep, cost visible in the list.
9. Instructions go in every message. Agent-neutral, survives compaction, fully visible.
10. The message is appended to a non-empty composer. Never lose a half-written message.
11. The agent tells questions from requests by wording; declined and needs-you comments stay in the file. The tray keeps them visible until answered.
12. Committing open comments warns, does not block. Work in progress is legitimate.
13. Plan feedback draft is kept in sessionStorage. Survives a reload without a local file.
14. Phone gets list, insert, edit, remove, send and a read-only file view in this phase. The write is narrow and cheap.
15. The harness-index task does every insert/edit/remove (phone writes too, via the phone link): read, check mtime and expectLine, temp file in the same dir, atomic rename; an mtime change refuses with "File changed, try again". One writer with the fs facade, no torn files.
16. A comment starts ticked only if uncommitted or committed by the user AND not introduced by the agent (in a hunk of this session's turn diffs, or in a file the agent wrote by tool call); those start unticked as "Added by the agent", and ticked comments always show in full. Uncommitted is not proof the user wrote it.
17. Another target session is opened with its composer pre-filled; "New session" opens the new-session flow with the text as the first draft; never auto-sent. The user always presses Send.
18. A comment's identity is absolute path plus line; repo-relative paths are display only. Multi-repo sessions stay unambiguous.
19. Outcomes anchor on the sent user message (queued ones on their actual send) and come from the first assistant text with an `ai-comments` block before the next user message; else the scan fallback. One deterministic rule.
20. The plan card has Approve and Send for revision (empty means keep planning); Deny is removed, Stop abandons. Two clear actions.
21. Phone work is required for this phase and built last. The user wants all coding from the phone.

## Questions for the user

None. The first draft's four questions are answered above (decisions 8 to 15), and
the remaining choices are designer's calls listed above.

## Left to the builder

- Exact regexes and the full extension table; tests per language for match and for
  insert (including JSX, vue/svelte sections, CRLF files, tabs).
- `git grep` / `git blame` batching and the uncommitted-line check for large repos.
- The relay payload shapes and paging; the index task operation names.
- Gutter "+" and range drag in Changes; the inline input; the Code view highlight.
- Rendering the `ai-comments` block as outcome cards in `Markdown.tsx` / chat items.
- Task order. Suggested: (1) turn rows from refs; (2) `aiComments.ts`: matcher,
  syntax table, insert/edit/remove text transforms, message builder, reply parser,
  all unit tested; (3) index task scan and narrow writes; (4) Code and Changes insert
  UI; (5) tray, send sheet, composer append; (6) outcome cards and file checks;
  (7) commit modal warning; (8) plan card Quote and Send for revision; (9) desktop
  e2e: insert from a turn diff, send, assert the composer text byte for byte, feed a
  scripted reply with and without the block, assert the outcome cards; (10) phone
  relay methods, file view and sheets, with their own e2e. The phone step is last
  but required for the phase (Call 21), not a cut line.
- Tests to keep: `@ai-sdk/...` and emails do not match; `*/` in typed text cannot
  close a comment; `expectLine` mismatch and an mtime change refuse; a comment in a turn-diff hunk starts unticked as "Added by the agent"; a queued message anchors on its real send; another author's committed comment
  starts unticked; parser fallback on missing and malformed blocks; "done" with the
  comment still present is flagged.

## Deferred: learning mode

Still not built. This phase makes the unstructured version work end to end: ask
"what are the steps to build a chat app?", write code, leave `// @ai is this a good
way to keep the socket?`, send, read the answer in the outcome card. A structured
mode (stubs, hints, "Check my code") would build on the same comments and reply
format.
