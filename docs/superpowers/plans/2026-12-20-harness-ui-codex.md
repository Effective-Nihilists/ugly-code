# Harness UI: Codex sessions, implementation plan

Spec: `docs/superpowers/specs/2026-12-20-harness-ui-codex-design.md` (rulings 1-18).
Parent: `docs/superpowers/specs/2026-12-19-harness-ui-redesign-design.md`.

**Goal:** Codex sessions run from ugly-code with the Claude UI: start, chat, approvals,
questions, model and effort picker, reload survival, Home listing, disk, diffs, assets,
AI review send, sub-agent cards, phone and push, forks.

**Architecture:** a second proxy implementation (`CodexSessionProxy`) behind a shared
`HarnessProxy` interface, driving one `codex app-server` per session over JSON-RPC
stdio, publishing the existing `ProxySnapshot` / `ProxyEvent` wire. Everything above the
wire stays harness-neutral, with the harness passed through routes, task ids and the
index.

**Tech:** TypeScript ESM, zod, vitest (`pnpm vitest run tests/unit/harness/<file>`),
Playwright (`pnpm exec playwright test <spec> --project=chromium`), `pnpm run typecheck`,
`pnpm run lint`.

**Protocol reference:** run
`~/.local/bin/codex app-server generate-ts --out <scratch dir>` and read `v2/*.ts` and
`ServerRequest.ts` / `ServerNotification.ts` there. Never vendor the generated tree; pin
the fields you read as non-strict zod schemas in `client/harness/codex/protocol.ts`.

Every task: TDD where the area has tests, `pnpm run typecheck` and the touched tests
green, lint clean on touched files, then commit with explicit paths, `git fetch origin
&& git rebase origin/main`, `git push origin HEAD:main`. Copy rules: no em dashes, short,
amber only for needs-you. Launch codex only by absolute path.

---

## Task 1: Harness-neutral foundations

Files: `shared/harness/schemas.ts`, `shared/harness/sessionChoice.ts`,
`client/harness/proxy/choiceStore.ts`, new `client/harness/proxy/harnessProxy.ts`,
`shared/harness/harnessRoute.ts` (new), tests in `tests/unit/harness/`.

1. `ProxyParamsSchema`: add `harness: z.enum(['claude','codex']).default('claude')` and
   `cliPath` (absolute, refine `isAbsoluteCliPath`). Keep `claudePath` optional for
   proxies started by older pages; a refine requires one of the two and both absolute.
   Export a helper `paramsCliPath(p)` returning `cliPath ?? claudePath`.
2. `EFFORT_LEVELS` widen to `['none','minimal','low','medium','high','xhigh','max']`
   (order low to high). Check every use (`ModelPicker`, adapters) still compiles and
   Claude's list is unchanged where it is built from `supportedModels()`.
3. `choiceStore`: `startChoice/saveChoice` take a `harness` argument; last pick file is
   `last.json` for claude, `last-codex.json` for codex.
4. `harnessProxy.ts`: `export interface HarnessProxy` with exactly the public methods
   `harness-proxy-task.ts` calls on `SessionProxy` today plus
   `fork?(turn: number): Promise<{ sessionId: string }>`; make `SessionProxy`
   `implements HarnessProxy` (no behavior change).
5. `harnessRoute.ts`: `harnessFromQuery(q: string | undefined): HarnessKind` (`'codex'`
   only for exactly `'codex'`), `harnessLabel(h)` -> `'Claude'` / `'Codex'`.

Tests: schema accepts old claude params (no harness, claudePath) and new codex params,
rejects relative paths; choiceStore per-harness last; route helpers.

## Task 2: app-server JSON-RPC client

Files: `client/harness/codex/appServer.ts`, `client/harness/codex/protocol.ts`,
`tests/unit/harness/codexAppServer.test.ts`.

- `startAppServer({ bin, cwd, env, spawn })` spawns `bin app-server` (bin must be
  absolute, else throw). Line framing on stdout (handle split chunks), stderr tail kept
  (last 4 KB) for error text.
