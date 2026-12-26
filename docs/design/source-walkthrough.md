# Walk through code in chat

[Open the interactive demo](./source-walkthrough.html). Choose Walkthrough or Single file. MCP call shows the full simulated request. Mobile previews a phone layout on desktop. A phone uses it automatically. The demo uses sample files and scripted replies. It reads no workspace files and sends no messages.

## Using the viewer in Ugly Code

Open Chat in a Claude or Codex session and ask “Walk me through this page using file_explain” or “Show me the submit handler with file_show.” You can also click a file link directly. The viewer opens beside chat on wider screens and above chat on narrow screens. Choose Editor on desktop or Open on a phone to return to the dedicated file controls.

The numbered outline stays in the transcript. Reopening a step reads the current file from the session computer. The viewer keeps the loaded copy while you read. The chip above the composer previews what your next question will include. Remove the chip to omit the context once, or close the viewer to stop sharing. The viewer never shares HTML form inputs or screenshots.

Both tools are registered under `ugly_files` when the agent process starts. A session already running an older task needs to reconnect to the updated task before the tools become available. A completed tool call records a reference. The viewer checks file access when opening it and shows any read error in the pane.

## Two ways to show source

- **Walkthrough.** “Walk me through your page.” One `file_explain` call creates one message with a complete numbered list. Select any section in any order. Try Search input and switch between the two file references. A movable chat bubble overlays the active file and scrolls with its content. Previous and Next move one step at a time. The first and last steps disable the corresponding button. The numbered outline in chat supports direct jumps. The agent can finish the turn immediately.
- **Single file.** “Where do you cancel the previous search?” One `file_show` call opens useBooks.ts at line 36. The regular chat response explains the code beside a clickable reference. Clicking the citation reopens the location. There is no step list or playback.
- **Follow-up.** Click line 36, open the context chip to inspect the attachment and ask “Why this line?” The reader can keep inspecting code while the conversation continues.

## Explanation bubbles

The step title and Previous / Next stay in the viewer toolbar. The explanation belongs to the scrollable document. Place its speech bubble just below the highlighted code, beside the pictured subject, or clear of an HTML control. Scrolling moves the bubble with the document. It may scroll offscreen. It never shrinks the viewer or shifts the underlying lines.

Drag the bubble by its header with a mouse or touch. Keyboard users can focus the grip and use the arrow keys. The close button or Escape while focused dismisses only that step’s explanation. Show explanation in the file bar restores it at its original anchor. Remember movement per reference and dismissal per step until the demo restarts. Keep these choices local to the viewer.

## Walkthrough example

| Agent action | What the reader sees |
| --- | --- |
| Show art/shelf.svg | A static image introduces the three illustrated book covers. |
| Open demo/library.html | Try typing Moon or clicking a shortcut, then clear the search. The sandboxed page filters sample books locally. |
| Open LibraryPage.tsx at 5–8 | The page keeps raw input separate from the trimmed search. |
| Move to 14–21 | The input changes state on line 20. |
| Open useBooks.ts at 32–38 | A timer delays the request. Cleanup cancels obsolete work. |
| Return to LibraryPage.tsx at 23–31 | The list, error, loading and empty states are mutually exclusive. |

Keep the existing Chat / Code picker, session header, sidebar preference, composer, and message list. The source pane belongs to Chat. Start with about 42% chat. Drag the divider to adjust the width. Double-click the divider or file header to expand the viewer across the workspace. Double-click again to restore the exact previous split. The expand button and Enter on the focused divider perform the same action. Arrow keys adjust the split in 24 px increments. When both columns cannot fit, stack source above chat and drag the horizontal divider to adjust height. The expand button gives the wizard and file the full workspace. Reduce it to a file and line button when the phone keyboard opens. Preserve the draft, selection and both scroll positions. Code opens the full editor at the same location. Returning restores the split. A walkthrough never replaces an unsaved editor or steals keyboard focus.

## Who controls the viewport?

- **Following.** After validation, open the first location of the requested explanation and highlight its lines. An unsolicited reference offers Show source. Ordinary file links open in this same viewer. Command or Control keeps Studio tab and split-pane navigation available. Animate short moves within a file, jump across files and honor reduced motion.
- **Reading independently.** Scrolling and selecting a line keep the wizard on its current step. Refocus returns to the current reference. Closing the pane stops sharing and prevents a later action in that turn from reopening it.
- **Pacing.** Navigation is manual. There is no timer or Play button. A step can contain several locations. The first is the default and the others are selectable in place. Switching reference keeps the same explanation and updates the composer. No decoding of partial JSON, artificial delays between model actions or model calls for navigation.
- **History.** Keep file and line links in message history. Reload, reconnect, background updates and opening the same session on another device must never animate through old actions. Following is per viewer. Show a quiet new-stop marker when the viewer is reading earlier chat.

