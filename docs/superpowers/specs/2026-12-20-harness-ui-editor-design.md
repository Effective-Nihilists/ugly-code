# Harness UI: full code editor (design)

Date: 2026-12-20. Requested 2026-12-19 (followups plan, "Full code editor"). The user
pre-approved this phase and asked for it to be built end to end; every open question is
decided here as a ruling (what, why, cost if wrong). No approval round.

## Goal

The Code tab edits every normal dev file (js, jsx, ts, tsx, mjs, cjs, cs, css, scss, less,
py, json, jsonc, md, html, yaml, toml, sh, sql, go, rs, java, kt, swift, c, cpp, h, rb,
php, lua, xml, svg, Dockerfile, ...) with VS Code level features where a language server
exists: autocomplete, signature help, hover, go to definition, find references, rename,
live diagnostics. Media files open in a viewer by type. Everything the Code tab does today
keeps working: @ai comment highlighting and the "+" gutter, the selection bar (Explain,
Ask, @ai), Preview/Source for markdown, the file popup and the chat's file hover previews.

## What exists (2026-12-20)

- `client/harness/ui/CodeView.tsx`: tree (changed / all files) plus a CodeMirror 6 editor
  (`client/studio/components/CodeMirrorFileEditor.tsx`). Read/Edit toggle, Save through
  `native.fs.writeFile` after a real-path containment check, 2 s disk poll: a clean buffer
  follows the disk, a dirty one gets a notice and an overwrite confirm on save.
  Highlighting covers only js/ts, py, css, html, md. LSP props are stubbed (no-ops).
- `client/harness/ui/FileEditorPopup.tsx`: the same editor in a popup.
- `client/studio/agent/lsp/*`: the classic Studio agent's own LSP client (TypeScript only,
  `npx`). Not used by the harness; left alone.
- Harness background tasks (`harness-index`, `harness-proxy`) are `defineTask` bundles
  listed in `.uglyapp` `tasks`, started with `native.task.ensure`, called with
  `native.task.call`, and they push events that pages read with `native.task.listen`.
- The phone sees the Code tab read-only through the computer link (`RemoteSessionPage`).

## Architecture

```
page (Code tab)                               Studio host task "harness-lsp"
CodeMirror 6 + @codemirror/lsp-client         one per desktop, survives page reloads
  LSPClient per (language, root)  --task.call('send', {key, message})-->  pool
                                  <--task event 'lsp' {key, message}---   |
                                                                           v
                                         language server child process (stdio, JSON-RPC)
                                         installed under ~/.ugly-code/lsp/<server>/<version>
```

- **Editor: CodeMirror 6** with the official `@codemirror/lsp-client` (Transport = task
  call out, task event in). The page is an LSP client; the task is a dumb, framed pipe plus
  install and lifecycle.
- **Task `harness-lsp`** (`client/harness/lsp/harness-lsp-task.ts`, registered in
  `.uglyapp`): methods `open {language, root}` (install if needed, spawn or reuse, returns
  `{key, state}`), `send {key, message}`, `close {key}`, `status`. Events: `lsp {key,
  message}` (a server message, one JSON-RPC object as a string) and `status {key, state,
  detail}`. Server-to-client requests the editor cannot answer (`workspace/configuration`,
  `window/workDoneProgress/create`, `client/registerCapability`,
  `client/unregisterCapability`) are answered by the task itself so pyright and friends
  start cleanly; everything else passes through.
- **Server key** = language server id + root. Root = the nearest folder up from the file
  holding a marker (`tsconfig.json`/`jsconfig.json`/`package.json` for TS/JS,
  `pyproject.toml`/`setup.py`/`pyrightconfig.json` for Python, `*.csproj`/`*.sln` for C#,
  `.git` for all), never above the session folder; default the session folder.
- **Lifecycle**: one process per key; a second page (or a reload) attaches to the same
  process. Because a reload loses the page's LSP state, `open` with `fresh: true` restarts
  the server's session (the page re-sends `initialize`); the task replays nothing. Idle
  shutdown after 10 minutes with no `send`; at most 6 servers, least recently used is
  stopped. A crash emits `status error` and the next `open` restarts it (max 3 restarts in
  5 minutes, then `error` sticks until the user presses Retry).

### Language servers

