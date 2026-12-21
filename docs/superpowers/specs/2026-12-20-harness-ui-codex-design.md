# ugly-code harness UI: Codex sessions

Date: 2026-12-20
Status: approved (the user pre-approved this phase: "Build the rest using parallel agents")
Parent spec: `2026-12-19-harness-ui-redesign-design.md` (build order step 4)

## Goal

Run Codex sessions from ugly-code with the same structured UI as Claude: start, chat,
approvals and questions, model and effort picker saved per session, reload and
reconnect to the same running process, Home listing (including Codex sessions not
started from ugly-code), disk usage, diffs and snapshots, assets, AI review comments,
sub-agent cards, phone access and push for needs-you. Forks too, because Codex can fork.

## Verified facts (codex-cli 0.179.0, 2026-12-20)

- `codex app-server` speaks JSON-RPC (one JSON object per line) over stdio.
  `codex app-server generate-ts --out <dir>` prints the protocol; we pin the shapes we
  read as narrow zod schemas, never the whole generated tree.
- Client requests we use: `initialize` (+ `initialized` notification), `thread/start`,
  `thread/resume`, `thread/fork`, `turn/start`, `turn/interrupt`, `model/list`,
  `thread/compact/start`.
- Server requests (need an answer): `item/commandExecution/requestApproval`,
  `item/fileChange/requestApproval`, `item/permissions/requestApproval`,
  `item/tool/requestUserInput` (questions with options), `mcpServer/elicitation/request`,
  legacy `execCommandApproval` / `applyPatchApproval`.
- Notifications we read: `turn/started`, `turn/completed`, `item/started`,
  `item/completed`, `item/agentMessage/delta`, `thread/tokenUsage/updated`
  (`total.totalTokens` against `modelContextWindow`), `account/rateLimits/updated`
  (windows with `usedPercent`, `windowDurationMins`, `resetsAt`), `error`, `warning`.
- Thread items: `userMessage`, `agentMessage`, `reasoning`, `commandExecution`,
  `fileChange`, `mcpToolCall`, `webSearch`, `imageView`, `collabAgentToolCall`
  (sub-agents: `spawnAgent`, `wait`, `closeAgent`, ...), `plan`, `contextCompaction`.
- **Forks (spec question 3): yes.** `thread/fork { threadId, lastTurnId? }` copies a
  thread into a new one, optionally only through a given turn (inclusive).
- Rollouts: `~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<threadId>.jsonl`. First line is
  `session_meta` (`id`, `cwd`, `timestamp`, `source`, `cli_version`; can be ~30 KB).
  Sub-agent threads have their own rollout with
  `source.subagent.thread_spawn.parent_thread_id` (plus `agent_nickname`, `agent_path`).
  `~/.codex/session_index.jsonl` holds `{ id, thread_name, updated_at }` lines (latest wins).
  On this Mac: 40 rollouts, 4.2 GB.
- Studio's native contract has `cli.status` / `cli.ensure` for `cli: 'codex'`
  (absolute path, version, managed).

## Design

### Proxy: one interface, two implementations

`SessionProxy` (Claude) keeps its code. A new `CodexSessionProxy`
(`client/harness/codex/CodexSessionProxy.ts`) has the same public surface (attach,
status, send, answer, interrupt, setChoice, models, undo, recoveries, ping, presence,
shouldExit, subagent, stopSubagent, fork), named by a shared `HarnessProxy` interface in
`client/harness/proxy/harnessProxy.ts`. The proxy task (`harness-proxy-task.ts`) picks
the implementation from `params.harness`. Task ids are already
`harness:<harness>:<sessionId>`. The wire (ProxySnapshot, ProxyEvent, ChatItem) does not
change: Codex items map onto the same shapes, so every view renders Codex without new
components.

- `client/harness/codex/appServer.ts`: JSON-RPC client over a spawned
  `codex app-server` (absolute path only), with request, notify, server-request
  handlers, exit handling. Spawn is injected; tests use a scripted fake.
- `client/harness/codex/adapter.ts`: pure reducer from notifications and history
  turns to `ChatItem`s, usage and sub-agent cards.

### Mapping

