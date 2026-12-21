# Harness UI phase 1: follow-ups

Open after the final review (2026-12-19). Phase 1 is on main at dfb84b1.

## Known gaps

- Not yet tried inside real Studio; only headless checks were run.
- `studio.openPath` needs an Ugly Studio release; until then Cmd/Ctrl-click opens the popup.
- Watch mode was removed (cc4bffe): every session opens through its proxy task, including ones still running in a terminal or VS Code. Two writers are possible then; the user accepted that.
- Turns loaded from history get no turn-end rows, so no Review/Undo after a reopen (common now with the 15 min idle stop). Rebuild them from turn-n / turn-n-end refs.
- Snapshot timeout (20 s) does not kill git; kill it.
- A non-RefExists snapshot failure still blocks a send; send without a snapshot (not undoable) instead.
- Delete also prunes recovery refs (the only copy of what Undo replaced); say so in the Delete confirm.
- recordRecovery / takeTurnEndSnapshot have no timeout.
- Undo preview can differ from the undo when there is no turn-end snapshot (working-tree end point).
- A file un-ignored by a turn's .gitignore change is still deleted by Undo (neutral label, kept in the recovery ref). Nested .gitignore checked coarsely.
- `?new=1` URL replace has no e2e test.

## Deferred minors from per-task reviews

- Task 1: minor (deferred): parity test is reducer-vs-reducer only; rate_limit resetsAt without utilization; uuid:N text id untested.
- Task 1: minor (deferred): malformed origin fails open as human; onStream ignores parent_agent_id; isMeta user records and compaction summaries not filtered.
- Task 2: minor (deferred): no test for missing git identity; nested git repo created after snapshot is removed whole; multi-call sequences not atomic.
- Task 2: minor (deferred): pruning may remove a dir that was empty at snapshot; non-ENOTDIR rm errors throw mid-undo (recoverable via pre-undo ref).
- Task 3: minor (deferred): tool path later deleted still listed; `?? dir/` dropped unless caller passes -uall; input must not be trimmed; porcelain paths are repo-root relative (caller must run at repo root or pass repo root as cwd); octal/.. untested.
- Task 4: minor (deferred): duplicate toolUseID overwrite; setModel with no query; test gaps (undo refused in needs_you, abort returns to running, updatedInput assert); unused ChatItem re-export; contextPct scale unverified (0-100 assumed).
- Task 4: minor (deferred): canUseTool after fail() leaves a dangling pending; doSend doesn't re-check state after snapshot await; no snapshot timeout (hung git stalls all sends).
- Task 5: minor (deferred): answer() malformed reply not logged; task onCall validation untested; history-load failure on resume swallowed (Task 4 SessionProxy console.warn).
- Task 6: minor (deferred): limiter can overshoot 16; index task uses zod .parse (throws) not safeParse on payloads; delete trusts caller cwd and SDK delete throw rejects; odd destructure; recently-stopped proxy shows watch_only for 60 s.
- Task 7: minor (deferred): Home 5 s poll has no in-flight guard; live-status failure blocks row list; table ARIA/narrow widths; HomePage 434 lines with inline ConfirmDelete/RowMenu; ?repo= left after cancel; /classic e2e asserts only absence; canvas gaps (usage pill, J/K, harness pills, Clean up), no Geist bundled.
- Task 8: minor (deferred): watch poll errors invisible once snapshot exists; watch never upgrades to live; Resolving deps omit cwd; resume=!isNew on reload of ?new=1; a11y (deny reason aria-label, listbox options, aria-live for approvals); Pressable not firing inside FlatList (framework bug to file).
- Task 8: minor (deferred): reload right after hand-off loses forceWatch and may resolve live (persist forceWatch in sessionStorage); new session badge lacks disk until reload; no test for terminal fail after stop.
- Task 9: minor (deferred): FileLink double tab stop; dead import in no-invoke test; gitPorcelain no timeout; rail duplicates modifier-click logic.
- Task 9: minor (deferred): expireMissing side effect in useMemo; needs_you turn linkified mid-turn; thumb stale URL on path change; hover card fixed while list scrolls; module-level closeActive.
- Task 10: minor (deferred): task buffers whole git output before cap; setBusy after unmount; fixed 600 ms wait in e2e.
- Task 10: minor (deferred): partial commit fails during a merge (shown in modal); partially staged hunks folded into full-file commit; mid-file import in changesQueries.test.ts.
- Task 11: minor (deferred): stat-fail save recreates file; deleted files labelled unreadable; CodeTree never refreshes; IME Enter.
- Task 11: minor (deferred): hasDirtyRef set during render (tiny window); re-flag stat every poll after disk change; e2e waits one tick; "0 more lines" note wording; CodeTree no refresh; IME Enter.
- Task 12: minor (deferred): no length cap (realpath fails anyway); deps.ts formatting.
- Task 12: minor (deferred): isDirectory stat outside the gate after realpath; deps.ts Electron glue untested.

## Later phases (not started)

Review notes JSON + send sheet, push notifications, phone route and relay, Codex, plan review, forks.

**Full code editor (requested 2026-12-19, built 2026-12-20).** The Code tab edits every normal dev file with completion, hover, go to definition, references, rename and diagnostics, and shows images, video and audio. Language servers run in the `harness-lsp` task and install on demand into `~/.ugly-code/lsp`. Spec with rulings: `docs/superpowers/specs/2026-12-20-harness-ui-editor-design.md`; plan: `2026-12-20-harness-ui-editor.md`. Not verified: a run inside Studio itself, Windows and Linux. Later: code actions, format on save, a Problems panel, language features on the phone.

**Sub-agents (requested 2026-12-19).** Read-only sub-sessions with live status cards in chat, their own history view and a running count in the panel and header. Spec section "Sub-agents"; plan in `2026-12-19-harness-ui-subagents.md`.
