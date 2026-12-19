# Harness UI: asset tools for the coding agent

Date: 2026-12-19
Status: design, approved in conversation; not started
Builds on: [2026-12-19-harness-ui-redesign-design.md](2026-12-19-harness-ui-redesign-design.md)

## Why

Inside ugly-code, Claude cannot make images, 3D models, sounds or music. When a
task needs one, it draws it by hand in SVG or canvas code, and the result never
looks good. ugly.bot already runs real generators (image gen, Meshy, Tripo,
AnythingWorld, the sound and music proxies), and the bundled tool catalog
already has ffmpeg and imagemagick. The agent just has no way to reach them.

This phase gives every session ugly-code starts a set of asset tools and a
short prompt addition that tells the agent to use them.

## Goals

1. The agent generates images, 3D models, sound effects and music as real files
   in the repo, on its own, whenever the task needs an asset.
2. Spending is bounded per session by a cap the user picks once, the first time
   the session needs it.
3. The agent prefers generated assets over hand-drawn vector art for anything
   beyond icons and simple UI shapes.
4. Results are easy to judge: generated files show in the assets rail like any
   other file the session wrote, with hover preview and popup.

## Non-goals

- A candidate picker (the agent proposes several, the user chooses). The user
  chose free generation within a cap; redos are asked for in chat.
- Changing the user's global Claude setup (`~/.claude`). The tools exist only
  in sessions ugly-code runs.
- Storing generated assets anywhere but the repo (ugly.bot's own transient
  storage aside).

## Anti-goals

- Surprise spend: no paid call ever runs before the session has a cap.
- Silent quality collapse: if a generator fails or the cap is hit, the agent is
  told plainly, so it does not quietly fall back to drawing SVG.

## What the user sees

### Budget prompt (first paid call)

The first time the session's agent calls any paid tool, the session stops on a
card in the chat, styled and handled exactly like an approval:

> **Generated assets**
> This session wants to generate a picture: "pixel-art treasure chest, 64x64".
> How much can it spend on generated assets?
> [ $5 ] [ $10 ] [ Unlimited ] [ Don't generate ]

- It is a "needs you" moment: amber in the session panel and on Home, push
  notification when no viewer is visible, answerable from the phone.
- "Don't generate" makes every paid tool return a refusal for the rest of the
  session (the agent is told why and must not fall back to faking the asset
  silently; it says it could not generate it).
- The choice is per session. A new session asks again.

### Cap reached

When the next call's quote would take spend over the cap, the same card comes
back: "This session has spent $4.60 of $5. The next picture costs about $0.40.
[ Raise to $10 ] [ Unlimited ] [ Stop generating ]". Unlimited never asks
again.

### Spend in the usage badge

The session header's usage badge gains a line: "Assets $2.40 of $5" (or
"$2.40, no cap"). The details popover lists each generated asset with its
cost, kind and file path.

### The files

