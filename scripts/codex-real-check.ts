// Real Codex run (spec question 4, plan Task 9). Not in CI: it spends real
// Codex usage. Run with
//
//   pnpm exec tsx scripts/codex-real-check.ts [--scratch <dir>] [--keep]
//
// It drives the installed ~/.local/bin/codex through the real app-server
// client and CodexSessionProxy, with CODEX_HOME set to a temp copy of
// ~/.codex/auth.json and ~/.codex/config.toml (approvals forced on in the copy
// only) and a temp git repo: start, one turn that writes hello.txt through a
// shell command (approval cards answered allow), resume in a new proxy,
// fork(1), the rollout scanner, model/list. PASS/FAIL per step; the temp home
// and repo are deleted at the end, also on failure. Nothing touches the real
// ~/.codex, and nothing is installed or updated.
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { createNodeUglyNative } from 'ugly-app/native';
import type { ChatItem, ProxyEvent } from '../shared/harness/types';
import { startAppServer } from '../client/harness/codex/appServer';
import {
  CodexSessionProxy,
  type CodexProxyDeps,
} from '../client/harness/codex/CodexSessionProxy';
import {
  listRecoveries,
  listTurnEnds,
  listTurnSnapshots,
  refExists,
  restoreRecovery,
  restoreTurn,
  takeTurnEndSnapshot,
  takeTurnSnapshot,
  turnEndRef,
  turnRef,
  undoPreview,
} from '../client/harness/git/turnSnapshots';
import {
  scanCodexSessions,
  type CodexDeps,
} from '../client/harness/index/codexSessions';

// turnSnapshots runs git through native.process, as in the proxy task.
const g = globalThis as typeof globalThis & { UglyNative?: unknown };
g.UglyNative = createNodeUglyNative();

const CODEX = join(homedir(), '.local', 'bin', 'codex');
const REAL_HOME = join(homedir(), '.codex');
const TURN_TIMEOUT_MS = 5 * 60_000;
const PROMPT =
  'Run exactly this shell command in the current directory and nothing else: ' +
  "printf 'hello from codex\\n' > hello.txt . Then reply with the single word done.";

interface Step {
  name: string;
  ok: boolean;
  ms: number;
  detail: string;
}

const steps: Step[] = [];

async function step(name: string, fn: () => Promise<string>): Promise<boolean> {
  const t0 = Date.now();
  try {
    const detail = await fn();
    steps.push({ name, ok: true, ms: Date.now() - t0, detail });
    console.log(`PASS ${name} (${String(Date.now() - t0)} ms) ${detail}`);
    return true;
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    steps.push({ name, ok: false, ms: Date.now() - t0, detail });
    console.log(`FAIL ${name} (${String(Date.now() - t0)} ms) ${detail}`);
    return false;
  }
}

function check(cond: boolean, what: string): asserts cond {
  if (!cond) throw new Error(what);
}

function args(): { scratch: string | undefined; keep: boolean } {
  const a = process.argv.slice(2);
  const i = a.indexOf('--scratch');
  const scratch = i >= 0 ? a[i + 1] : undefined;
  if (i >= 0 && (scratch === undefined || scratch.startsWith('--')))
    throw new Error('--scratch needs a directory');
  return {
    scratch: scratch !== undefined ? resolve(scratch) : undefined,
    keep: a.includes('--keep'),
  };
}

/** True when `p` is `dir` or inside it. */
function inside(p: string, dir: string): boolean {
  const r = relative(dir, p);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
}

/**
 * The config copy with approvals forced on. codex-cli 0.179 refuses
 * approval_policy "untrusted", so: "on-request" with a read-only sandbox,
 * where writing hello.txt needs the sandbox lifted and that asks first.
 * Top-level keys must come before the first table, so they go first and any
 * top-level approval_policy / sandbox_mode of the original is dropped.
 */
