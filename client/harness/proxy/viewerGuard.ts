import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtraQueryOptions } from './SessionProxy';

const reason =
  'Ugly Code keeps viewers under user control. Return a clickable link in chat and use headless tools for verification.';

// Check common shell launchers at available permission boundaries. This is a
// UX guard against accidental launches, not a sandbox for arbitrary programs.
export function launchesViewer(command: string): boolean {
  return /(?:^|[;&|\n])\s*(?:(?:command|exec|env)\s+)?(?:\/usr\/bin\/)?(?:open|xdg-open|sensible-browser|gio\s+open|gh\s+browse|start-process|explorer\.exe)(?:\s|$)/i.test(
    command,
  );
}

export function withViewerGuard(base: ExtraQueryOptions): ExtraQueryOptions {
  return {
    ...base,
    hooks: {
      ...base.hooks,
      PreToolUse: [
        ...(base.hooks?.PreToolUse ?? []),
        {
          matcher: 'Bash|PowerShell',
          hooks: [
            (input) => {
              if (input.hook_event_name !== 'PreToolUse')
                return Promise.resolve({});
              const tool = input.tool_input as { command?: unknown } | null;
              if (
                typeof tool?.command !== 'string' ||
                !launchesViewer(tool.command)
              )
                return Promise.resolve({});
              return Promise.resolve({
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse' as const,
                  permissionDecision: 'deny' as const,
                  permissionDecisionReason: reason,
                },
              });
            },
          ],
        },
      ],
    },
  };
}

// Full-access commands may never request approval. Put a private launcher in
// the agent child's environment, leaving Studio, the task and user shells alone.
export function viewerEnvironment(env: NodeJS.ProcessEnv) {
  if (process.platform === 'win32')
    return { env: { ...env, BROWSER: 'none' }, dispose: () => undefined };
  const directory = mkdtempSync(join(tmpdir(), 'ugly-code-viewers-'));
  const dispose = () => {
    rmSync(directory, { recursive: true, force: true });
  };
  try {
    for (const name of ['open', 'xdg-open', 'sensible-browser']) {
      writeFileSync(
        join(directory, name),
        "#!/bin/sh\nprintf '%s\\n' '" + reason + "' >&2\nexit 1\n",
        { mode: 0o700 },
      );
    }
    const browser = join(directory, 'open');
    return {
      env: {
        ...env,
        PATH: directory + ':' + (env.PATH ?? '/usr/bin:/bin'),
        BROWSER: browser,
        GH_BROWSER: browser,
      },
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
