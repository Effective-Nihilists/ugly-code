// Spike (harness UI Task 0): proves the Claude Agent SDK bundles and runs inside a Studio
// task bundle. Task 5 deletes this file.
import { defineTask, createNodeUglyNative } from 'ugly-app/native';
import { listSessions, query } from '@anthropic-ai/claude-agent-sdk';

const g = globalThis as typeof globalThis & { UglyNative?: unknown };
g.UglyNative = createNodeUglyNative();

export interface ProbeResult {
  sessions: number;
  initSlashCommands: string[];
  resultSubtype: string;
}

export async function runProbe(p: {
  cwd: string;
  claudePath: string;
}): Promise<ProbeResult> {
  const sessions = await listSessions({ limit: 3 });
  let initSlashCommands: string[] = [];
  let resultSubtype = 'none';
  for await (const msg of query({
    prompt: '/context',
    options: {
      cwd: p.cwd,
      pathToClaudeCodeExecutable: p.claudePath,
      settingSources: ['user', 'project', 'local'],
    },
  })) {
    if (msg.type === 'system' && msg.subtype === 'init') {
      initSlashCommands = msg.slash_commands;
    } else if (msg.type === 'result') {
      resultSubtype = msg.subtype;
    }
  }
  return { sessions: sessions.length, initSlashCommands, resultSubtype };
}

defineTask({
  onCall: {
    run: (p: { cwd: string; claudePath: string }) => runProbe(p),
  },
});
