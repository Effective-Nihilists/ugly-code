import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  clearCodexCache,
  codexHomeDir,
  codexSessionRows,
  deleteCodexSession,
  scanCodexSessions,
  type CodexDeps,
} from '../../../client/harness/index/codexSessions';
import { deleteCodexThread } from '../../../client/harness/forks/forkService';

const PARENT = '01a26c06-e8ad-7d20-bdc2-793a4025875e';
const CHILD = '01a26c07-0000-7000-8000-000000000001';
const GRANDCHILD = '01a26c08-0000-7000-8000-000000000002';
const NAMED = '01a27554-f591-7a20-a6a8-3590f0c86984';
const HUGE = '01a28222-0afe-7e03-8758-b98a831f8e8b';

let home: string;

function meta(
  id: string,
  over: Record<string, unknown> = {},
  pad = 0,
): Record<string, unknown> {
  return {
    timestamp: '2026-12-01T00:00:00.000Z',
    type: 'session_meta',
    payload: {
      id,
      timestamp: '2026-12-01T00:00:00.000Z',
      cwd: '/repo',
      source: 'vscode',
      thread_source: 'user',
      cli_version: '0.179.0',
      base_instructions: { text: 'x'.repeat(pad) },
      ...over,
    },
  };
}

function userItem(text: string): Record<string, unknown> {
  return {
    type: 'response_item',
    payload: {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text }],
    },
  };
}

function devItem(text: string): Record<string, unknown> {
  return {
    type: 'response_item',
    payload: {
      type: 'message',
      role: 'developer',
      content: [{ type: 'input_text', text }],
    },
  };
}

function subSource(parent: string): Record<string, unknown> {
  return {
    source: {
      subagent: {
        thread_spawn: {
          parent_thread_id: parent,
          depth: 1,
          agent_path: '/root/x',
          agent_nickname: 'Curie',
        },
      },
    },
    thread_source: 'subagent',
  };
}

async function rollout(
  day: string,
  id: string,
  lines: Record<string, unknown>[],
  mtime: number,
): Promise<string> {
  const dir = join(home, 'sessions', ...day.split('/'));
  await mkdir(dir, { recursive: true });
  const p = join(
    dir,
    `rollout-${day.replace(/\//g, '-')}T00-00-00-${id}.jsonl`,
  );
  await writeFile(p, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  await utimes(p, mtime / 1000, mtime / 1000);
  return p;
}

function nodeDeps(over: Partial<CodexDeps> = {}): CodexDeps {
  return {
    codexHome: home,
    stat: async (p) => {
      try {
        const s = await lstat(p);
        return {
          size: s.size,
          mtimeMs: s.mtimeMs,
          isDirectory: s.isDirectory(),
        };
      } catch {
        return null;
      }
    },
    readdir: (p) => readdir(p),
    readRange: async (p, start, length) => {
      const fh = await open(p, 'r');
      try {
        const buf = Buffer.alloc(length);
        const { bytesRead } = await fh.read(buf, 0, length, start);
        return buf.subarray(0, bytesRead).toString('utf8');
      } finally {
        await fh.close();
      }
    },
    rm: (p) => rm(p, { force: true }),
    pruneRefs: async () => {},
    ...over,
  };
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'codex-home-'));
  clearCodexCache();
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

describe('codexHomeDir', () => {
  it('CODEX_HOME wins when set, else ~/.codex', () => {
    expect(codexHomeDir({ CODEX_HOME: '/x/c' }, '/Users/a')).toBe('/x/c');
    expect(codexHomeDir({ CODEX_HOME: '  ' }, '/Users/a')).toBe(
      '/Users/a/.codex',
    );
    expect(codexHomeDir({}, '/Users/a')).toBe('/Users/a/.codex');
  });
});