- `request(method, params, {timeoutMs?})` -> result or `RpcError(code, message)`;
  `notify(method, params)`; `onNotification(cb)`; `onServerRequest(method -> handler
  returning result promise)`; unknown server requests answer JSON-RPC -32601.
- `initialize()` sends `initialize { clientInfo: { name: 'ugly-code', title: 'ugly-code',
  version } , capabilities: { experimentalApi: true } }` (check the generated
  `InitializeParams` for the exact shape) then `initialized`.
- `onExit(cb(code, stderrTail))`; all pending requests reject on exit; `close()` ends
  stdin, SIGTERM after 3 s.
- `protocol.ts`: zod schemas for every request result / notification / server request
  the spec lists (non-strict, optional fields optional).

Tests with an injected fake spawn (EventEmitter streams): framing, request/response,
error replies, server request answered, unknown method -32601, exit rejects pending,
relative bin refused.

## Task 3: Codex adapter (pure)

Files: `client/harness/codex/adapter.ts`, `tests/unit/harness/codexAdapter.test.ts`
(fixture notifications under `tests/unit/harness/fixtures/codex/`).

State in, `{ state, events: ProxyEvent[] }` out, like `claude/adapter.ts`:
- Item mapping per the spec table. Tool `input` keys follow Claude's so `toolText.ts`
  and `FileLink` work: `Bash {command, description?}`, `Edit {file_path}` (one item per
  fileChange with all paths in `paths`), `mcp__<server>__<tool>`, `WebSearch {query}`.
  Item ids: Codex item id. Turn numbers: our counter, passed in.
- `item/agentMessage/delta` -> streaming text; cleared on the item's completion.
- `turn/completed` with status `failed` -> warning text from `turn.error`.
- `thread/tokenUsage/updated` -> `usage.contextPct` (`total.totalTokens /
  modelContextWindow`, rounded, only when window known).
- `account/rateLimits/updated` -> `fiveHourPct` / `weekPct` and reset times, matched by
  `windowDurationMins` (300 and 10080), else primary = 5-hour, secondary = week.
- `collabAgentToolCall` with tool `spawnAgent` -> one `SubagentItem` per
  `receiverThreadIds` entry (id = `<itemId>:<threadId>`, status from `agentsStates`,
  description = prompt first line, `agentId` = receiver thread id). Notifications whose
  `threadId` is a known sub-agent thread go to `subItems` for that card, never the main
  chat; their tool count and last activity update the card.
- `itemsFromTurns(turns)` rebuilds items from `thread/resume`'s `thread.turns` (turn n =
  index + 1) with `turnEnd` rows.

Tests cover each mapping, deltas, sub-agent routing, usage math, history rebuild.

## Task 4: CodexSessionProxy

Files: `client/harness/codex/CodexSessionProxy.ts`,
`tests/unit/harness/CodexSessionProxy.test.ts`. Read `proxy/SessionProxy.ts` first and
mirror its behavior (states, queue, snapshots, presence, idle exit, error exit);
extract the viewer and presence tracking into `client/harness/proxy/presence.ts` and use
it from both proxies if that is a clean move (SessionProxy tests must stay green).

- Params: `{ sessionId, cwd, resume, cliPath, choice? }`; deps: `appServer` factory,
  the same git snapshot deps as `ProxyDeps`, `emit`, `setTaskSnapshot`, `now`,
  `loadChoice/saveChoice`.
- `start()`: initialize; `thread/resume { threadId: sessionId, cwd }` when resume (items
  from `itemsFromTurns`), else `thread/start { cwd }` and **the thread id becomes the
  session id**: a new Codex session's id is not known before start, so the page passes a
  placeholder id and the proxy reports the real one (see Task 5). Record Codex turn ids
  per our turn numbers (history too). Fetch `model/list` lazily for `models()`.
- `send(text)`: snapshot turn n (deps.snapshot), `turn/start { threadId, input:[{type:
  'text', text}], model?, effort? }` from the choice; queue while a turn runs; drain on
  `turn/completed`, then `snapshotEnd`.
