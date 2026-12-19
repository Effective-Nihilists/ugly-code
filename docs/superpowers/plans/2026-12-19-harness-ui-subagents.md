# Harness UI, Sub-agents Phase Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every sub-agent a Claude session starts (Agent / Task tool calls, foreground and background, nested too) shows in the parent chat as a card with live status, and opens into a read-only, URL-addressable message history of that sub-agent.

**Architecture:** The Claude adapter turns an `Agent`/`Task` tool call into a new `subagent` chat item and keeps it current from the tool result, `task_*` system messages and `<task-notification>` records. SDK messages that carry `parent_tool_use_id` are reduced into a per-sub-agent adapter state inside the proxy and published as `subItems` events (never into the main chat). The history view reads the sub-agent transcript (`~/.claude/projects/<slug>/<sessionId>/subagents/agent-<agentId>.jsonl`, located through its `agent-<agentId>.meta.json`) in the harness-index task, streamed and incrementally cached, capped before it reaches the page. The page merges file items with live items.

**Tech Stack:** TypeScript, React, ugly-app (`ugly-app/native` tasks, `ugly-app/client` components), `@anthropic-ai/claude-agent-sdk` 0.3.353 (types; `Query.stopTask`), zod, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-19-harness-ui-redesign-design.md`, section "Sub-agents".

**Not in this plan:** sending input to a sub-agent (read-only by design), resuming a finished sub-agent (`SendMessage`), Codex sub-agents, a cross-session sub-agent inbox on Home.

## Verified facts (this machine, 2026-12-19, Claude Code 2.1.x)

- Transcript: `<project>/<sessionId>/subagents/agent-<agentId>.jsonl`, one line per record. Only `type: user | assistant` records matter; the rest (`attachment`, `api-request*`, `data-flow-records`) are skipped without parsing the big ones.
- Meta: `agent-<agentId>.meta.json` = `{ agentType, description, toolUseId, parentAgentId?, spawnDepth, requestShape: 'background' | 'foreground', model?, finished? }`. `toolUseId` is the parent's `Agent` tool_use id, so cards map to files without reading transcripts. Nested agents share the same folder (`spawnDepth: 2`, `parentAgentId`).
- Parent transcript: the `Agent` tool_use input has `description`, `prompt`, `subagent_type`, optional `model`, `run_in_background` (string `"true"` or boolean).
  - Background: tool_result text starts `Async agent launched successfully` and contains `agentId: <id>`; completion arrives later as a user record whose text is `<task-notification>` with `<task-id>`, `<tool-use-id>`, `<status>completed|failed|stopped|killed</status>`, `<result>`, `<usage>` (`<tool_uses>N</tool_uses><duration_ms>N</duration_ms>` or `tool_uses: N` lines). `getSessionMessages` drops `origin`, so this record must be recognised by its text (today it renders as a user bubble: bug fixed here).
  - Foreground: tool_result text is `[Subagent hand-back] ...` + the report + `agentId: <id> ...` + `<usage>...</usage>`.
- SDK live stream: `system/task_started` (`task_id`, `tool_use_id`, `description`, `subagent_type`, `is_backgrounded`), `system/task_progress` (`usage.tool_uses`, `last_tool_name`, `summary`), `system/task_updated` (`patch.status`), `system/task_notification` (`status`, `usage`, `summary`). Sub-agent messages carry `parent_tool_use_id`. `Query.stopTask(taskId)` stops one task (a `task_notification` with `stopped` follows), so a Stop button is in scope. For agents the task id equals the agent id.

## Global Constraints

Phase 1's Global Constraints apply unchanged (`docs/superpowers/plans/2026-12-19-harness-ui-phase-1.md`). In addition:

- Proxy changes are additive: new task methods and a new event type; no change to existing method contracts (the remote/phone phase edits the same files in parallel).
- Transcripts are never read whole on the page and never read by the main-chat path: only the index task reads sub-agent files, as a byte stream, and returns at most 300 items with long fields capped.
- `run_in_background`, task payloads, meta files and transcript lines are all zod `safeParse`d; a bad line is skipped, never thrown.
- Amber stays reserved for "needs you"; sub-agent status uses accent (running), ok (done), del (failed) and muted (stopped).

## Review Focus

1. **Task notifications are not user turns.** A `<task-notification>` record (history or live) must not create a user bubble or bump the turn. Owner: Task 1 test `task-notification text is not a user bubble and completes the card`.
2. **Sub-agent messages never reach the main chat.** Owner: Task 1 test `messages with parent_tool_use_id go to subItems only`.
3. **Huge transcripts.** The index task reads incrementally (byte offset cache) and caps the reply. Owner: Task 3 tests `second read parses only appended lines` and `caps items and trims tool inputs`.
4. **Reload keeps the view.** `?agent=<toolUseId>` reopens the same history view. Owner: Task 5 e2e.

---

### Task 1: `subagent` chat item and adapter routing

**Files:**
- Modify: `shared/harness/types.ts`, `shared/harness/schemas.ts`, `client/harness/claude/adapter.ts`
- Create: `client/harness/claude/subagentText.ts` (parsers for tool results and notifications)
- Test: `tests/unit/harness/subagents.test.ts`, fixture `tests/unit/harness/fixtures/subagent-parent.jsonl` and `subagent-agent.jsonl` (real records from this machine, prompts and paths anonymised)

**Interfaces:**
```ts
// types.ts
export type SubagentStatus = 'running' | 'done' | 'failed' | 'stopped';
// ChatItem gains:
| { kind: 'subagent'; id: string /* Agent tool_use id */; turn: number; description: string; prompt: string;
    subagentType?: string; model?: string; background: boolean; status: SubagentStatus;
    agentId?: string; taskId?: string; startedAt?: number; endedAt?: number; durationMs?: number;
    toolUses: number; activity?: string; report?: string }