describe('scanCodexSessions', () => {
  it('keeps guardian reviewers out of the sidebar and accounts for them under the renamed parent', async () => {
    const day = '2026/12/26';
    const main = await rollout(
      day,
      PARENT,
      [meta(PARENT), userItem('/goal resume'), userItem('Actual prompt')],
      10000,
    );
    const review = await rollout(
      day,
      CHILD,
      [
        meta(CHILD, {
          parent_thread_id: PARENT,
          source: { subagent: { other: 'guardian' } },
          thread_source: 'guardian_review',
        }),
      ],
      11000,
    );
    await rollout(
      day,
      GRANDCHILD,
      [meta(GRANDCHILD, { source: { subagent: { other: 'guardian' } } })],
      12000,
    );
    await rollout(
      day,
      HUGE,
      [meta(HUGE, { thread_source: 'guardian_review' })],
      13000,
    );
    const rows = await scanCodexSessions(nodeDeps());
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe('Actual prompt');
    expect(rows[0].paths).toEqual([main, review]);
    await writeFile(
      join(home, 'session_index.jsonl'),
      [
        JSON.stringify({ id: PARENT, thread_name: 'Renamed' }),
        JSON.stringify({ id: CHILD, thread_name: 'Guardian review' }),
      ].join('\n'),
    );
    expect(await codexSessionRows(nodeDeps(), [PARENT])).toMatchObject([
      { sessionId: PARENT, title: 'Renamed', guardianIds: [CHILD] },
    ]);
  });

  it('lists parents, folds sub-agent sizes into them, titles from the first user message', async () => {
    const p = await rollout(
      '2026/12/05',
      PARENT,
      [
        meta(PARENT, { git: { branch: 'main', commit_hash: 'abc' } }),
        devItem('You are Codex'),
        userItem('# AGENTS.md instructions for /repo\n\n<INSTRUCTIONS>x'),
        userItem(
          '<environment_context>\n<cwd>/repo</cwd>\n</environment_context>',
        ),
        userItem('Build the reader UI'),
      ],
      1_700_000_000_000,
    );
    const c = await rollout(
      '2026/12/05',
      CHILD,
      [meta(CHILD, subSource(PARENT)), userItem('sub task')],
      1_700_000_100_000,
    );
    // A sub-agent of a sub-agent counts into the top-level thread.
    const g = await rollout(
      '2026/12/06',
      GRANDCHILD,
      [meta(GRANDCHILD, subSource(CHILD)), userItem('deeper')],
      1_700_000_200_000,
    );
    const rows = await scanCodexSessions(nodeDeps());
    expect(rows).toHaveLength(1);
    const [r] = rows;
    const size = async (f: string) => (await stat(f)).size;
    expect(r).toMatchObject({
      sessionId: PARENT,
      cwd: '/repo',
      branch: 'main',
      title: 'Build the reader UI',
      lastActive: 1_700_000_000_000,
      diskBytes: (await size(p)) + (await size(c)) + (await size(g)),
    });
    expect([...r.paths].sort()).toEqual([p, c, g].sort());
  });

  it('a session_index name wins, latest line first; missing index is fine', async () => {
    await rollout('2026/12/14', NAMED, [meta(NAMED), userItem('hello')], 1e12);
    expect((await scanCodexSessions(nodeDeps()))[0].title).toBe('hello');
    await writeFile(
      join(home, 'session_index.jsonl'),
      [
        { id: NAMED, thread_name: 'Old name', updated_at: 'a' },
        { id: 'other', thread_name: 'Nope', updated_at: 'b' },
        'not json',
        {
          id: NAMED,
          thread_name: 'Create five room proposals',
          updated_at: 'c',
        },
      ]
        .map((l) => (typeof l === 'string' ? l : JSON.stringify(l)))
        .join('\n') + '\n',
    );
    expect((await scanCodexSessions(nodeDeps()))[0].title).toBe(
      'Create five room proposals',
    );
  });

  it('reads the user_message event form too', async () => {
    await rollout(
      '2026/12/14',
      NAMED,
      [
        meta(NAMED),
        {
          type: 'event_msg',
          payload: { type: 'user_message', message: 'Fix the login bug' },
        },
      ],
      1e12,
    );
    expect((await scanCodexSessions(nodeDeps()))[0].title).toBe(
      'Fix the login bug',
    );
  });

  it('reads a session_meta line over 64 KB', async () => {
    await rollout(
      '2026/12/17',
      HUGE,
      [meta(HUGE, {}, 100 * 1024), userItem('big meta')],
      1e12,
    );
    const rows = await scanCodexSessions(nodeDeps());
    expect(rows.map((r) => r.title)).toEqual(['big meta']);
  });

  it('skips files that are not rollouts and lines that are not session_meta', async () => {
    const dir = join(home, 'sessions', '2026', '12', '01');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'notes.txt'), 'x');
    await writeFile(join(dir, 'rollout-bad.jsonl'), '{"type":"other"}\n');
    await writeFile(join(home, 'sessions', 'stray.jsonl'), 'x');
    expect(await scanCodexSessions(nodeDeps())).toEqual([]);
  });

  it('no sessions folder is an empty list', async () => {
    await rm(home, { recursive: true, force: true });
    expect(await scanCodexSessions(nodeDeps())).toEqual([]);
  });

  it('untitled when nothing real was asked', async () => {
    await rollout('2026/12/14', NAMED, [meta(NAMED)], 1e12);
    expect((await scanCodexSessions(nodeDeps()))[0].title).toBe(
      'Untitled session',
    );
  });

  it('reuses its parse while size and mtime hold, rereads after a change', async () => {
    const p = await rollout(
      '2026/12/14',
      NAMED,
      [meta(NAMED), userItem('hello')],
      1e12,
    );
    const base = nodeDeps();
    const readRange = vi.fn(base.readRange);
    const d = { ...base, readRange };
    await scanCodexSessions(d);
    const first = readRange.mock.calls.filter((c) => c[0] === p).length;
    expect(first).toBeGreaterThan(0);
    await scanCodexSessions(d);
    expect(readRange.mock.calls.filter((c) => c[0] === p).length).toBe(first);
    // The session grows: size and mtime change, the row follows.
    await writeFile(
      p,
      [meta(NAMED), userItem('hello'), userItem('more')]
        .map((l) => JSON.stringify(l))
        .join('\n') + '\n',
    );
    await utimes(p, 1_000_000_100, 1_000_000_100);
    const rows = await scanCodexSessions(d);
    expect(rows[0].lastActive).toBe(1_000_000_100_000);
    expect(rows[0].diskBytes).toBe((await stat(p)).size);
    expect(rows[0].title).toBe('hello');
  });
});