- Approvals: server requests become `PendingApproval` (command -> `Bash {command, cwd,
  reason}`, fileChange -> `Edit {file_path, ...}`, permissions -> a choice of the asked
  permission); `answer()` resolves `accept` / `acceptForSession` / `decline`;
  `requestUserInput` -> `AskUserQuestion` input shape that `QuestionCards` renders
  (check `QuestionCards.tsx` for the exact shape), answers mapped back by question id;
  `serverRequest/resolved` removes a card answered elsewhere. Elicitations per ruling 5.
  Legacy `execCommandApproval` / `applyPatchApproval` answered `approved` / `denied`.
- `interrupt()`: `turn/interrupt { threadId, turnId }`, cancel pending (`cancel`),
  return queued.
- `setChoice(c)`: fit to `models()`, save, emit meta; applies next turn. No modelPending.
- `models()`: `model/list` -> `ModelOption { value: id, displayName, description,
  effortLevels: supportedReasoningEfforts (filtered to EFFORT_LEVELS) }`.
- `fork(turn)`: `thread/fork { threadId, lastTurnId }` -> `{ sessionId: newThreadId }`.
- Slash: `/compact` -> `thread/compact/start`; `/review` -> `review/start` (target
  uncommitted changes); `slashCommands` meta = `['compact','review']`.
- App-server exit -> state `error` with stderr tail, exit after `ERROR_EXIT_MS`.
- `stopSubagent(id)`: `turn/interrupt` on the sub-agent thread when its turn id is known.

Tests with a scripted fake app-server: new + resume start, send/queue/drain with
snapshots, approval allow/always/deny, question answer, resolved elsewhere, interrupt,
choice applied on next turn, models mapping, fork, exit error, presence/idle exit.

## Task 5: Proxy task and page plumbing

Files: `client/harness/proxy/harness-proxy-task.ts`, `proxyClient.ts`,
`client/harness/ui/sessionController.ts`, `useProxySession.ts`, `SessionPage.tsx`,
`HomePage.tsx` (openSession, startNew), new `client/studio/agent/codexCliDetect.ts`,
tests.

- Task: branch on `params.harness`; codex builds `CodexSessionProxy` with a node spawn
  app-server factory and the same git deps; asset tools only for Claude (ruling 10).
  Codex task env: inherit the process env minus `UGLY_AUTH_TOKEN` (already taken out).
- `openProxy({ harness, cliPath, ... })`; `proxyTaskId(harness, id)`.
- **New Codex session id.** The page cannot pick a Codex thread id. Rule: the page picks
  a UUID as today; the Codex proxy starts a thread and keeps a map
  `~/.ugly-code/codex-ids.json` `{ pageId: threadId }` written atomically; the snapshot's
  `sessionId` is the thread id, and the page `router.replace`s the URL to it once
  attached (the task id stays the page id for this process). Index and resume use the
  thread id. Document this in the code.
- `codexCliDetect.ts`: `native.cli.status({ cli: 'codex' })` -> absolute path; when
  missing, `native.cli.ensure({ cli: 'codex' })` and say "Installing Codex..." (mirror
  `claudeCliInstall.ts` copy and flow); never a bare name.
- Route: `s/:sessionId` gets query `h`; `SessionPage` reads it with `harnessFromQuery`;
  every `router.push('s/:sessionId', ...)` passes `h` for codex rows.
- `SessionDeps.claudePath` becomes `cliPath(harness, cwd, onInstalling)`; copy says
  Codex where it says Claude when harness is codex.

Tests: proxyClient task ids and params per harness, sessionController with codex,
cli detect (status path, ensure flow, relative refused).

## Task 6: Home index for Codex

Files: `client/harness/index/codexSessions.ts` (new), `sessionIndex.ts`,
`sessionDisk.ts`, `harness-index-task.ts`, `HomePage.tsx` / `homeModel.ts`, tests.