// ProxyEvent gains:
| { type: 'subItems'; toolUseId: string; items: ChatItem[] }
// adapter.ts
export interface AdapterState { ...; sub?: Map<string, AdapterState>; tasks?: Map<string, string>; now?: number }
export function reduceSdkMessage(s: AdapterState, msg: SDKMessage, now?: number): Out;
export function reduceTranscriptRecord(s: AdapterState, rec: unknown): AdapterState; // user/assistant only
// subagentText.ts
export function parseAgentToolResult(text: string): { launched: boolean; agentId?: string; report?: string; toolUses?: number; durationMs?: number };
export function parseTaskNotification(text: string): { taskId?: string; toolUseId: string; status: SubagentStatus; result?: string; toolUses?: number; durationMs?: number } | null;
```
- [ ] **Step 1: Failing tests:** `Agent tool_use becomes a running subagent item with description, type, model, background`; `foreground tool_result marks done with report, agentId, toolUses, duration`; `async launch result keeps running and records agentId`; `task-notification text is not a user bubble and completes the card` (history and live `origin.kind`); `system task_started / task_progress / task_updated / task_notification update the card`; `messages with parent_tool_use_id go to subItems only` (and bump the card's toolUses and activity); `is_error result marks failed, interrupted marks stopped`; `fixture: parent transcript yields cards with final statuses; agent transcript yields prompt, tools and report`.
- [ ] **Step 2-4:** Run (FAIL), implement, run (PASS).
- [ ] **Step 5:** Commit `feat(harness): sub-agent cards in the Claude adapter`.

### Task 2: Proxy keeps sub-agent items; stop one sub-agent

**Files:**
- Modify: `client/harness/proxy/SessionProxy.ts`, `client/harness/proxy/harness-proxy-task.ts`, `client/harness/proxy/proxyClient.ts`, `client/harness/ui/sessionController.ts`
- Test: `tests/unit/harness/SessionProxy.test.ts`, `tests/unit/harness/proxyClient.test.ts`

**Interfaces:**
```ts
// SessionProxy
subagent(toolUseId: string): { items: ChatItem[] };          // [] when unknown
stopSubagent(toolUseId: string): Promise<{ ok: boolean }>;   // query.stopTask(taskId ?? agentId)
// QueryLike gains optional stopTask?: Query['stopTask']
// task onCall: subagent({ toolUseId }) -> { items }; stopSubagent({ toolUseId }) -> { ok }
// ProxyHandle gains: subagent(toolUseId): Promise<ChatItem[]>; stopSubagent(toolUseId): Promise<{ ok: boolean }>
```
- `applyProxyEvent` leaves the snapshot unchanged for `subItems`; the session controller neither buffers nor re-attaches for it.
- [ ] **Step 1: Failing tests:** `sub-agent messages are kept per tool use and emitted as subItems`; `subagent() returns [] for an unknown id`; `stopSubagent calls stopTask with the task id`; `stopSubagent on a finished card returns ok false`; `applyProxyEvent ignores subItems`.
- [ ] **Step 2-4:** Run, implement, run.
- [ ] **Step 5:** Commit `feat(harness): proxy keeps sub-agent messages and can stop one`.

### Task 3: Sub-agent history in the index task

**Files:**
- Create: `client/harness/index/subagentHistory.ts`
- Modify: `client/harness/index/harness-index-task.ts`, `client/harness/index/indexClient.ts`, `shared/harness/schemas.ts`
- Test: `tests/unit/harness/subagentHistory.test.ts` (temp folder with the Task 1 fixtures)

**Interfaces:**
```ts
export interface SubagentMeta { agentId: string; description: string; agentType?: string; model?: string; background: boolean; finished: boolean; parentAgentId?: string }
export function findSubagent(dir: string, toolUseId: string, agentId?: string): Promise<SubagentMeta | null>; // reads *.meta.json only
export function readSubagentItems(path: string): Promise<{ items: ChatItem[]; omitted: number; bytes: number }>; // incremental, cached
// task onCall: subagentHistory({ cwd, sessionId, toolUseId, agentId? }) -> { meta: SubagentMeta | null; items; omitted }
// indexClient: readSubagentHistory(cwd, sessionId, toolUseId, agentId?)
```
- Reading: byte stream from the cached offset, only complete lines; lines starting `{"type":"api-request` / `{"type":"data-flow` are skipped unparsed; others `JSON.parse` in try, then `reduceTranscriptRecord`. Cache: 8 files, keyed by path, reset when the file shrinks. Reply: last 300 items, tool `input` strings cut to 400 chars, assistant text to 20,000.
- [ ] **Step 1: Failing tests:** `finds the transcript by toolUseId through meta files`; `returns null when no meta matches`; `items from the fixture: prompt first, tools, final report last`; `second read parses only appended lines`; `a partial last line waits for its newline`; `caps items and trims tool inputs`; `malformed lines are skipped`.
- [ ] **Step 2-4:** Run, implement, run.
- [ ] **Step 5:** Commit `feat(harness): sub-agent history from the transcript in the index task`.

### Task 4: Cards, header count and the read-only view

**Files:**
- Create: `client/harness/ui/subagentModel.ts`, `client/harness/ui/SubagentCard.tsx`, `client/harness/ui/SubagentView.tsx`, `client/harness/ui/RunningAgents.tsx`
- Modify: `shared/pages.ts` (`agent?: string`), `client/harness/ui/ChatList.tsx`, `client/harness/ui/SessionHeader.tsx`, `client/harness/ui/SessionPage.tsx`
- Test: `tests/unit/harness/subagentModel.test.ts`

**Interfaces:**
```ts
export function runningSubagents(items: ChatItem[]): SubagentItem[];
export function elapsedMs(card: SubagentItem, now: number): number | undefined;
export function formatElapsed(ms: number): string;            // "42s", "3m 05s", "1h 02m"
export function statusLabel(s: SubagentStatus): string;        // Running, Done, Failed, Stopped
export function mergeSubagentItems(file: ChatItem[], live: ChatItem[]): ChatItem[]; // file order, live upserts by id
export function viewItems(merged: ChatItem[], card?: SubagentItem): ChatItem[];     // prepend the prompt when the transcript has none
```
- Card: status pill, description, `type · model`, elapsed (ticks while running), tool-call count, latest activity line; whole card is a `Pressable` (`data-id="subagent-<id>"`) that pushes `s/:sessionId?cwd&agent=<id>`.
- View: breadcrumb (`<session title> / <description>`, back = same route without `agent`), status line, Stop (only while running and live), then `ChatList` in read-only mode (no composer, no approvals, nested cards open their own view). Polls the index task every 3 s while running.
- Header: `N agents running` pill when N > 0; opens a popup listing them (openPopup, transient).
- [ ] **Step 1: Failing tests** for every model function above.
- [ ] **Step 2-4:** Run, implement, run.
- [ ] **Step 5:** Commit `feat(harness): sub-agent cards, running count and read-only history view`.

### Task 5: End-to-end

**Files:**
- Create: `tests/e2e/harness-subagents.spec.ts` (scripted UglyNative like `harness-session.spec.ts`)

- [ ] **Step 1:** Tests: `cards render with status, type, tool count and activity`; `opening a card shows prompt, tools and report; back returns to the chat`; `reload with ?agent keeps the history view`; `header count lists running sub-agents`; `a live subItems event appears in an open view`.
- [ ] **Step 2:** Run on chromium with an own dev server (port 4600-4649); screenshots of the chat and the view, looked at.
- [ ] **Step 3:** Commit `test(harness): sub-agent e2e`.

### Task 6: Session panel rows (only if trivial)

After rebasing onto the session side panel: if its rows already read live proxy state, add the running sub-agent count; otherwise leave a follow-up note in the report.
