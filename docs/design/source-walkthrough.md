# Walk through code in chat

[Try the interactive design](./source-walkthrough.html). Press Play, click line 20 while the agent explains the input, let the next explanation arrive, then press Resume. Click line 36 and ask why it is there. The demo uses two sample files and scripted replies. It reads no workspace files and sends no messages.

## The interaction

A developer asks “Walk me through your page.” The agent reads the implementation, names the entry point and calls `show_source`. Chat stays open. A read-only pane opens beside it, highlights the requested lines, and leaves a few surrounding lines visible. The next paragraph explains that range. Each subsequent call moves to a line, a range, or a different file in the same pane. The agent can revisit a line in response to a question.

| Agent action | What the reader sees |
| --- | --- |
| Open LibraryPage.tsx at 5–8 | The page keeps raw input separate from the trimmed search. |
| Move to 14–21 | The input changes state on line 20. |
| Open useBooks.ts at 32–38 | A timer delays the request. Cleanup cancels obsolete work. |
| Return to LibraryPage.tsx at 23–31 | The list, error, loading and empty states are mutually exclusive. |

Keep the existing Chat / Code picker, session header, sidebar preference, composer, and message list. The source pane belongs to Chat. Offer a draggable divider and start with about 42% chat. When both columns cannot fit, stack source above chat. Reduce it to a file and line button when the phone keyboard opens. Preserve the draft, selection and both scroll positions. Code opens the full editor at the same location. Returning restores the split. A walkthrough never replaces an unsaved editor or steals keyboard focus.

## Who controls the viewport?

- **Following.** Show the first complete source action when an explicitly requested tour begins. For an unsolicited reference, offer Show source on its chat entry. Ordinary file links keep their existing behavior. Animate short moves within a file, jump across files and honor reduced motion.
- **Reading independently.** A manual scroll, selection, previous step, or earlier citation suspends automatic movement immediately. New explanations still arrive. Resume shows the number of newer stops and takes the reader to the latest one. Closing the pane ends following and stops sharing. A later action in that turn cannot reopen it.
- **Pacing.** Store each reference beside the explanation it introduces. If the agent runs ahead, hold the current stop long enough to read it. Play advances through buffered stops, Pause holds position, and Next reveals the next available stop. Never make a model call to replay. Starting a question holds movement. A user who asks “show me the handler” can explicitly resume following for that answer.
- **Replay.** Keep file and line links in message history. Reload, reconnect, background updates and opening the same session on another device must never animate through old actions. Following is per viewer. Show a quiet new-stop marker when the viewer is reading earlier chat.

## What the agent knows

The composer shows one removable source chip. Activating it previews the exact location and excerpt to be sent. The priority is an explicit selection or clicked line, then the current agent highlight while following, then the visible line range. A cursor left outside the viewport is stale. Scrolling alone tells us a range. Only an explicit action establishes the reader's exact line.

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

Capture this once from the sending view at Send, including for queued and steered questions. Keep the original attachment on the sent message. Jumping to it restores that location. Send no scroll events to the model. Another tab cannot change a queued question. If the source is closed or detached, omit the attachment. Keep unsaved buffers local unless the user explicitly attaches a selection. Show the file, revision and old/new side when the source is a diff. Bound the excerpt and label it as quoted source data. Let the agent use its normal read tool for more context.

## Implementation proposal

1. Register one presentation tool for Codex through the session app-server tool path and Claude through the in-process SDK MCP server. Inspect resume support when registering Codex tools. Where unavailable, preserve ordinary clickable citations and manual Ask. Give the agent one instruction to call the tool immediately before explaining a passage during a requested tour. Only the main agent can direct the pane.

   ```json
   { "path": "src/LibraryPage.tsx", "startLine": 20, "endLine": 20, "title": "Search input" }
   ```

   Use one-based inclusive positions. Default the end to the start. Resolve the path on the paired computer using the session worktree and existing file permissions. Check canonical paths, ranges, file type and size. Reject traversal, outside-worktree symlinks, URLs, binary content and disallowed files. Never execute, edit, or open an external app. Return recorded, unavailable, or invalid to the tool. Recording an action cannot prove a human is looking at it.

2. Normalize a completed, validated call to a durable source item in the existing ordered proxy stream. Key by session, turn and tool-call ID. Keep subsequent text after that item. Deduplicate replay and snapshot repair. Reconstruct items from saved tool calls for both providers. A partial argument stream, Markdown block or raw tool output cannot drive navigation.

3. Reuse the file-loading and selection logic from CodeView, the CodeMirror reader, and the existing phone relay. Add viewport and user-originated scroll reporting locally. Cancel superseded loads and drop late results, including after closing. Use an editor decoration for the highlight so the user's selection is independent. A missing file leaves a readable citation and retry action. When content changes, re-anchor only on a unique match or show “File changed” with the recorded revision and an explicit option to open current source.

4. Extend the existing selection prompt builder and send path with an optional typed source attachment for both harnesses. Preserve visible question text separately from context through history, retries and the pending queue. Keep local scroll state out of task snapshots. Introduce the optional fields through the platform's normal task versioning flow.

## Acceptance checks

Exercise the four stops on desktop and phone, direct jumps, range selection, keyboard navigation, manual interruption, out-of-order file reads, a queued question followed by scrolling, detached context, a changed file, reconnect and two independent viewers. Verify that closing never reopens the pane on replay, and that existing drafts, edits, approvals and Stop remain usable during a tour.