function forceApprovals(toml: string): string {
  const lines = toml.split('\n');
  const firstTable = lines.findIndex((l) => /^\s*\[/.test(l));
  const end = firstTable < 0 ? lines.length : firstTable;
  const kept = lines.filter(
    (l, i) => i >= end || !/^\s*(approval_policy|sandbox_mode)\s*=/.test(l),
  );
  return [
    '# codex-real-check: approvals forced on for this run (temp copy only).',
    'approval_policy = "on-request"',
    'sandbox_mode = "read-only"',
    ...kept,
  ].join('\n');
}

function git(cwd: string, a: string[]): string {
  return execFileSync('git', a, { cwd, encoding: 'utf8' });
}

/** Events of one proxy, with a way to wait for one. */
class Recorder {
  events: ProxyEvent[] = [];
  private waiters: (() => void)[] = [];
  answered = new Set<string>();
  approvals: string[] = [];
  proxy: CodexSessionProxy | undefined;

  emit = (e: ProxyEvent): void => {
    this.events.push(e);
    if (e.type === 'pending' && this.proxy)
      for (const p of e.pending) {
        if (this.answered.has(p.id)) continue;
        this.answered.add(p.id);
        const what =
          typeof p.input.command === 'string' ? p.input.command : p.toolName;
        this.approvals.push(`${p.toolName}: ${what}`);
        console.log(`  approval card: ${p.toolName}: ${what} -> allow`);
        const r = this.proxy.answer(p.id, { behavior: 'allow' });
        if (!r.ok) console.log(`  (answer refused for ${p.id})`);
      }
    for (const w of this.waiters.splice(0)) w();
  };

  items(): ChatItem[] {
    const m = new Map<string, ChatItem>();
    for (const e of this.events)
      if (e.type === 'items') for (const it of e.items) m.set(it.id, it);
    return [...m.values()];
  }

  async until<T>(
    pick: () => T | undefined,
    ms: number,
    what: string,
  ): Promise<T> {
    const deadline = Date.now() + ms;
    for (;;) {
      const v = pick();
      if (v !== undefined) return v;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`timed out waiting for ${what}`);
      await new Promise<void>((res) => {
        const t = setTimeout(res, Math.min(left, 1000));
        this.waiters.push(() => {
          clearTimeout(t);
          res();
        });
      });
    }
  }
}

function proxyDeps(
  rec: Recorder,
  cwd: string,
  env: NodeJS.ProcessEnv,
): CodexProxyDeps {
  return {
    appServer: () => startAppServer({ bin: CODEX, cwd, env }),
    snapshotTurns: (id) => listTurnSnapshots(cwd, id),
    historyTurnEnds: (id) => listTurnEnds(cwd, id),
    snapshot: async (id, turn) =>
      (await takeTurnSnapshot(cwd, id, turn)) !== null,
    snapshotEnd: (id, turn) => takeTurnEndSnapshot(cwd, id, turn),
    restore: (id, turn) => restoreTurn(cwd, id, turn),
    undoPreview: (id, turn) => undoPreview(cwd, id, turn),
    listRecoveries: (id) => listRecoveries(cwd, id),
    restoreRecovery: (id, ref) => restoreRecovery(cwd, id, ref),
    emit: rec.emit,
    setTaskSnapshot: () => undefined,
    now: () => Date.now(),
    // No choice store: the run must not write ~/.ugly-code.
  };
}

function scanDeps(codexHome: string): CodexDeps {
  return {
    codexHome,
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
    rm: () =>
      Promise.reject(
        new Error('codex-real-check never deletes through the scanner'),
      ),
    pruneRefs: () => Promise.resolve(),
  };
}