| Languages | Server | Install |
| --- | --- | --- |
| ts, tsx, js, jsx, mjs, cjs | typescript-language-server + typescript@5 | registry |
| py, pyi | pyright (`pyright-langserver --stdio`) | registry |
| css, scss, less | vscode-css-language-server | registry (vscode-langservers-extracted) |
| html, htm | vscode-html-language-server | registry (same package) |
| json, jsonc | vscode-json-language-server | registry (same package) |
| cs | csharp-ls | `dotnet tool install` when a .NET SDK is found |
| go, rs, c/cpp, swift | gopls, rust-analyzer, clangd, sourcekit-lsp | used when found on PATH, never installed |

Everything else gets syntax highlighting only (`@codemirror/language-data`, loaded per
language on demand) with no server.

## Rulings

1. **CodeMirror 6, not Monaco.** Why: already in the Code tab with the @ai gutter, line
   highlights and selection bar built on it; Monaco is several MB, weak on touch, and would
   mean rebuilding those. `@codemirror/lsp-client` gives completion, hover, signature help,
   definition, references, rename and diagnostics. Cost if wrong: Monaco's richer
   refactor UI (peek views, code actions menu) is missing; we would add code actions later.
2. **Language servers run in an ugly-code host task, not in Studio's main process.** Why:
   ships with an ugly-code deploy (no Studio release), the harness already owns its tasks,
   and the task is a plain Node child with `child_process` and `fs`. Cost if wrong: another
   Studio app wanting language servers would have to call our task or move this code into
   Studio's cli-manager later.
3. **Installed on demand, no prompt, into `~/.ugly-code/lsp/<server>/<version>/`.** The
   first time a file of that language opens, the header shows "Setting up TypeScript..."
   while the packages download; then the server starts. Why: VS Code does the same for its bundled
   servers, the download is from npm and small next to the CLIs Studio already installs,
   and a prompt per language is friction for no decision. Cost if wrong: ~150 MB of disk
   used without asking for all servers; the folder is one `rm -rf` and is listed in the
   status popover.
4. **No npm, absolute paths only.** npm is not guaranteed on the machine (Studio installs
   Claude and Codex with their own installers; this Mac has no bundled node). So the task
   has its own small installer: it reads the npm registry, resolves the dependency tree
   with `semver` (hoisted, nested on conflict, optional dependencies skipped), checks
   each tarball's `dist.integrity` (sha512), extracts with `tar`, never runs install
   scripts, and writes into a temp folder renamed into place when complete. Each JS
   server runs as `<process.execPath> <absolute entry .js>` with `ELECTRON_RUN_AS_NODE=1`:
   the task's own runtime (Electron as node in Studio, node in tests), always present and
   absolute. No `.cmd` shims, no `npx`, no shell, so Windows and Linux work the same.
   csharp-ls runs the absolute path `dotnet tool install --tool-path` produced (dotnet
   itself resolved to an absolute path). PATH servers (gopls etc.) are resolved to an
   absolute path once. Cost if wrong: a package that needs an install script would not
   work; none of the chosen ones do.
5. **Auto-update daily, side by side.** At most once a day per server, the registry's
   newest version inside the pinned range (typescript-language-server and
   `typescript@^5` as its fallback tsserver; a project's own `node_modules/typescript`
   wins); a newer version installs into a new version
   folder in the background, the next server start uses it, and older folders are deleted
   once nothing runs from them. A failed update keeps the old version. Cost if wrong: a
   bad upstream release breaks a language until the next day's update; the pinned major
   limits the blast radius.
6. **Phone: read-only, highlighting only, no language servers, media shows "Open on your
   computer".** Why: the phone reaches files through the relay; LSP traffic per keystroke
   over the relay is slow and the phone is for reading and asking. Cost if wrong: hover and
   go to definition on the phone come later through the same task, relayed.
7. **Desktop opens editable files in Edit mode.** The Read/Edit toggle stays (Read is a
   view the selection bar never fights with), but Edit is the default when the file is
   editable and the view is not read-only. Cost if wrong: a stray keystroke edits a file;
   it is never saved without Save or Cmd-S.
8. **Rename across files writes the other files to disk.** The open file gets the edit in
   its buffer (unsaved, like VS Code); other files are written immediately after a confirm
   listing how many files change, each through the same containment check as Save. Why:
   the Code tab shows one file at a time, so there is nowhere to keep other dirty buffers.
   Cost if wrong: a rename the user would have wanted to review lands on disk; git shows
   it and Undo in Changes covers it.