## What the agent knows

The composer shows one removable source chip. Activating it previews the exact location and excerpt to be sent. For an image or HTML preview send the current file, type and step only. Exclude form values, page DOM and screenshots. For source, the priority is an explicit selection or clicked line, then the current agent highlight while following, then the visible line range. A cursor left outside the viewport is stale. Scrolling alone tells us a range. Only an explicit action establishes the reader's exact line.

For example, clicking line 36 and asking “Why this?” sends that question with this attachment. The answer can explain that clearing a timer alone cannot stop a request that has already begun.

```json
{
  "path": "src/useBooks.ts",
  "revision": "content digest of the displayed buffer",
  "visible": [24, 41],
  "focus": { "kind": "clicked", "lines": [36, 36] },
  "excerpt": "controller.abort()"
}
```

Include the walkthrough ID, step title, step and active reference index when applicable. Capture this once from the sending view at Send, including for queued and steered questions. Keep the original attachment on the sent message. Jumping to it restores that location. Send no scroll events to the model. Another tab cannot change a queued question. If the source is closed or detached, omit the attachment. Keep unsaved buffers local unless the user explicitly attaches a selection. Show the file, revision and old/new side when the source is a diff. Bound the excerpt and label it as quoted source data. Let the agent use its normal read tool for more context.

## Implementation proposal

1. Register both presentation tools for Codex through the session app-server tool path and Claude through the in-process SDK MCP server. Only the main agent can direct the pane. Where tools are unavailable, preserve clickable citations and manual Ask. Use these argument shapes.

   **file_show**

   ```json
   { "type": "source", "file": "src/useBooks.ts", "startLine": 36, "endLine": 36, "title": "Cancel the previous request" }
   ```

   **file_explain** accepts a title and ordered steps. Each step has a title, Markdown explanation and one or more locations. Each location uses a file path and type. Source locations may include a line range. The demo embeds sample assets and keeps the HTML isolated in a sandbox. This abbreviated tour spans all three types.

   ```json
   {
     "title": "How library search works",
     "steps": [
       {
         "title": "Cover artwork",
         "explanation": "Compare the book covers.",
         "locations": [{ "type": "image", "file": "art/shelf.svg" }]
       },
       {
         "title": "Try the search",
         "explanation": "Search for Moon.",
         "locations": [{ "type": "html", "file": "demo/library.html" }]
       },
       {
         "title": "Search input",
         "explanation": "The input updates on every keystroke. The hook receives the trimmed query.",
         "locations": [
           { "type": "source", "file": "src/LibraryPage.tsx", "startLine": 14, "endLine": 21 },
           { "type": "source", "file": "src/useBooks.ts", "startLine": 4, "endLine": 9 }
         ]
       },
       {
         "title": "Request cleanup",
         "explanation": "Cleanup cancels both the timer and any active request.",
         "locations": [{ "type": "source", "file": "src/useBooks.ts", "startLine": 32, "endLine": 38 }]
       }
     ]
   }
   ```

   Use one-based inclusive positions. Default the end to the start. Resolve the path on the paired computer using the session worktree and existing file permissions. Check canonical paths, ranges, file type and size. Reject traversal, outside-worktree symlinks, URLs, unsupported file formats and disallowed files. Use the existing image viewer for images and the sandboxed HTML preview for interactive pages. Never run page scripts in the host, edit the file, or open an external app. Return recorded, unavailable, or invalid to the tool. Recording an action cannot prove a human is looking at it.

2. Normalize a completed, validated call to a durable source item in the existing ordered proxy stream. Key by session, turn and tool-call ID. Keep subsequent text after that item. Deduplicate replay and snapshot repair. Reconstruct items from saved tool calls for both providers. A partial argument stream, Markdown block or raw tool output cannot drive navigation.

3. Reuse the file-loading and selection logic from CodeView, the CodeMirror reader, and the existing phone relay. Add viewport and user-originated scroll reporting locally. Cancel superseded loads and drop late results, including after closing. Use an editor decoration for the highlight so the user's selection is independent. A missing file leaves a readable citation and retry action. When content changes, re-anchor only on a unique match or show “File changed” with the recorded revision and an explicit option to open current source.

4. Extend the existing selection prompt builder and send path with an optional typed source attachment for both harnesses. Preserve visible question text separately from context through history, retries and the pending queue. Keep local scroll state out of task snapshots. Introduce the optional fields through the platform's normal task versioning flow.

## Acceptance checks

Exercise the six stops, dragging, dismissal and restoration on desktop and phone, direct jumps, range selection, keyboard navigation, divider dragging and double-click restoration, out-of-order file reads, a queued question followed by scrolling, detached context, a changed file, reconnect and two independent viewers. Verify that closing never reopens the pane on replay, and that existing drafts, edits, approvals and Stop remain usable during a tour.