| Codex | ugly-code |
| --- | --- |
| `userMessage` | `user` item |
| `agentMessage` (+ deltas) | `assistant` item, streaming text |
| `commandExecution` | `tool` item `Bash` (`command`, output as result) |
| `fileChange` | `tool` item `Edit` / `Write` with the changed paths |
| `mcpToolCall`, `webSearch`, `imageView` | `tool` items (`mcp__server__tool`, `WebSearch`, `Read`) |
| `collabAgentToolCall` `spawnAgent` | `subagent` card (one per receiver thread) |
| `turn/completed` | `turnEnd` row with snapshot paths |
| command / file approval | `PendingApproval` (`Bash` / `Edit`), Allow / Always / Deny |
| `requestUserInput` | question card (`AskUserQuestion` shape) |
| tokenUsage, rateLimits | context %, 5-hour and weekly budget |

## Rulings (what, why, cost if wrong)

1. **Forks: Codex gets forks** via `thread/fork` with `lastTurnId`, against the
   harness-neutral fork interface the Forks phase lands. The proxy records the Codex
   turn id of each of our turn numbers. Cost if wrong: one more Codex call path to keep.
2. **One `codex app-server` per session proxy**, spawned by absolute path from the
   Studio host task, stdio only (no daemon, no shared server). Why: same lifecycle as a
   Claude proxy (reload survival, idle stop, crash isolation). Cost: one process per
   live Codex session (about 60 MB each).
3. **Codex's own config rules.** We pass no approval policy or sandbox; `config.toml`
   decides (parent spec call 1). Cost: a user with `approval_policy = "never"` never
   sees approval cards, same as in the CLI.
4. **"Always allow"** answers `acceptForSession`. Deny answers `decline`. Stop cancels
   pending approvals with `cancel`.
5. **Questions** (`requestUserInput`) render as the existing question cards. A secret
   question gets a password field and its answer never enters the chat items. MCP
   elicitations show as an approval card (Allow / Deny) only when they ask for no form
   fields; ones with fields are declined with a warning to answer them in the Codex
   terminal. Cost: MCP servers that need form input do not work from ugly-code yet.