async function main(): Promise<number> {
  const { scratch, keep } = args();
  if (!existsSync(CODEX)) {
    console.log(`FAIL codex not installed at ${CODEX} (never installed here)`);
    return 1;
  }
  const version = execFileSync(CODEX, ['--version'], {
    encoding: 'utf8',
  }).trim();
  console.log(`codex: ${CODEX} (${version})`);

  const base = scratch ?? tmpdir();
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'codex-real-check-'));
  const codexHome = join(root, 'codex-home');
  const repo = join(root, 'repo');
  const t0 = Date.now();
  let first: CodexSessionProxy | undefined;
  let second: CodexSessionProxy | undefined;
  try {
    // Never the real home: the temp dir is a fresh mkdtemp outside ~/.codex.
    check(
      !inside(realpathSync(root), realpathSync(REAL_HOME)),
      'temp dir is inside ~/.codex',
    );
    await mkdir(codexHome);
    await copyFile(join(REAL_HOME, 'auth.json'), join(codexHome, 'auth.json'));
    const toml = await readFile(join(REAL_HOME, 'config.toml'), 'utf8');
    await writeFile(join(codexHome, 'config.toml'), forceApprovals(toml));
    await mkdir(repo);
    git(repo, ['init', '-q', '-b', 'main']);
    git(repo, ['config', 'user.email', 'check@example.invalid']);
    git(repo, ['config', 'user.name', 'codex-real-check']);
    await writeFile(join(repo, 'README.md'), '# scratch\n');
    git(repo, ['add', 'README.md']);
    git(repo, ['commit', '-q', '-m', 'init']);
    const repoReal = realpathSync(repo);

    const env: NodeJS.ProcessEnv = { ...process.env, CODEX_HOME: codexHome };
    // The one guard that matters: every spawn below gets this env.
    check(
      env.CODEX_HOME === codexHome &&
        inside(codexHome, root) &&
        realpathSync(codexHome) !== realpathSync(REAL_HOME),
      'CODEX_HOME is not the temp dir',
    );
    console.log(`CODEX_HOME=${codexHome}\nrepo=${repo}`);

    // 1. Start a new session.
    const rec1 = new Recorder();
    const pageId = 'codex-real-check-new';
    first = new CodexSessionProxy(
      { sessionId: pageId, cwd: repo, resume: false, cliPath: CODEX },
      proxyDeps(rec1, repo, env),
    );
    rec1.proxy = first;
    const p1 = first;
    let threadId = '';
    if (
      !(await step('start new session', async () => {
        await p1.start();
        threadId = p1.sessionId();
        check(threadId !== pageId, 'no thread id after start');
        return `thread ${threadId}`;
      }))
    )
      return 1;

    // 2. models().
    await step('models() non-empty', async () => {
      const m = await p1.models();
      check(m.length > 0, 'model/list returned nothing');
      return `${String(m.length)} models: ${m
        .slice(0, 4)
        .map((o) => o.value)
        .join(', ')}`;
    });

    // 3. One turn: approval card(s), hello.txt, turnEnd row, snapshot refs.
    await step('turn writes hello.txt (approval allowed)', async () => {
      const r = await p1.send(PROMPT);
      check(!r.queued, 'prompt was queued');
      const end = await rec1.until(
        () => rec1.items().find((i) => i.kind === 'turnEnd' && i.turn === 1),
        TURN_TIMEOUT_MS,
        'turnEnd of turn 1',
      );
      check(end.kind === 'turnEnd', 'not a turnEnd row');
      check(rec1.approvals.length > 0, 'no approval card appeared');
      const file = join(repo, 'hello.txt');
      check(existsSync(file), 'hello.txt was not written');
      const text = await readFile(file, 'utf8');
      const listed = end.paths.some(
        (p) => p === file || p === join(repoReal, 'hello.txt'),
      );
      check(
        listed,
        `turnEnd paths do not list hello.txt: ${end.paths.join(', ')}`,
      );
      return `${String(rec1.approvals.length)} approval(s); hello.txt=${JSON.stringify(text)}; turnEnd paths=${end.paths.join(', ')}`;
    });

    await step('git snapshot refs exist', async () => {
      const start = turnRef(threadId, 1);
      const end = turnEndRef(threadId, 1);
      check(await refExists(repo, start), `missing ${start}`);
      check(await refExists(repo, end), `missing ${end}`);
      return `${start}, ${end}`;
    });

    await step('close first proxy', async () => {
      await p1.close();
      first = undefined;
      return 'app-server closed';
    });

    // 4. Resume in a new proxy: history has the turn.
    const rec2 = new Recorder();
    second = new CodexSessionProxy(
      { sessionId: threadId, cwd: repo, resume: true, cliPath: CODEX },
      proxyDeps(rec2, repo, env),
    );
    rec2.proxy = second;
    const p2 = second;
    await step('resume in a new proxy', async () => {
      await p2.start();
      check(p2.sessionId() === threadId, `resumed ${p2.sessionId()}`);
      const snap = p2.attach();
      const user = snap.items.find(
        (i) => i.kind === 'user' && i.text.includes('hello.txt'),
      );
      const end = snap.items.find((i) => i.kind === 'turnEnd' && i.turn === 1);
      const tool = snap.items.find(
        (i) =>
          i.kind === 'tool' &&
          i.name === 'Bash' &&
          String(i.input.command).includes('hello.txt'),
      );
      check(user !== undefined, 'history has no user message of turn 1');
      check(end !== undefined, 'history has no turnEnd row of turn 1');
      check(tool !== undefined, 'history has no Bash item writing hello.txt');
      check(snap.turn === 1, `turn counter ${String(snap.turn)}`);
      check(
        end.kind === 'turnEnd' && end.undoable !== false,
        'history turn 1 is not undoable',
      );
      return `${String(snap.items.length)} items: ${snap.items
        .map((i) => i.kind)
        .join(', ')}`;
    });

    // 5. fork(1).
    let forkId = '';
    await step('fork(1)', async () => {
      const r = await p2.fork(1);
      forkId = r.sessionId;
      check(forkId !== '' && forkId !== threadId, `fork id ${forkId}`);
      return `new thread ${forkId}`;
    });

    await step('close resumed proxy', async () => {
      await p2.close();
      second = undefined;
      return 'app-server closed';
    });

    // 6. The rollout scanner, pointed at the temp home.
    await step('scan sessions in temp CODEX_HOME', async () => {
      const rows = await scanCodexSessions(scanDeps(codexHome));
      const row = rows.find((r) => r.sessionId === threadId);
      check(
        row !== undefined,
        `thread not listed; rows: ${rows.map((r) => r.sessionId).join(', ')}`,
      );
      check(
        realpathSync(row.cwd) === repoReal,
        `cwd ${row.cwd} is not the repo`,
      );
      check(
        row.title.startsWith('Run exactly this shell command'),
        `title "${row.title}"`,
      );
      check(row.diskBytes > 0, 'no disk bytes');
      check(
        row.paths.every((p) => inside(p, codexHome)),
        'rollout outside the temp home',
      );
      const fork = rows.find((r) => r.sessionId === forkId);
      return `${String(rows.length)} rows; title="${row.title.slice(0, 60)}" cwd=${row.cwd} disk=${String(row.diskBytes)} B${fork ? '; fork listed' : '; fork not listed (no rollout yet)'}`;
    });
  } catch (e) {
    console.log(`FAIL setup: ${e instanceof Error ? e.message : String(e)}`);
    steps.push({ name: 'setup', ok: false, ms: 0, detail: String(e) });
  } finally {
    await first?.close().catch(() => undefined);
    await second?.close().catch(() => undefined);
    if (keep) console.log(`kept ${root}`);
    else {
      await rm(root, { recursive: true, force: true });
      console.log(`deleted ${root}`);
    }
  }
  const failed = steps.filter((s) => !s.ok).length;
  console.log(
    `\n${failed === 0 ? 'PASS' : 'FAIL'}: ${String(steps.length - failed)}/${String(steps.length)} steps in ${String(Date.now() - t0)} ms (${version})`,
  );
  return failed === 0 ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e);
    process.exit(1);
  },
);
