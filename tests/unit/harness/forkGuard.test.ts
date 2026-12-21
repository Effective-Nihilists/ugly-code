import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ForkRecord } from '../../../shared/harness/forks';
import {
  forkPromptNote,
  guardEditPath,
  withForkGuard,
} from '../../../client/harness/forks/forkGuard';
import { assetQueryOptions } from '../../../client/harness/assetTools/queryOptions';
import { ASSET_PROMPT } from '../../../shared/harness/assets';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'forkguard-')));
const repo = join(root, 'repo');
const wt = join(root, 'forks', 'f1');
mkdirSync(join(repo, 'src'), { recursive: true });
mkdirSync(join(wt, 'src'), { recursive: true });
mkdirSync(join(root, 'other'));

const rec: ForkRecord = {
  forkId: 'f1',
  harness: 'claude',
  sourceSessionId: 's',
  rootSessionId: 's',
  sourceTurn: 1,
  repoRoot: repo,
  sourceCwd: repo,
  cwd: wt,
  worktree: wt,
  baseCommit: 'abc',
  baseIsTurnEnd: true,
  title: 't',
  createdAt: 1,
  status: 'active',
};

describe('forkGuard', () => {
  it('blocks an edit in the main checkout and names the worktree path', () => {
    const r = guardEditPath(rec, 'Edit', {
      file_path: join(repo, 'src', 'new.ts'),
    });
    expect(r).toEqual({
      block: true,
      reason: `This session is a fork. Edit ${join(wt, 'src', 'new.ts')} instead.`,
    });
  });

  it('blocks through a symlink into the repo', () => {
    const link = join(root, 'link');
    symlinkSync(repo, link);
    const r = guardEditPath(rec, 'Write', { file_path: join(link, 'a.txt') });
    expect(r.block).toBe(true);
  });

  it('allows an edit inside the worktree', () => {
    expect(
      guardEditPath(rec, 'Write', { file_path: join(wt, 'src', 'a.ts') }),
    ).toEqual({ block: false });
  });

  it('allows a path outside the repo, and relative paths', () => {
    expect(
      guardEditPath(rec, 'Edit', { file_path: join(root, 'other', 'x') }),
    ).toEqual({ block: false });
    expect(guardEditPath(rec, 'Edit', { file_path: 'src/a.ts' })).toEqual({
      block: false,
    });
  });

  it('reads notebook_path for NotebookEdit', () => {
    const r = guardEditPath(rec, 'NotebookEdit', {
      notebook_path: join(repo, 'n.ipynb'),
    });
    expect(r.block).toBe(true);
  });

  it('ignores other tools', () => {
    expect(guardEditPath(rec, 'Bash', { file_path: join(repo, 'a') })).toEqual({
      block: false,
    });
  });

  it('note names the fork cwd and the repo root', () => {
    const n = forkPromptNote(rec);
    expect(n).toContain(wt);
    expect(n).toContain(repo);
    expect(n).not.toContain('\u2014');
  });

  it('fork proxy appends the note after the asset prompt and adds the hook', async () => {
    const o = withForkGuard(
      assetQueryOptions({ mcpServers: {}, allowedTools: [] }),
      rec,
    );
    expect(o.systemPrompt).toEqual({
      type: 'preset',
      preset: 'claude_code',
      append: `${ASSET_PROMPT}\n\n${forkPromptNote(rec)}`,
    });
    const m = o.hooks?.PreToolUse?.[0];
    expect(m?.matcher).toBe('Write|Edit|MultiEdit|NotebookEdit');
    const cb = m?.hooks[0];
    const out = await cb?.(
      {
        hook_event_name: 'PreToolUse',
        tool_name: 'Write',
        tool_input: { file_path: join(repo, 'b.txt') },
        tool_use_id: 'x',
      } as never,
      'x',
      { signal: new AbortController().signal },
    );
    expect(out).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: `This session is a fork. Edit ${join(wt, 'b.txt')} instead.`,
      },
    });
  });

  it('keeps existing hooks', () => {
    const existing = { hooks: [() => Promise.resolve({})] };
    const o = withForkGuard({ hooks: { PreToolUse: [existing] } }, rec);
    expect(o.hooks?.PreToolUse).toHaveLength(2);
    expect(o.hooks?.PreToolUse?.[0]).toBe(existing);
  });
});
