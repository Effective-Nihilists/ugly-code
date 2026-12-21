// Keeps a fork in its own folder (design ruling 18). Its copied history names the
// main repo's absolute paths, so the proxy tells the agent where it lives and
// blocks file edits that land in the main checkout. Bash is not policed.
import { realpathSync } from 'node:fs';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';
import type { ForkRecord } from '../../../shared/harness/forks';
import type { ExtraQueryOptions } from '../proxy/SessionProxy';

export type GuardResult = { block: false } | { block: true; reason: string };

export function forkPromptNote(rec: ForkRecord): string {
  return `This session is a fork. Work only in ${rec.cwd}. Files from earlier turns are at the same paths relative to it. Never edit files under ${rec.repoRoot}.`;
}

/** Realpath of a path; a file that does not exist yet resolves through its nearest existing parent. */
export function real(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync(abs);
  } catch {
    const parent = dirname(abs);
    if (parent === abs) return abs;
    return join(real(parent), basename(abs));
  }
}

export function inside(root: string, p: string): boolean {
  const rel = relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

const PATH_KEY: Record<string, string | undefined> = {
  Write: 'file_path',
  Edit: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
};

export function guardEditPath(
  rec: ForkRecord,
  toolName: string,
  input: Record<string, unknown>,
): GuardResult {
  const key = PATH_KEY[toolName];
  if (key === undefined) return { block: false };
  const raw = input[key];
  // Relative paths resolve against the fork's cwd.
  if (typeof raw !== 'string' || raw === '' || !isAbsolute(raw))
    return { block: false };
  const target = real(raw);
  const worktree = real(rec.worktree);
  if (inside(worktree, target)) return { block: false };
  const repo = real(rec.repoRoot);
  if (!inside(repo, target)) return { block: false };
  const rel = relative(repo, target);
  return {
    block: true,
    reason: `This session is a fork. Edit ${join(rec.worktree, rel)} instead.`,
  };
}

/** The query options for a fork: the note appended after any existing prompt, and the edit hook added to any existing hooks. */
export function withForkGuard(
  base: ExtraQueryOptions,
  rec: ForkRecord,
): ExtraQueryOptions {
  const note = forkPromptNote(rec);
  const sp = base.systemPrompt;
  const prior =
    typeof sp === 'object' && !Array.isArray(sp) && sp.type === 'preset'
      ? sp.append
      : undefined;
  return {
    ...base,
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      append: prior ? `${prior}\n\n${note}` : note,
    },
    hooks: {
      ...base.hooks,
      PreToolUse: [
        ...(base.hooks?.PreToolUse ?? []),
        {
          matcher: 'Write|Edit|MultiEdit|NotebookEdit',
          hooks: [
            (input) => {
              if (input.hook_event_name !== 'PreToolUse')
                return Promise.resolve({});
              const ti =
                typeof input.tool_input === 'object' && input.tool_input
                  ? (input.tool_input as Record<string, unknown>)
                  : {};
              const r = guardEditPath(rec, input.tool_name, ti);
              return Promise.resolve(
                r.block
                  ? {
                      hookSpecificOutput: {
                        hookEventName: 'PreToolUse' as const,
                        permissionDecision: 'deny' as const,
                        permissionDecisionReason: r.reason,
                      },
                    }
                  : {},
              );
            },
          ],
        },
      ],
    },
  };
}