Generated files land where the agent asks (a path inside the session's repo),
appear in the assets rail with a "generated" tag, and open in the normal
preview (images, 3D viewer for glb/gltf where Studio has one, audio player).

## Tools

All tools take a target path inside the session folder (containment is checked
the same way Code view checks writes) and return the written path, the cost
charged, and the provider used.

| Tool | Backed by | Notes |
| --- | --- | --- |
| `generate_image` | ugly.bot image gen (ugly-app `imageGen`) | prompt, size, style, optional reference image paths, transparent background |
| `edit_image` | ugly.bot image gen with a reference | restyle, recolour, extend |
| `generate_3d_model` | Meshy / Tripo via ugly.bot (ugly-app `meshGen`) | text or image to glb; slow, so the tool reports progress and returns when done |
| `generate_sound` | ugly.bot sound proxy | sound effects; uses its quote + `maxCostUsd` |
| `generate_music` | ugly.bot music proxy | loops and tracks, duration |
| `quote_asset` | the same endpoints' quote paths | free; lets the agent check price before a big job |

Free supporting tools, after generation works (same phase, second half):

| Tool | Backed by |
| --- | --- |
| `convert_media` | bundled ffmpeg / imagemagick: format, resize, trim, compress, sprite sheets |
| `inspect_media` | ffprobe / imagemagick identify: dimensions, duration, codec |
| `blender_run` | Blender in background mode with a script: inspect, decimate, re-origin, export glb (needs Blender added to the bundled tool catalog) |

Code intelligence (semantic search, references) is listed for a later phase:
it belongs with the full-editor phase, which brings language servers.

## Prompt addition

Appended to the system prompt of every session ugly-code starts (Claude Agent
SDK `systemPrompt` append; the user's own CLAUDE.md files still load):

- Images, 3D models, sound effects and music for the project come from the
  asset tools. Do not draw them by hand in SVG, canvas or CSS; hand-made vector
  work is only for icons and simple UI shapes.
- Check the price with `quote_asset` before large jobs (3D, long music).
- Save assets under the project's existing asset folder; name files by content.
- If a tool refuses (no budget, cap reached, provider error), say so to the
  user instead of faking the asset.

Kept short on purpose; it is versioned in the repo and shown in the session
menu ("What ugly-code adds to Claude") so the user can read it.

## Approaches

1. **In-process MCP server in the proxy task (chosen).** The Agent SDK's
   `createSdkMcpServer` runs the tools inside the session's proxy task, next to
   the approval machinery. The budget card is just another pending approval, so
   reload, multi-viewer, push and phone all work with no new plumbing. Cost:
   Claude only; Codex needs a wrapper later.
2. **Standalone stdio MCP server.** One binary any agent can launch (Claude,
   Codex, a terminal session). Cost: the budget prompt has to reach a UI from a
   separate process (a side channel back to the proxy or index task), and
   sessions outside ugly-code would get paid tools with nobody to ask.
3. **Extend the existing `ugly-bot` MCP server.** Already in the user's global
   config, but currently broken (its VS Code extension file is gone), global
   rather than per session, and it has no UI to ask about budgets.

Choice: 1, with the tool bodies in a plain module (no SDK types) so a stdio
wrapper for Codex in its phase is a thin layer. Chosen by me; the user asked
for the doc directly.

## Constraints

- Auth and billing go through the user's ugly.bot account (the same login
  Studio uses); spend figures are what ugly.bot charged (`costUsd` on each
  call), not local estimates.
- The cap is enforced before the call using the endpoint's quote where one
  exists (sound has one) and a conservative per-kind price where not, then
  reconciled with the real charge. Pass the remaining budget as the endpoint's
  `maxCostUsd` where supported.
- Spend per session is stored locally (`~/.ugly-code/asset-spend/<sessionId>.json`,
  zod-validated), never on ugly-code's server.
- No `any`; zod for every tool input and every provider response.
- Writes go through the same containment and real-path checks as Code view;
  never overwrite an existing file without a new name unless the agent passes
  `overwrite: true` and the path was written by this session.
- No em dashes in UI copy; amber only for "needs you".

## Calls made (mine, to check)

1. Budget options are exactly $5, $10, Unlimited, plus "Don't generate".
2. The cap-reached card offers Raise to $10 / Unlimited / Stop.
3. Spend is per session and resets for a new session.
4. Free tools (convert, inspect, Blender) need no budget.
5. In-process MCP (approach 1).
6. Blender needs adding to ugly-app's bundled tool catalog and Studio's
   installer; that is an ugly-app + ugly-studio change at the source, not a
   patch.

7. **Real charges, fixed at the source.** Today only sound returns a quote and
   a charge; image, music and mesh return just a URL. This phase adds `costUsd`
   to every generation op's result and a quote op for each kind in ugly-bot and
   ugly-app (published, then ugly-code bumped), per the workspace rule against
   patching. Until a kind has a quote, the pre-call check uses a conservative
   fixed price per kind, and the badge always shows the real charge afterwards.
8. **Reserve before the call.** Each paid call reserves its quote (or fixed
   price) against the cap before it starts and settles to the real charge
   after, so parallel calls cannot jointly pass the cap. A failed call that was
   still charged is recorded as spend.
9. **One budget card at a time.** Parallel calls that hit the first prompt (or
   the cap) wait on the same card; one answer releases all of them. An
   unanswered card survives reload like any approval; aborting the turn or
   ending the session refuses the waiting calls.
10. **A new pending kind.** The budget card is a new "choice" pending item in
    the proxy snapshot (title, body, labelled options), next to tool approvals,
    counted as "needs you" everywhere (Home, panel, push, phone). The tool call
    waits on it without an SDK timeout concern because MCP tool handlers are
    plain promises; if one appears in practice, the handler returns a refusal
    the agent can retry after the answer.
11. **No second permission prompt.** ugly-code's own asset tools are allowed
    automatically (the budget card is the only gate), regardless of the user's
    permission mode.
12. **Spend rides in the snapshot.** The proxy owns the spend file and puts
    the session's spend, cap and asset list in its snapshot, so every viewer,
    phone included, sees the same numbers.
13. **"Generated" tag from the spend file.** The per-session spend file
    (outside the repo) is the record of which files were generated; nothing is
    added to the repo besides the assets themselves.
14. **Calling ugly.bot from the proxy task.** Tools use the same authenticated
    ugly.bot access the task already has (the builder confirms the exact
    route); result URLs are downloaded and written into the repo; long jobs
    (3D) use the provider's job/poll path where one exists, reporting progress
    as tool progress messages.
15. **Blender in two steps.** `blender_run` first uses a Blender found on the
    system (`/Applications/Blender.app`, PATH) and says so when none is found;
    adding Blender to the bundled tool catalog (ugly-app + ugly-studio
    installer) is a follow-up, not a gate for this phase.

## Left to the builder

- Exact tool parameter names and defaults per provider.
- Which provider backs `generate_3d_model` by default (Meshy vs Tripo) and how
  progress is reported during a multi-minute job.
- The asset-folder heuristic.
- Card layout details within the existing approval card style.
