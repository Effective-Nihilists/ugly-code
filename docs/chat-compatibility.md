# Using Codex and Claude chat

Search in an open chat scans earlier pages and retrieves clipped content. Use Enter and Shift+Enter to move between results. Large sessions can take time and memory, especially over the phone relay. A disconnected computer can only supply content already on the device.

The session list identifies the provider and active subagents. Open a subagent in chat to see its activity and stop a running task. How much saved work is visible depends on what the provider retained.

## Push to talk

Hold the microphone in either the Claude or Codex composer and speak. Release to append the transcription to your draft. Review it before sending. With the button focused, hold Space or Enter. Escape cancels recording. Dictation uses ugly-app speech recognition and requires microphone access and a connection.

## Attachments

Use the plus button, paste or drop. The desktop stores uploads under `~/.ugly-code/attachments` until removed manually. Each message can reference up to 20 files of up to 64 MiB each. Larger project files can be referenced by path. A reference requires the agent to have permission to read that path on the same computer.

The native media budget is 20 MiB per message, with a 5 MiB limit per image. Codex uses local image and audio inputs when the model advertises them. Claude supports inline images and PDFs. Files outside those limits or formats remain accessible by path. A provider may impose additional format, resolution, page or request limits.

## Local dynamic tools

To register a trusted executable for new Codex sessions, create `~/.ugly-code/dynamic-tools.json`. This optional example returns its arguments unchanged on macOS.

```json
[
  {
    "name": "echo_input",
    "description": "Return the supplied text as JSON",
    "inputSchema": {
      "type": "object",
      "properties": { "text": { "type": "string" } },
      "required": ["text"],
      "additionalProperties": false
    },
    "executable": "/bin/cat"
  }
]
```

Every invocation requires a one-time approval. The executable runs outside the Codex sandbox with your operating system permissions in the session directory. The process receives JSON on stdin and a minimal PATH. Standard output goes to the model. Use only programs you control, validate their input, and avoid returning secrets. The host limits input to 16,000 characters, output to 1 MiB and runtime to 30 seconds. Unknown tools and unregistered namespaces fail explicitly.

## Settings

Use desktop App Settings to manage personal provider settings. Phone settings are read-only. Managed policies, scoped permission expressions and servers with custom credentials may require their original configuration source. Reload or restart the provider when indicated.
