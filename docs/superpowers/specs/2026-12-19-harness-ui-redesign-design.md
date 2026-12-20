# ugly-code redesign: a UI layer for Claude Code and Codex

Date: 2026-12-19
Status: design approved for planning
Design canvas (screens): https://claude.ai/artifact/9w6v6kXWGnCB8MMWvFw4Q8

## Intent

ugly-code becomes a front end for existing coding harnesses (Claude Code and Codex)
running inside Ugly Studio. The harness writes the code. ugly-code makes everything
around that easy: seeing what the session produced (files, images, docs, prototypes),
reading clean diffs, understanding unfamiliar code, and sending considered feedback
back to the harness.

The in-house ugly-code harness stays in the repo but is no longer the priority. New
work targets Claude and Codex first.

Core flow: open a git repo, pick Claude or Codex, let it make the changes, then use
ugly-code to look at assets (hover preview, popup, Studio tab), review diffs scoped
to a turn or the whole session, leave notes, and send them back.

## Who it is for

- **Beginner.** Learning to code by building apps. Asks questions ("what are the
  steps to build a chat app?"), writes code themselves, and asks for feedback on
  that code. Needs plain-language explanations and a safe undo. Learning is
  unstructured: no lesson plans, just questions, own code, and notes.
- **Professional.** Large, difficult codebases; several sessions at once; a lot of
  exploratory design work to decide what to build. Needs an inbox across sessions,
  plan review before code, forks to try two approaches, and tools to understand big
  changes.

One app serves both, with features revealed as they are needed rather than two
modes. Multi-session features appear naturally once several sessions run.

## Goals

1. Run Claude and Codex sessions from ugly-code with a rich, structured UI.
2. Reload, close or switch device and reconnect to the **same running process**,
   including any question or approval that is waiting.
3. Push notification when a session needs an answer and no viewer is visible.
4. Use a session from a phone. Sessions always run on the desktop computer; the
   phone is a remote client at `https://code.ugly.bot/<computer>/<session>`.
5. Home page lists every Claude and Codex session on the computer, including ones
   not started from ugly-code, for quick resume.
6. Show usage: budget (5-hour and weekly windows), and disk used per session and in
   total. Claude and Codex store a lot of data per session; it must be visible
   during a session and on the home page.
7. Clickable assets everywhere: hover preview, popup, open in a Studio tab.
8. Diffs scoped to last turn, whole session, uncommitted, or any commit.
9. Notes on any line (your code, Claude's diff, a plan) that persist across
   sessions and are sent to the harness only when the user chooses, after seeing
   exactly what will be sent.

## Non-goals

- Storing session history on the server. Claude's and Codex's own local files are
  the source of truth; ugly-code adds only small local files of its own.
- Managing worktrees or contention between sessions on one repo. That is the
  harness's job.
- A structured learning mode (see "Deferred: learning mode").
- Making the ugly-code harness better (it keeps working; it is just not the focus).

## Anti-goals (failure even if it works)

- A UI that hides CLI features the user relies on, with no way back to them.
- A notes flow that sends feedback without the user seeing the exact prompt.
- A cluttered, old-school IDE look. The UI should be calm, modern, light by
  default, and show only what the developer needs to act on.
- Writing anything into the repo that the harness would then see in `git status`
  (review notes, snapshots as visible branches).

## Constraints and verified facts

- **Studio host tasks survive the page.** ugly-app's native contract has
  `task.start` / `task.enum` / `task.call` / `task.stop` with a `listen()` helper
  that returns the in-flight snapshot (`ugly-app/src/native/contract.ts`). Tasks are
  authored with `defineTask`. This is the reload-survival primitive.
- **Studio has built-in viewers** for markdown, images, video, audio, epub, text
  (with an editor) and PDF at `ugly-view://local/<path>`
  (`ugly-studio/electron/browser/file-viewers/`). Web pages are refused (403) by
  design, so a hosted app cannot open them today. **Needs a new ugly-app native
  channel** (for example `studio.openPath { path, mode: 'tab' | 'popup' }`), added
  in ugly-app and Studio, published, then consumed. No patches (workspace rule).
- **Session data on disk.** Claude: `~/.claude/projects/<cwd-slug>/<id>.jsonl`, a
  sibling `<id>/` folder (subagents, tool output), and `~/.claude/file-history/<id>`.
  Codex: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`. On the development Mac on
  2026-12-19: Claude 5.6 GB, Codex 4.2 GB, 16 Claude transcripts over 50 MB.
- **Slash commands in SDK / stream-json mode** (tested with Claude Code 2.1.118).
  The init message lists the available commands. Work: all skills and custom
  commands, `/clear`, `/compact`, `/context`, `/init`, `/review`,
  `/security-review`, `/usage`, `/insights`. Answer "isn't available in this
  environment": `/login`, `/mcp`, `/model`, `/doctor`, `/rewind`. `/usage` only says
  "using your subscription"; it does not return 5-hour or weekly numbers.
- Existing ugly-code pieces to reuse: Studio native fs/process/terminal access via
  `ugly-app/native`, `GitPanel`, `FilePanel`, `CodeMirrorFileEditor`,
  `InteractiveTerminal`, `editorLsp` (find callers), `SessionListSidebar`.

## Approaches considered

**How the harness is driven**

- **A. SDK by default, hand off to the real CLI when needed (chosen).** Claude via
  the Claude Agent SDK, Codex via `codex app-server`. Rich cards for edits, diffs,
  approvals, usage; good on a phone. CLI-only commands are covered by UI (model
  picker via the SDK's model switch, MCP status, rewind via our snapshots) or by a
  "Run in terminal" escape hatch (`/login`, `/doctor`, MCP auth). Handoff stops the
  SDK process and runs `claude --resume <id>` (or the Codex TUI) in a terminal owned
  by the session proxy; chat keeps updating read-only from the transcript file;
  switching back resumes in SDK mode.
- **B. Always the real CLI in a terminal, chat rebuilt from the transcript, approvals
  via hooks.** Full parity always, but input is keystroke injection, multiple-choice
  questions mean driving the TUI, it breaks when the TUI changes, and the phone is
  always a terminal. Rejected.
- **C. Improve the ugly-code harness.** Out of priority; kept as is.

**Where the process lives**

- One **session proxy per active session**, a Studio host task. It owns the harness
  process and all pending questions. Every UI (desktop webview, phone) is a client.
  Chosen because it is the only option where a reload or a closed webview keeps the
  same process and the same open question. Running the harness from the page was
  rejected (dies on reload).

## Architecture

### Session proxy (Studio host task)

- Started with `task.start`, id = harness session id. `task.enum` lists live
  proxies so the UI can reattach after reload.
- Owns one harness process at a time (SDK mode or terminal mode).
- Holds state the transcript file does not: pending approvals and questions
  (Claude's `canUseTool` promise stays open as long as needed), the partial message
  being streamed, per-turn snapshot refs, attached viewers and their visibility.
- **Attach** returns a snapshot (transcript tail, pending items, streaming state)
  then live events. Many clients may attach. A question is answered once; the first
  answer wins and other clients get a "resolved" event.
- **Visibility and push.** Each view (desktop webview or phone) reports whether it
  is visible and focused (`visible && hasFocus()`), on change and every 15 s; a
  "visible" report counts for 40 s. If a question has been waiting and no view has
  been visible and focused for 15 s, the computer link sends one push (ugly-app
  `app.pushSend`, only ever to the caller) linking to
  `code.ugly.bot/<computer>/<session>`: once per needs-you episode, at most once a
  minute per session. The push text carries no session content. A "done"
  notification is not built (it would be off by default). Decided 2026-12-19, see
  `docs/superpowers/plans/2026-12-19-harness-ui-remote.md`.
- **If Studio restarts**, proxies are gone; opening the session starts a new proxy
  that resumes the conversation (`resume: <id>` in the SDK), same history, new
  process.

### Remote (phone) access

Decided 2026-12-19 (plan: `docs/superpowers/plans/2026-12-19-harness-ui-remote.md`).
Studio's WebRTC relay is not used: it needs a device key in the OS keychain, which
a plain mobile browser does not have, and it exposes the whole desktop native API.
Instead:

- **Computer link.** The `harness-index` task (one per desktop) keeps one outbound
  WebSocket to the app's own server with the user's Studio session token, registers
  the computer (`harnessComputer { userId, name, lastSeen }`, the only server data),
  and forwards phone calls to the per-session proxy tasks (`native.task.call`,
  `native.task.listen`, which Studio forwards from a task to the host). It can also
  resume a session that has no proxy yet.
- **Relay.** Phone calls and desktop replies and events are `POST /api/remote*`
  requests; the server checks the computer belongs to the caller and pushes the frame
  to that same user's sockets only (one SessionDO per user on Workers, NATS on
  Node). Nothing is stored or logged. Events flow only while a phone holds a lease.
- **Identity.** `~/.ugly-code/computer.json` `{ id, name }`; id is a hostname slug
  plus random characters (stable), name defaults to the hostname and is editable on
  desktop Home. URL shape: `https://code.ugly.bot/<computerId>/<sessionId>`.
- **Phone pages.** Home (`/remote`, and `/` outside Studio when signed in) lists the
  user's computers and their sessions; the session page is chat only (approvals,
  questions, plans, composer, Stop, status). Code and Changes stay on the desktop
  for now. Touch-first layout with safe-area padding.
- **Who can use it.** Phone access is protected by the ugly.bot sign-in plus the
  desktop "Phone access" On/Off switch (off by default, kept in
  `~/.ugly-code/remote.json`), nothing more. Anyone signed in to your ugly.bot
  account can use this computer's sessions from a browser while this is on. The
  desktop says so in one line next to the switch. There is no per-phone pairing: an
  earlier allow-list of phones was removed on 2026-12-19 because it could be
  bypassed (relay frames reach every open socket of the user, and the phone chose
  its own device id), so it gave false assurance. Stronger protection would need
  real cryptographic pairing (a key the phone holds and the desktop verifies).

### Session discovery (home page)

- Scan the Claude and Codex folders above. Per session: repo (cwd), branch, title
  (first prompt or harness summary), harness, last activity, turn count, disk size
  (transcript plus its folders plus file history).
- Status comes only from our own proxies: Needs you, Working, Idle (a proxy task
  runs it) or Not running. Other processes are not detected.
- Every session opens by starting (or reusing) its one proxy task, resuming the
  transcript; any number of views attach to it. That includes sessions started
  outside ugly-code (a terminal, the IDE extension). There is no read-only view.
  If the outside process is still running, both may write (accepted, decided
  2026-12-19, replacing the earlier "watch only" design).
- Index cached in a local file (for example `~/.ugly-code/index.json`), rebuilt
  incrementally by mtime.
- Favorites (added 2026-12-19): a star on each Home row and in the session header; starred sessions sit in a Favorites group on top and under a Favorites filter, stored locally in `~/.ugly-code/favorites.json` by the index task and dropped when a session is deleted.

### Per-turn snapshots and diff scopes

- When a prompt is sent, record the working tree as a hidden commit (temporary
  index, `git write-tree`, `git commit-tree`) under
  `refs/ugly-code/<session>/turn-<n>`. Nothing visible in branches or `git status`.
- Scopes: **Last turn** (turn n to n+1 or working tree), **Whole session** (first
  snapshot to now), **Uncommitted**, **A commit**.
- "Undo this turn" restores files from the turn's snapshot (with a confirm).
- Snapshots are pruned when the session is deleted or after a retention period
  (builder's call).

### Assets ("made in this session")

Union of files touched by the harness's write and edit tools and anything new or
modified in `git status` since the first snapshot (catches files scripts create),
plus absolute paths outside the repo mentioned in tool calls. Images, markdown,
HTML, CSV, PDF and video get previews. Any file path in chat is a link: hover
preview, click for popup, modifier-click for a Studio tab.

### Notes (review comments)

- One local file per repo: `~/.ugly-code/reviews/<repo-key>.json`, outside the repo.
  Notes persist across sessions until resolved.
- A note targets: a line range in a working file (your own code), a diff line
  (optionally a commit), or a range in a plan or markdown document. Each stores the
  quoted snippet so it can be re-anchored when lines move.
- Entry points: select lines in Code, Changes or a plan and choose "Add note for
  Claude" (keyboard shortcut); or note a diff line inline.
- **Send flow.** A floating bar shows the open note count. "Review and send" opens a
  sheet: tick notes, see and edit the exact prompt, pick the target session
  (Claude or Codex), then "Put in chat box". The prompt lands in that session's
  composer; the user presses the normal Send. Nothing is sent automatically.
- Prompt format: numbered notes, each with `path:line`, the quoted code, the note
  text, and a closing ask to reply per number.

### Asking about code

Selecting lines in Code offers: an ask box (goes into **the same session's chat**,
with file and lines attached, because questions often turn into change requests),
Explain, Find callers, Add note. A chip on changed lines links to the turn and the
prompt that produced them.

### Sub-agents (added 2026-12-19)

Sub-agents are read-only sub-sessions. Every `Agent` / `Task` tool call (foreground,
background, nested) shows in the parent chat as a card: status (running, done, failed,
stopped), description, sub-agent type and model when known, elapsed time, tool-call
count and the latest activity line. Opening a card shows that sub-agent's message
history (prompt, tool calls, results, final report) with the normal chat rendering and
a breadcrumb back to the parent; the view is in the URL (`?agent=<toolUseId>`), so a
reload keeps it. There is no input to a sub-agent. A Stop button shows while one runs
live, through the SDK's `stopTask`. The session header shows how many sub-agents run
and lists them.

Sources: live, SDK messages that carry `parent_tool_use_id` (kept per sub-agent in the
proxy, never in the main chat) plus `task_*` system messages; from history, the
sub-agent's own transcript `<project>/<sessionId>/subagents/agent-<agentId>.jsonl`,
found through its `.meta.json` (`toolUseId`), read by the index task as a capped,
incremental stream. Background completion comes from `<task-notification>` records in
the parent transcript, which are status, not user messages.

### Usage and disk

- Context % and session disk in the session header (one compact badge, details on
  click). Budget for Claude and Codex on home.
- Budget source is **open** (see below). Fallback: compute from token counts in the
  transcripts against known plan windows.
- Home shows total session data and sessions over 50 MB, with a clean-up flow
  (delete old sessions' transcripts and folders, with confirmation and sizes shown).

### Plans and forks (professional)

- **Plan review.** When the harness produces a plan (plan mode), it shows as a
  document tab. Notes work on it. Actions: Approve and build, Send notes and revise,
  Fork.
- **Forks.** Branch a session from a turn to try another approach (Claude SDK
  `forkSession`). Compare forks side by side: preview of their assets, summary,
  diff stats, "Keep A / Keep B", "Diff A against B". Where forks write their files
  is the harness's business (worktrees are its call).
- **Session rail and inbox.** Running sessions in a left rail with status dots and
  keyboard switching. Home opens with "Waiting on you" across sessions (approvals,
  plans ready, forks finished).

## Screens (see the canvas)

Home, Chat, Phone, Code, Changes, Send review notes, Your code with notes, Plan
review, Compare forks. Visual direction: light by default with a dark theme
(follows Studio's theme), Geist and Geist Mono, one indigo accent, amber only for
"needs you", soft surfaces and pills, rare borders, no IDE chrome. Header is the
session title, a Chat / Code / Changes switch, one usage badge and a "..." menu
(model, permissions, open in terminal).

Chat specifics: approval cards say what the command does and how risky it is;
each turn ends with a "this turn in plain words" summary plus Review and Undo; the
composer autocompletes slash commands and skills from the SDK init list.

## Changes outside ugly-code

1. **ugly-app + ugly-studio:** a channel for a hosted app to open a local path in
   Studio's viewers as a tab or popup. Publish ugly-app, update ugly-code.
2. Possibly a server endpoint in ugly-code for push delivery and the phone route,
   relaying only.

## Open questions

1. **Budget numbers.** Answered 2026-12-19: the Agent SDK (0.3.353) emits
   `rate_limit_event` with `five_hour` / `seven_day` utilization and reset time, and
   has an experimental `Query.usage_...` method with the same windows. Use the event.
   Codex reports rate limits in its own events.
2. **Phone relay.** Answered 2026-12-19: Studio's relay needs a keychain device key,
   so only the Studio shells can use it. The phone uses the app's own socket instead
   (see "Remote (phone) access").
3. **Forks for Codex.** Does `codex app-server` support forking a thread? If not,
   forks are Claude-only at first.
4. **SDK runtime in a host task.** Confirm the Agent SDK and `codex app-server` run
   inside a `defineTask` bundle (Node APIs, spawning the CLI binary, auth from the
   user's existing login).

## Calls made while writing (author's calls, not yet confirmed by the user)

1. **Same setup as the CLI.** SDK sessions load the user's normal Claude setup
   (`settingSources`: user, project, local; so `settings.json` allow-lists, hooks,
   `CLAUDE.md`, MCP servers, plugins) and start in the user's default permission
   mode. Codex uses its `config.toml`. Anything else would hide tools the user
   relies on.
2. **Claude first, Codex a subset.** Codex at launch gets chat, approvals, reload
   survival, push, home listing, diffs, assets and notes. Plan review, forks, model
   picker and context % are Claude-only until `codex app-server` offers them. The
   event model inside the proxy is harness-neutral so Codex can catch up.
3. **Undo restores files only.** "Undo this turn" puts the files back from the
   turn's snapshot and pre-fills the composer with a short note telling the harness
   the turn was reverted; it does not rewrite the conversation.
4. **What a snapshot holds.** Tracked files plus untracked files that are not
   gitignored. Gitignored files (build output, `.env`) are never captured. "Last
   turn" covers prompt sent to turn end, so the user's own edits between turns show
   under Uncommitted, not in Claude's turn.
5. **Sessions ugly-code did not start** have no snapshots. For Claude, turn and
   session scopes are rebuilt from `~/.claude/file-history/<id>` where it covers
   the files; otherwise only Uncommitted and commit scopes are offered. Codex
   sessions get Uncommitted and commit scopes only.
6. **Phone access** is the same ugly.bot account only, behind the desktop switch
   (see "Who can use it"); no sharing. `<computer>` is
   a stable computer id (hostname slug plus random characters) registered to the
   user; the readable name is shown in the UI. The phone has its own home page listing sessions across the
   user's computers.
7. **Build order** (the plan may refine it): (1) session proxy, Claude chat,
   reload survival, home, diffs with snapshots, assets; (2) notes and the send
   sheet, code viewer asks; (3) push and phone; (4) Codex; (5) plan review and
   forks. The Studio "open in tab" channel lands with (1).

## Left to the builder

Proxy wire protocol and event shapes; index and notes file schemas beyond the fields
above; snapshot retention; asset preview renderers;
keyboard map; how the ugly-code harness is reached from the new UI (a third harness
option is fine).

## Later phases

- Full code editor: VS Code level editing for all dev file types (completion, definitions, references, rename, diagnostics via language servers) plus image, video and audio viewers. See the follow-ups plan.
- Sub-agents: see the Sub-agents section above and `plans/2026-12-19-harness-ui-subagents.md`.

## Deferred: learning mode

Not built. Idea kept for later: a per-session switch for structured practice in
which the harness stubs a function with a brief, gives hints one at a time, and a
"Check my code" action runs tests and reviews the attempt. For now, learning is
unstructured: ask for steps, write code, leave notes, send them.