- Scan `~/.codex/sessions/*/*/*/rollout-*.jsonl` (`CODEX_HOME` env wins when set).
  Read the first line (up to 256 KB) for `session_meta`; skip sub-agent rollouts (sum
  their size into the parent's disk). Title: latest `thread_name` from
  `session_index.jsonl`, else first `user_message` / user `response_item` text (read at
  most 1 MB), via `rowTitle`. lastActive = mtime. Cache by path + size + mtime.
- Rows `harness: 'codex'`, status from live tasks with prefix `harness:codex:`.
- Delete: remove rollout + sub-agent rollouts, prune refs, drop favorite.
- Home: a small harness tag on Codex rows ("Codex"), filter chips All / Claude / Codex
  only when both exist; disk totals include Codex.

Tests: scan with a fixture tree (normal, sub-agent, huge meta line, missing index),
cache reuse, delete.

## Task 7: Session UI parity

Files: `NewSessionPopup.tsx`, `ModelPicker.tsx`, `SessionHeader.tsx`, `SessionMenu.tsx`,
`openInTerminal.ts`, `Composer.tsx`, `AiSendSheet.tsx` / `aiSendModel.ts`,
`SubagentView.tsx`, `client/harness/index/subagentHistory.ts`, `BudgetCard.tsx`, tests.

- New session: Claude / Codex segmented switch (remembered in new-session.json),
  detection copy per harness, Start pushes `h=codex`.
- ModelPicker: hide ultracode for codex, effort list from the option, header "Codex".
- Header and copy: harness name instead of hardcoded "Claude" where it names the agent.
- Open in terminal: `<codexPath> resume <id>` for codex (stop the proxy first).
- AI review send sheet: Codex sessions appear as targets and send to their composer.
- Sub-agent view: for codex, history from the child rollout (find by
  `parent_thread_id` + thread id) via the index task; live items from `subItems`.
- Budget card on Home: Codex windows when a live Codex proxy reported them.

Tests: per component model tests where they exist; picker hides ultracode for codex.

## Task 8: Phone and push

Files: `client/harness/remote/computerLink.ts`, `remoteHost.ts`, `RemoteHomePage.tsx`,
`RemoteSessionPage.tsx`, `shared/harness/remote.ts`, tests.

- Live sessions from both prefixes; a `sessionId -> harness` lookup (live task first,
  else index row) for every call/listen/status; `start` launches the row's harness with
  its CLI path (codex detect, no install wait on phone: fail fast with the copy).
- Phone rows and header show "Codex" for codex sessions; question and approval cards
  work unchanged. Push uses the same presence path (no change expected; test it).

Tests: remoteHost routes a codex session to `harness:codex:` tasks; start uses codex.

## Task 9: Real Codex run (spec question 4)

Script `scripts/codex-real-check.ts` (not in CI): copies `~/.codex/{auth.json,
config.toml}` into a temp `CODEX_HOME`, runs `CodexSessionProxy` with the real
app-server client against `~/.local/bin/codex` in a temp git repo: start, one turn that
writes a file (approval if config asks), resume in a new proxy, `fork(1)`, list via the
index scanner pointed at the temp home. Prints pass/fail per step. Delete the temp home
after. Nothing touches the real `~/.codex`. Record results in the spec.

## Task 10: Codex forks

Read origin/main for the Forks phase's harness-neutral interface (search `fork` under
`client/harness`, `shared/harness`, `docs/superpowers/plans/*fork*`). Implement the
Codex side against it with `CodexSessionProxy.fork`. If the interface is not on main
yet, wait and rebase; if it never lands in this session, leave `fork` on the proxy and
task (`onCall.fork`) and report it.

## Task 11: E2E, phone width, deploy

- `tests/e2e/harness-codex.spec.ts`: scripted native with a `harness:codex:` task:
  Codex snapshot, approval card, question card, model picker without ultracode, Home row
  with Codex tag, new-session switch; desktop and phone (`setDevice`) with
  `expectClean`.
- Full unit suite, typecheck, lint, e2e for harness specs.
- Deploy per the workspace rules (lock, main checkout, verify build id).

## Order

1 -> (2, 6 in parallel) -> 3 -> 4 -> 5 -> (7, 8 in parallel) -> 9 -> 10 -> 11.
