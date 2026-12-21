// Keeps a fork in its own folder (design ruling 18). Its copied history names the
// main repo's absolute paths, so the proxy tells the agent where it lives and
// blocks file edits that land in the main checkout. Bash is not policed.
import { existsSync, realpathSync } from 'node:fs';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import type { ForkRecord } from '../../../shared/harness/forks';
import type { ExtraQueryOptions } from '../proxy/SessionProxy';
import { mainFolderOf } from '../ui/compareModel';

export type GuardResult = { block: false } | { block: true; reason: string };

export function forkPromptNote(rec: ForkRecord): string {
  // A fork of a fork: its history names the parent's worktree.
  const from = inside(rec.repoRoot, rec.sourceCwd)
    ? ''
    : ` or ${rec.sourceCwd}`;
  return `This session is a fork. Work only in ${rec.cwd}. Files from earlier turns are at the same paths relative to it. Never edit files under ${rec.repoRoot}${from}.`;
}

/** For a kept or discarded fork: replaces the note above, which its history may still hold. */
export function forkMovedNote(rec: ForkRecord): string {
  const main = mainFolderOf(rec);
  const old = existsSync(rec.worktree)
    ? `Do not use its old folder ${rec.worktree}.`
    : `Its old folder ${rec.worktree} is gone.`;
  return `This session was a fork. It now works in ${main}. ${old} Edit files under ${main}.`;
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
  if (typeof raw !== 'string' || raw === '') return { block: false };
  const target = real(resolve(rec.cwd, raw));
  const worktree = real(rec.worktree);
  if (inside(worktree, target)) return { block: false };
  // Every fork's worktree sits in one folder: none but its own is this session's.
  const forks = dirname(worktree);
  const repo = real(rec.repoRoot);
  let rel: string;
  if (inside(forks, target))
    rel = relative(forks, target).split(sep).slice(1).join(sep);
  else if (inside(repo, target)) rel = relative(repo, target);
  else return { block: false };
  return {
    block: true,
    reason: `This session is a fork. Edit ${join(rec.worktree, rel)} instead.`,
  };
}

/** The query options with a note appended after any existing prompt. */
export function withPromptNote(
  base: ExtraQueryOptions,
  note: string,
): ExtraQueryOptions {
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
  };
}

/** The query options for a fork: its note, and the edit hook added to any existing hooks. */
export function withForkGuard(
  base: ExtraQueryOptions,
  rec: ForkRecord,
): ExtraQueryOptions {
  return {
    ...withPromptNote(base, forkPromptNote(rec)),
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