6. **Model and effort** come from `model/list` (with each model's reasoning efforts)
   and go on every `turn/start`, so a change applies to the next turn with no restart.
   Effort levels widen to include Codex's `none` and `minimal`. Ultracode is
   Claude-only and hidden for Codex. The per-session pick uses the same store
   (`~/.ugly-code/session-choice/<id>.json`); the default for new sessions is kept per
   harness (`last.json` Claude, `last-codex.json` Codex). Cost: none known.
7. **Home scans rollouts directly** (no app-server in the index task): `session_meta`
   for id, cwd, start time; title from `session_index.jsonl`, else the first user
   message; last activity from file mtime; disk = rollout size. Sub-agent rollouts are
   left out of the list and counted into their parent's disk. Cached in memory by
   path + size + mtime like Claude. Cost: a renamed rollout layout in a future Codex
   breaks the list (caught by the real-Codex test).
8. **Delete** removes the rollout file(s) and our refs; `session_index.jsonl` keeps its
   stale line (Codex ignores ids with no rollout). Cost: a few stale bytes.
9. **Snapshots, diffs, undo, assets** use the same git snapshots (already
   harness-neutral). Codex sessions not started from ugly-code get Uncommitted and
   commit scopes only (parent spec call 5).
10. **Paid asset tools** (ugly.bot image, 3D, sound) are an in-process Claude SDK MCP
    server, so they are Claude-only for now. Codex has its own image generation.
    Cost: Codex sessions do not share the per-session asset budget.
11. **Sub-agents** show as cards from `collabAgentToolCall` items; opening one shows the
    sub-agent thread's items (live from its notifications, else from its rollout).
    Stop interrupts the sub-agent thread's turn. Cost: Codex's sub-agent protocol is
    marked experimental and may move.
12. **Messages sent during a turn are queued** (as for Claude), not steered into the
    running turn. Cost: the user waits for the turn to end.
13. **Slash commands**: the composer offers `/compact` (thread/compact/start) and
    `/review` (review/start) for Codex. Other Codex TUI commands go through "Open in
    terminal", which runs `<codex path> resume <id>` after stopping the proxy.
14. **Route**: `s/:sessionId?h=codex`; no `h` means Claude, so old links keep working.
    Phone URLs keep their shape; the desktop finds the harness from its live task or
    its index row.
15. **Finding Codex**: Studio's `cli.status({ cli: 'codex' })`, then `cli.ensure` to
    install when missing; only an absolute path is ever launched. No PATH lookup.
16. **New session** gets a Claude / Codex switch, remembered in
    `~/.ugly-code/new-session.json` with the last folder.
17. **Spec question 4 (host task runtime)**: `codex app-server` runs from the proxy's
    `defineTask` bundle through `node:child_process`; confirmed by the real test below.
18. **Push and phone** need no Codex-specific code beyond harness-aware task ids: the
    proxy reports presence and needs-you the same way.

19. **Codex forks start from a finished turn only** (no turn 0): Codex picks its own
    thread ids and an empty fork has nothing to copy. Fork from a plan on turn 1 is
    disabled with that reason. Cost: retry of a first plan means a new session.
20. **A Codex fork gets the "work only in this folder" note as `developerInstructions`**
    on resume. Codex has no hook like Claude's, so nothing hard-blocks an edit to the
    main checkout beyond Codex's own sandbox. Cost: a Codex fork could still edit the
    main folder if config.toml allows writes outside cwd.
21. **A Codex task that cannot say which thread it runs fails the open** (after three
    tries, up to about 6.5 s) instead of starting a second app-server on a thread.
    Cost: one hung Codex session can block opening others until it is stopped.
22. **If turn ids cannot be loaded, that process takes no snapshots and offers no
    fork**, because turn numbers would not match earlier snapshots.
23. **History shows the last 50 turns** of a Codex thread (older turns still count for
    numbering). A rollout of 830 turns opens in about 7 s, most of it Codex loading the
    file.

## Testing

- Unit: app-server client, adapter (from recorded notifications), CodexSessionProxy
  (fake app-server), rollout index, choice store, proxy task wiring.
- Real: one scripted run of the installed `~/.local/bin/codex` with `CODEX_HOME` set to a
  temp copy of `~/.codex` (auth and config only), start, one turn, an approval, resume,
  fork. Nothing installed or updated in the real HOME; any test session in the real
  `~/.codex` is deleted.
- E2E: Playwright against a scripted native (Codex snapshot, approval, question,
  picker) at desktop and phone width.

## Real run (2026-12-20, codex-cli 0.179.0)

`pnpm exec tsx scripts/codex-real-check.ts` (not in CI) drove the installed
`~/.local/bin/codex` through the real `appServer.ts` client and `CodexSessionProxy`,
with `CODEX_HOME` a temp dir holding copies of `auth.json` and `config.toml` only, and a
temp git repo. The config copy forces approvals: `approval_policy = "on-request"` with
`sandbox_mode = "read-only"` (0.179 refuses `approval_policy = "untrusted"`: "no longer
supported", and the app-server exits). Both temp dirs are deleted at the end; the real
`~/.codex` gained no rollout or index line.

| Step | Result | Time |
| --- | --- | --- |
| start new session (thread id replaces the page id) | PASS | 0.5 s |
| `models()` (model/list) | PASS, 9 models | 3 ms |
| turn: shell writes `hello.txt`, one Bash approval card answered allow, turnEnd row lists `hello.txt` (from git snapshots) | PASS | 8.2 s |
| `turn-1` and `turn-1-end` refs (turnSnapshots.ts) | PASS | 16 ms |
| resume in a new proxy: user, assistant, Bash tool, assistant, turnEnd (undoable) | PASS | 0.2 s |
| `fork(1)`: a new thread id | PASS | 81 ms |
| `scanCodexSessions` on the temp home: row with title, cwd, disk; fork listed too | PASS | 4 ms |

9/9 steps, 9.4 s in all.

**Question 4 answered.** `codex app-server` runs through `node:child_process` spawn
from the same modules the proxy task bundles: `pnpm run build:tasks` (`ugly-app
build:tasks`) builds `harness-proxy` (2.6 MB) without errors and keeps
`node:child_process` as an import. The script runs those modules under tsx rather than
inside Studio's task host.

Found on the way: `turnSnapshots.ts` runs git through `native.process`, so any host for
the proxy modules must install `createNodeUglyNative()` first (the task does; a script
that forgets it gets no snapshots and no error, and every turn reads not undoable).