9. **Go to definition and references open the target in the Code tab** (same tree, same
   unsaved-changes confirm). A definition outside the session folder (for example in
   `node_modules` or a TypeScript lib file) opens read-only. Cost if wrong: none known.
10. **Files changed on disk while open.** A clean buffer reloads silently (as today). A
    dirty buffer shows the notice with two actions: "Reload" (drop my edits) and "Keep
    mine" (hide the notice; saving still asks before overwriting). Cost if wrong: none.
11. **Save writes through the existing native fs channel** (`native.fs.writeFile` after
    `resolveInside`), then sends `textDocument/didSave`. No new channel. Cost if wrong:
    none; containment is unchanged.
12. **Media viewers in the Code tab**: images (png, jpg, jpeg, gif, webp, bmp, ico, avif;
    svg as image with a Source toggle), video (mp4, webm, mov, m4v), audio (mp3, wav, ogg,
    m4a, flac, aac). Bytes come through `native.fs.readFileBytes` into an object URL,
    capped at 20 MB for images and audio and 100 MB for video; above the cap the viewer
    offers "Open in Studio". PDFs keep "Open in Studio". Cost if wrong: a 100 MB read is
    slow over IPC; the cap can come down.
13. **Code-split.** CodeMirror, the LSP client and the media viewers load with a dynamic
    import the first time the Code tab or the file popup shows a file; each language's
    grammar loads on demand from `@codemirror/language-data`. The session page bundle
    must not contain `@codemirror/*`. Cost if wrong: the first file open waits for one
    chunk (tens of ms locally, cached after).
14. **Hover**: LSP hover tooltips replace the empty hover stub. The chat's file-link hover
    cards are separate code and are not touched.
15. **Diagnostics**: shown inline (underline + gutter marker + hover message) for the open
    file only, with an error/warning count in the editor header. No Problems panel this
    phase. Cost if wrong: errors in other files are only seen when opened (the agent's own
    verify gate still covers them).
16. **The popup editor** gets the same lazy editor with completion, hover and diagnostics;
    go to definition from the popup only works inside the same file. Cost if wrong: small.
17. **Status chip** in the editor header: "TypeScript", "Setting up TypeScript...", "No
    language server for .rb" (muted), "TypeScript stopped. Retry" on error. Never amber
    (amber is for needs-you only).
18. **Tests never touch the real HOME.** The task takes its home from a param
    (`lspHome`, default `os.homedir()`); the installer writes nowhere else. Unit tests and
    e2e use temp folders.

19. **One language server per page.** The server key carries a random page id
    (`<server>:<root>#<page>`); `fresh` is only for Retry, and a page closes its servers on
    `pagehide`. Why: two tabs on one repo restarted each other's server. This replaces the
    shared-process wording in Lifecycle. Cost if wrong: a second server process per extra tab.
20. **HTML from language servers is sanitized** with a strict allow-list (no images,
    scripts, styles or relative links). Why: doc comments in any opened repo reach the
    page, and the page has file access. Cost if wrong: some docs show less formatting.
21. **Rename refuses instead of guessing** when a target has unsaved changes, changed on
    disk since the request, cannot be written back unchanged, or the server asks to
    create, move or delete files. Cost if wrong: the user saves or reloads and repeats it.
22. **Pins:** `typescript-language-server@^5` (6.x needs Node 22.22.2) and one shared
    install of `vscode-langservers-extracted` for CSS, HTML and JSON. Cost if wrong: we
    miss 6.x features until the pin moves.

## Testing

- Unit (vitest): framing, root finding, catalog, install planner (fake runner),
  install/update against a fake registry in a temp HOME, pool (fake server script: start, reuse,
  idle stop, LRU, crash restart cap, intercepted server requests), page transport.
- E2E (Playwright, desktop 1280x800 and phone 390x844): a real temp project on disk, the
  real-filesystem native helper, and the real `harness-lsp` pool running in the test
  process with a temp HOME that installs the real typescript-language-server from npm.
  Desktop: type in a TS file, see a completion list and accept it, Cmd-click / F12 to a
  definition in another file, see a diagnostic, rename across two files, save, external
  edit reload. Phone: the file opens read-only with highlighting; no language server
  starts. Media: an image, a video and an audio file show their viewers.

## Out of scope

Code actions / quick fixes, formatting on save, a Problems panel, multi-file tabs, split
view, debugging, LSP on the phone, servers for languages not in the table.