describe('codexSessionRows', () => {
  it('marks harness codex and live ids as idle', async () => {
    await rollout('2026/12/14', NAMED, [meta(NAMED), userItem('hi')], 1e12);
    await rollout('2026/12/17', HUGE, [meta(HUGE), userItem('yo')], 2e12);
    const rows = await codexSessionRows(nodeDeps(), [NAMED]);
    expect(rows.map((r) => [r.sessionId, r.harness, r.status]).sort()).toEqual(
      [
        [HUGE, 'codex', 'not_running'],
        [NAMED, 'codex', 'idle'],
      ].sort(),
    );
    expect(rows[0]).not.toHaveProperty('paths');
  });
});

describe('deleteCodexSession', () => {
  it('removes the rollout and its sub-agent rollouts and prunes refs', async () => {
    const p = await rollout('2026/12/05', PARENT, [meta(PARENT)], 1e12);
    const c = await rollout(
      '2026/12/05',
      CHILD,
      [meta(CHILD, subSource(PARENT))],
      1e12,
    );
    const keep = await rollout('2026/12/14', NAMED, [meta(NAMED)], 1e12);
    const pruneRefs = vi.fn(async () => {});
    const res = await deleteCodexSession(nodeDeps({ pruneRefs }), PARENT, []);
    expect(res).toEqual({ ok: true });
    await expect(stat(p)).rejects.toThrow();
    await expect(stat(c)).rejects.toThrow();
    await expect(stat(keep)).resolves.toBeTruthy();
    expect(pruneRefs).toHaveBeenCalledWith('/repo', PARENT);
  });

  it('a fork prunes its refs in the main repo and is forgotten', async () => {
    const p = await rollout('2026/12/05', PARENT, [meta(PARENT)], 1e12);
    const pruneRefs = vi.fn(async () => {});
    let file = JSON.stringify({
      v: 1,
      forks: [
        {
          forkId: PARENT,
          harness: 'codex',
          sourceSessionId: 's',
          rootSessionId: 's',
          sourceTurn: 1,
          repoRoot: '/main',
          sourceCwd: '/main',
          cwd: '/wt/f',
          worktree: '/wt/f',
          baseCommit: 'c',
          baseIsTurnEnd: true,
          title: 't',
          createdAt: 1,
          status: 'kept',
        },
      ],
    });
    const f = {
      home: '/h',
      fs: {
        readFile: async () => file,
        writeFile: async (_p: string, d: string) => {
          file = d;
        },
        rename: async () => {},
        mkdir: async () => {},
      },
    };
    const d = nodeDeps({ pruneRefs });
    expect(
      await deleteCodexThread(d, f, { sessionId: PARENT, live: [PARENT] }),
    ).toEqual({ ok: false });
    expect(
      await deleteCodexThread(d, f, { sessionId: PARENT, live: [] }),
    ).toEqual({ ok: true });
    await expect(stat(p)).rejects.toThrow();
    expect(pruneRefs).toHaveBeenCalledWith('/main', PARENT);
    expect(JSON.parse(file)).toEqual({ v: 1, forks: [] });
  });

  it('refuses a live session, a bad id and an unknown one', async () => {
    const p = await rollout('2026/12/05', PARENT, [meta(PARENT)], 1e12);
    const rmFn = vi.fn(async () => {});
    const d = nodeDeps({ rm: rmFn });
    expect(await deleteCodexSession(d, PARENT, [PARENT])).toEqual({
      ok: false,
    });
    expect(await deleteCodexSession(d, '../etc', [])).toEqual({ ok: false });
    expect(await deleteCodexSession(d, NAMED, [])).toEqual({ ok: false });
    expect(rmFn).not.toHaveBeenCalled();
    await expect(stat(p)).resolves.toBeTruthy();
  });

  it('a failed ref prune still deletes', async () => {
    await rollout('2026/12/05', PARENT, [meta(PARENT)], 1e12);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const d = nodeDeps({
      pruneRefs: async () => {
        throw new Error('no repo');
      },
    });
    expect(await deleteCodexSession(d, PARENT, [])).toEqual({ ok: true });
    expect(await scanCodexSessions(d)).toEqual([]);
    warn.mockRestore();
  });
});
