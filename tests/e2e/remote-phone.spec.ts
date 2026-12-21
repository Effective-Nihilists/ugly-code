import type {
  Options,
  PermissionResult,
  SDKMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { readdir, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import {
  authenticateAs,
  expectClean,
  testAccount,
  type TestAccount,
} from 'ugly-app/playwright';
import {
  SessionProxy,
  type ProxyDeps,
  type QueryLike,
} from '../../client/harness/proxy/SessionProxy';
import {
  createRelayLink,
  nodeWsFactory,
  type RelayLink,
} from '../../client/harness/remote/relayLink';
import {
  createRemoteHost,
  type RemoteHost,
} from '../../client/harness/remote/remoteHost';
import {
  aiEdit,
  aiInsert,
  aiRemove,
  NO_COMMENTS,
  nodeWriteFs,
} from '../../client/harness/index/aiCommentWrite';
import { insertedRecord } from '../../client/harness/index/aiInserted';
import { unknownHealth } from '../../client/harness/remote/machineChecks';
import { discoverSessionRepos } from '../../client/harness/git/sessionRepos';

const ASK_TEXT = 'why does sum start at zero';
import { findAiComments } from '../../shared/harness/aiComments';
import type { AiComment, AiScan } from '../../shared/harness/aiCommentSchemas';
import { aiCommentsMessage } from '../../shared/harness/aiCommentsMessage';
import type { RemoteSessionRow } from '../../shared/harness/remote';
import type {
  ProxyEvent,
  ProxySnapshot,
  UndoResult,
} from '../../shared/harness/types';

// Phone access end to end, against a real dev server with a local NATS (the relay
// delivers frames to the user's sockets through it). The desktop side runs in this
// process: the real relay link and computer host over a real SessionProxy whose
// Claude query is scripted. A phone-sized browser, signed in as the same user,
// lists the computer, opens the session and answers the approval; the desktop's
// tool callback must resolve "allow". There is no per-phone pairing: the sign-in
// plus the desktop switch is the gate. A second user is refused everywhere.
//
// Needs: the dev server started with NATS_URL (see PLAYWRIGHT_BASE_URL), e.g.
//   nats-server -js -p 4257 & PORT=4657 NATS_URL=nats://127.0.0.1:4257 npx ugly-app dev
//   PLAYWRIGHT_BASE_URL=http://localhost:4657 npx playwright test remote-phone --project=chromium
// Without NATS the relay cannot reach sockets on Node, so the spec skips.

const SID = 'e2e-remote-session-1';
/** The session the phone starts with New session (a scripted proxy answers for it). */
const NEW_SID = 'e2e-remote-session-new';
/** A Codex session (its thread id) waiting on a secret question. */
const CODEX_SID = 'e2e-remote-codex-thread-1';
const CODEX_QUESTION = 'Which API key should I use?';
/** A Codex session in a folder of repos: it edited mine/a.ts; others left edits too. */
const FOLDER_SID = 'e2e-remote-codex-folder-1';
const CODEX_SECRET = 'sk-e2e-not-shown';
/** A new Codex session started from the phone: the computer answers with its page id
 *  (Codex had not named the thread yet); the snapshot names the thread. */
const CODEX_PAGE = 'e2e-codex-page-1';
const CODEX_NEW = 'e2e-codex-thread-new';
/** When the scripted undo saved its recovery point. */
const RECOVERY_AT = 1_766_000_000_000;
const COMPUTER = { id: 'e2e-desk-k3m7q2zp', name: 'E2E Desk' };
const PHONE = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  deviceScaleFactor: 3,
};

type CanUse = NonNullable<Options['canUseTool']>;

/** A real git repo with one committed file and one uncommitted @ai comment in it. */
function makeAiRepo(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ugly-code-phone-ai-')));
  mkdirSync(join(dir, 'src'));
  const lines = [
    'export function total(xs: number[]): number {',
    '  let sum = 0;',
    '  for (const x of xs) {',
    '    sum += x;',
    '  }',
    '  return sum;',
    '}',
    '',
  ];
  writeFileSync(join(dir, 'src', 'app.ts'), lines.join('\n'));
  const git = (...a: string[]): void => {
    execFileSync(
      'git',
      ['-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', ...a],
      { cwd: dir, stdio: 'ignore' },
    );
  };
  git('init', '-q');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  // The comment is added after the commit, so it is the user's and uncommitted.
  lines.splice(5, 0, '  // @ai check the loop bound');
  writeFileSync(join(dir, 'src', 'app.ts'), lines.join('\n'));
  return dir;
}

/**
 * The real scan runs git through UglyNative's process.spawn, which a Node test has no
 * shell for (it fails silently and finds nothing). This spec lists the repo's src files
 * with the real comment finder instead; every comment here is the user's, uncommitted.
 */
async function scanRepoFiles(dir: string): Promise<AiScan> {
  const comments: AiComment[] = [];
  const src = join(dir, 'src');
  for (const name of (await readdir(src)).sort()) {
    const abs = join(src, name);
    const text = await readFile(abs, 'utf8');
    for (const m of findAiComments(text))
      comments.push({
        absPath: abs,
        repo: dir,
        relPath: `src/${name}`,
        line: m.line,
        endLine: m.endLine,
        opener: m.opener,
        body: m.body,
        rawLines: m.rawLines,
        origin: { kind: 'uncommitted' },
        byAgent: false,
        insertedHere: false,
        inSessionChange: false,
      });
  }
  return {
    comments,
    truncated: false,
    timedOut: false,
    scannedAt: Date.now(),
    errors: [],
  };
}

interface Desktop {
  proxy: SessionProxy;
  /** Calls the new session's scripted proxy got (method names). */
  newCalls: string[];
  canUse: () => CanUse;
  host: RemoteHost;
  link: RelayLink;
  /** What the phone answered the Codex session's question with. */
  codexAnswers: unknown[];
  /** The agent each phone New session asked for. */
  newHarness: unknown[];
  /** The diff scopes the phone asked for in the folder session. */
  folderScopes: { kind: string; paths?: string[] }[];
  /** Every task id the phone's relay calls reached (method calls of any task). */
  taskCalls: string[];
  stop: () => void;
}

/** A Claude query that never says anything on its own; the test drives the approval. */
function scriptedQuery(): QueryLike {
  return {
    interrupt: () => Promise.resolve(undefined),
    setModel: () => Promise.resolve(),
    getContextUsage: (() =>
      Promise.resolve({
        percentage: 12,
      })) as unknown as QueryLike['getContextUsage'],
    [Symbol.asyncIterator]() {
      return {
        next: () => new Promise<IteratorResult<SDKMessage>>(() => undefined),
      };
    },
  };
}

/** A temp git repo with one commit and an uncommitted edit to a.ts. */
function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ugly-code-phone-'));
  const git = (...args: string[]): void => {
    execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'e2e@example.com');
  git('config', 'user.name', 'E2E');
  writeFileSync(join(dir, 'a.ts'), 'export const a = 1;\n');
  git('add', 'a.ts');
  git('commit', '-q', '-m', 'Initial');
  writeFileSync(join(dir, 'a.ts'), 'export const a = 2;\n');
  return dir;
}

/**
 * A folder of two repos. The session edits mine/a.ts; another session left
 * uncommitted edits in mine/b.ts and keys/k.txt.
 */
function makeFolderOfRepos(): string {
  const folder = realpathSync(
    mkdtempSync(join(tmpdir(), 'ugly-code-phone-folder-')),
  );
  for (const [name, files] of [
    ['mine', ['a.ts', 'b.ts']],
    ['keys', ['k.txt']],
  ] as const) {
    const dir = join(folder, name);
    mkdirSync(dir);
    const git = (...args: string[]): void => {
      execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
    };
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'e2e@example.com');
    git('config', 'user.name', 'E2E');
    for (const f of files) writeFileSync(join(dir, f), `${f} one\n`);
    git('add', '.');
    git('commit', '-q', '-m', 'Initial');
    for (const f of files) writeFileSync(join(dir, f), `${f} two\n`);
  }
  return folder;
}

/** The folder session's snapshot: Codex edited mine/a.ts and nothing else. */
function folderSnap(base: ProxySnapshot, folder: string): ProxySnapshot {
  const a = join(folder, 'mine', 'a.ts');
  return {
    ...base,
    sessionId: FOLDER_SID,
    harness: 'codex',
    cwd: folder,
    state: 'idle',
    pending: [],
    queued: [],
    streamingText: '',
    turn: 1,
    items: [
      { kind: 'user', id: 'fu1', turn: 1, text: 'Change a.' },
      {
        kind: 'tool',
        id: 'fc1',
        turn: 1,
        name: 'Edit',
        input: { file_path: a, changes: [{ path: a, kind: 'update' }] },
        status: 'done',
        paths: [a],
      },
      { kind: 'assistant', id: 'fa1', turn: 1, text: 'Changed a.' },
      { kind: 'turnEnd', id: 'fe1', turn: 1, paths: [a] },
    ],
  };
}

/** `git diff HEAD` in a repo of the folder, limited to `paths` when given. */
function folderDiff(root: string, paths?: string[]): string {
  return execFileSync(
    'git',
    ['-C', root, 'diff', '--no-color', 'HEAD', '--', ...(paths ?? [])],
    { encoding: 'utf8' },
  );
}

/** What Changes shows for every scope: the scripted edit to a.ts. */
const SCRIPTED_DIFF = [
  'diff --git a/a.ts b/a.ts',
  'index 1111111..2222222 100644',
  '--- a/a.ts',
  '+++ b/a.ts',
  '@@ -1 +1 @@',
  '-export const a = 1;',
  '+export const a = 2;',
  '',
].join('\n');

/** The new session's snapshot: one finished turn that edited a.ts. */
function newSessionSnap(base: ProxySnapshot, cwd: string): ProxySnapshot {
  return {
    ...base,
    sessionId: NEW_SID,
    cwd,
    state: 'idle',
    pending: [],
    queued: [],
    streamingText: '',
    turn: 1,
    items: [
      { kind: 'user', id: 'u1', turn: 1, text: 'Bump a to 2.' },
      { kind: 'assistant', id: 'a1', turn: 1, text: 'Done: a is 2 now.' },
      {
        kind: 'turnEnd',
        id: 't1',
        turn: 1,
        summary: 'Edited a.ts',
        paths: [join(cwd, 'a.ts')],
        undoable: true,
      },
    ],
  };
}

/** The Codex session's snapshot: a secret question until the phone answers it. */
function codexSnap(
  base: ProxySnapshot,
  cwd: string,
  answered: boolean,
): ProxySnapshot {
  return {
    ...base,
    sessionId: CODEX_SID,
    harness: 'codex',
    cwd,
    state: answered ? 'idle' : 'needs_you',
    items: [],
    streamingText: '',
    queued: [],
    turn: 0,
    pending: answered
      ? []
      : [
          {
            id: 'codex-q-1',
            toolName: 'AskUserQuestion',
            askedAt: Date.now(),
            canAlwaysAllow: false,
            input: {
              questions: [
                {
                  question: CODEX_QUESTION,
                  header: 'Key',
                  options: [],
                  multiSelect: false,
                  secret: true,
                },
              ],
            },
          },
        ],
  };
}

async function startDesktop(
  origin: string,
  acct: TestAccount,
  repo: string,
  aiRepo: string,
  folder: string,
): Promise<Desktop> {
  const newCalls: string[] = [];
  const folderScopes: { kind: string; paths?: string[] }[] = [];
  const inFolder = (p: string): boolean => p.startsWith(`${folder}/`);
  const codexAnswers: unknown[] = [];
  const codexListeners = new Set<(e: ProxyEvent) => void>();
  let codexAnswered = false;
  let newStarted = false;
  const newHarness: unknown[] = [];
  const taskCalls: string[] = [];
  let codexNewStarted = false;
  /** The phone attached by the page id, so the computer now lists only the thread. */
  let codexMoved = false;
  let options: Options | undefined;
  const listeners = new Set<(e: ProxyEvent) => void>();
  const deps: ProxyDeps = {
    startQuery(prompt: AsyncIterable<SDKUserMessage>, o: Options) {
      options = o;
      void (async () => {
        for await (const _m of prompt) {
          // The scripted query reads prompts and says nothing.
        }
      })();
      return scriptedQuery();
    },
    loadHistory: () => Promise.resolve([]),
    maxSnapshotTurn: () => Promise.resolve(0),
    snapshot: () => Promise.resolve(false),
    snapshotEnd: () => Promise.resolve(null),
    restore: () => Promise.reject(new Error('no undo in e2e')),
    undoPreview: (turn: number) =>
      Promise.resolve({ turn, files: [], skipped: [] }),
    listRecoveries: () => Promise.resolve([]),
    restoreRecovery: () => Promise.reject(new Error('no recovery in e2e')),
    emit: (e) => {
      for (const l of listeners) l(e);
    },
    setTaskSnapshot: () => undefined,
    now: () => Date.now(),
  };
  const proxy = new SessionProxy(
    {
      sessionId: SID,
      cwd: aiRepo,
      resume: false,
      claudePath: '/bin/claude',
    },
    deps,
  );
  await proxy.start();
  await proxy.send('Run the unit tests and fix what fails.');

  const link = createRelayLink({
    origin,
    token: acct.token,
    ws: nodeWsFactory(),
    fetch: globalThis.fetch.bind(globalThis),
  });
  const rec = (p: unknown): Record<string, unknown> =>
    typeof p === 'object' && p !== null ? (p as Record<string, unknown>) : {};
  const host = createRemoteHost({
    link,
    // The real file system's paths (a macOS temp folder is a symlink into /private).
    realpath: (p) => realpath(p),
    computer: () => COMPUTER,
    now: () => Date.now(),
    // No machine checks in the spec: the heartbeat sends "unknown" for each.
    health: () => Promise.resolve(unknownHealth('UTC')),
    workspace: {
      sessionCwd: (sid) =>
        Promise.resolve(
          sid === NEW_SID
            ? repo
            : sid === SID
              ? aiRepo
              : sid === FOLDER_SID
                ? folder
                : null,
        ),
      sessionRunning: () => Promise.resolve(false),
      folders: {
        pickerStart: () => Promise.resolve({ home: repo, start: repo }),
        listDir: (path) =>
          Promise.resolve({
            path,
            parent: null,
            isRepo: path === repo,
            entries: [],
          }),
        findRepos: () =>
          Promise.resolve({
            repos: [{ path: repo, name: 'phone-repo' }],
            scannedAt: Date.now(),
            refreshing: false,
          }),
      },
      newSession: (cwd, harness) => {
        if (cwd !== repo) throw new Error(`unexpected folder ${cwd}`);
        newHarness.push(harness);
        if (harness === 'codex') {
          codexNewStarted = true;
          return Promise.resolve({ sessionId: CODEX_PAGE, harness: 'codex' });
        }
        newStarted = true;
        return Promise.resolve({ sessionId: NEW_SID });
      },
      // A folder of repos keeps no turn snapshots.
      turns: (cwd) => Promise.resolve(inFolder(cwd) ? [] : [1]),
      diff: (root, _sid, scope) => {
        if (!inFolder(root))
          return Promise.resolve({ diff: SCRIPTED_DIFF, truncated: false });
        folderScopes.push(scope);
        return Promise.resolve({
          diff: folderDiff(
            root,
            scope.kind === 'written' ? scope.paths : undefined,
          ),
          truncated: false,
        });
      },
      commits: () => Promise.resolve([]),
      // The real discovery: the folder's dirty repos, ranked by the session's writes.
      repos: (cwd, paths) =>
        cwd === folder
          ? discoverSessionRepos(cwd, paths)
          : Promise.resolve({ kind: 'single', root: repo }),
      commit: (root, paths, message) => {
        execFileSync('git', ['-C', root, 'add', '--', ...paths]);
        const out = execFileSync(
          'git',
          ['-C', root, 'commit', '-m', message, '--', ...paths],
          { encoding: 'utf8' },
        );
        return Promise.resolve({ ok: true, out });
      },
      tree: (dir) =>
        Promise.resolve(
          readdirSync(dir, { withFileTypes: true })
            .filter((e) => e.name !== '.git')
            .map((e) => ({
              name: e.name,
              path: join(dir, e.name),
              isDir: e.isDirectory(),
            })),
        ),
      readFile: (path) =>
        Promise.resolve({
          kind: 'text',
          text: readFileSync(path, 'utf8'),
          mtime: 1,
          editable: true,
        }),
      ai: {
        agentPaths: (sid) =>
          Promise.resolve(
            sid === FOLDER_SID ? [join(folder, 'mine', 'a.ts')] : [],
          ),
        scan: () => scanRepoFiles(aiRepo),
        // A spot that cannot hold a comment answers "Ask in chat"; this text stands in for one.
        insert: (r) =>
          r.text === ASK_TEXT
            ? Promise.resolve({
                ok: false as const,
                error: NO_COMMENTS,
                askInChat: true as const,
              })
            : aiInsert(nodeWriteFs(), r, insertedRecord),
        edit: (r) => aiEdit(nodeWriteFs(), r, insertedRecord),
        remove: (r) => aiRemove(nodeWriteFs(), r),
      },
    },
    tasks: {
      liveSessions: () =>
        Promise.resolve([
          SID,
          CODEX_SID,
          FOLDER_SID,
          ...(newStarted ? [NEW_SID] : []),
          ...(codexNewStarted ? [CODEX_PAGE, CODEX_NEW] : []),
        ]),
      async call(sid, method, payload) {
        taskCalls.push(sid);
        const p = rec(payload);
        if (sid === CODEX_PAGE || sid === CODEX_NEW) {
          // The new Codex session: one task, known by its page id and its thread id.
          switch (method) {
            case 'attach':
              if (sid === CODEX_PAGE) codexMoved = true;
              return {
                ...codexSnap(proxy.attach(), repo, true),
                sessionId: CODEX_NEW,
              };
            case 'ping':
              return { ok: true };
            case 'status':
              return { state: 'idle', pending: 0, sessionId: CODEX_NEW };
            default:
              throw new Error(`unknown new codex method ${method}`);
          }
        }
        if (sid === CODEX_SID) {
          // A Codex proxy: same wire, harness 'codex', one secret question pending.
          switch (method) {
            case 'attach':
              return codexSnap(proxy.attach(), repo, codexAnswered);
            case 'ping':
              return { ok: true };
            case 'status':
              return codexAnswered
                ? { state: 'idle', pending: 0 }
                : { state: 'needs_you', pending: 1 };
            case 'answer': {
              codexAnswers.push(p['decision']);
              codexAnswered = true;
              for (const l of codexListeners) {
                l({ type: 'pending', pending: [] });
                l({ type: 'state', state: 'idle' });
              }
              return { ok: true };
            }
            default:
              throw new Error(`unknown codex method ${method}`);
          }
        }
        if (sid === FOLDER_SID) {
          switch (method) {
            case 'attach':
              return folderSnap(proxy.attach(), folder);
            case 'ping':
              return { ok: true };
            case 'status':
              return { state: 'idle', pending: 0 };
            default:
              throw new Error(`unknown folder method ${method}`);
          }
        }
        if (sid === NEW_SID) {
          newCalls.push(method);
          switch (method) {
            case 'attach':
              return newSessionSnap(proxy.attach(), repo);
            case 'ping':
              return { ok: true };
            case 'status':
              return { state: 'idle', pending: 0 };
            case 'undoPreview':
              return {
                turn: Number(p['turn']),
                files: [
                  {
                    path: 'a.ts',
                    action: 'restore',
                    changedLater: false,
                    byTurn: true,
                  },
                ],
                skipped: [],
              };
            case 'recoveries':
              return newCalls.includes('undoTurn')
                ? [
                    {
                      ref: 'refs/ugly-code/e2e/1',
                      kind: 'undo',
                      turn: 1,
                      paths: ['a.ts'],
                      at: RECOVERY_AT,
                    },
                  ]
                : [];
            case 'restoreRecovery':
            case 'undoTurn': {
              const r: UndoResult = {
                recoveryRef: 'refs/ugly-code/e2e/1',
                restored: ['a.ts'],
                deleted: [],
                skipped: [],
              };
              return r;
            }
            default:
              throw new Error(`unknown method ${method}`);
          }
        }
        switch (method) {
          case 'attach':
            return proxy.attach();
          case 'send':
            return proxy.send(String(p['text']));
          case 'answer':
            return proxy.answer(
              String(p['approvalId']),
              p['decision'] as Parameters<SessionProxy['answer']>[1],
            );
          case 'interrupt':
            return proxy.interrupt();
          case 'ping':
            proxy.ping({
              viewerId: String(p['viewerId']),
              visible: p['visible'] === true,
              remote: true,
            });
            return { ok: true };
          case 'status': {
            const s = proxy.attach();
            return {
              state: s.state,
              pending: s.pending.length,
              ...proxy.presence(Date.now()),
            };
          }
          default:
            throw new Error(`unknown method ${method}`);
        }
      },
      listen(sid, cb) {
        const set = sid === CODEX_SID ? codexListeners : listeners;
        set.add(cb);
        return () => set.delete(cb);
      },
      start: () => Promise.resolve(),
    },
    listRows: () => {
      const s = proxy.attach();
      const status: RemoteSessionRow['status'] =
        s.state === 'needs_you'
          ? 'needs_you'
          : s.state === 'running'
            ? 'working'
            : 'idle';
      return Promise.resolve([
        {
          sessionId: SID,
          title: 'Fix the failing unit tests',
          repo: 'demo-app',
          lastActive: Date.now() - 60_000,
          status,
          pending: s.pending.length,
        },
        {
          sessionId: CODEX_SID,
          title: 'Wire the payments API',
          repo: 'pay-app',
          lastActive: Date.now() - 120_000,
          status: codexAnswered ? ('idle' as const) : ('needs_you' as const),
          pending: codexAnswered ? 0 : 1,
          harness: 'codex' as const,
        },
        ...(codexNewStarted
          ? [
              {
                sessionId: codexMoved ? CODEX_NEW : CODEX_PAGE,
                title: 'New session',
                repo: 'phone-repo',
                lastActive: Date.now(),
                status: 'idle' as const,
                pending: 0,
                harness: 'codex' as const,
              },
            ]
          : []),
        {
          sessionId: FOLDER_SID,
          title: 'Change a',
          repo: 'repos',
          lastActive: Date.now() - 180_000,
          status: 'idle' as const,
          pending: 0,
          harness: 'codex' as const,
        },
        ...(newStarted
          ? [
              {
                sessionId: NEW_SID,
                title: 'Bump a to 2',
                repo: 'phone-repo',
                lastActive: Date.now(),
                status: 'idle' as const,
                pending: 0,
              },
            ]
          : []),
      ]);
    },
  });
  const tick = setInterval(() => {
    void host.tick();
  }, 3000);
  await expect
    .poll(() => host.status().registered, { timeout: 20_000 })
    .toBe(true);
  if (options?.canUseTool === undefined)
    throw new Error('the proxy did not hand canUseTool to the query');
  const canUse = options.canUseTool;
  return {
    proxy,
    newCalls,
    codexAnswers,
    newHarness,
    folderScopes,
    taskCalls,
    canUse: () => canUse,
    host,
    link,
    stop: () => {
      clearInterval(tick);
      host.stop();
      link.close();
    },
  };
}

const HEALTH = {
  checks: {
    loginItem: 'ok',
    background: 'ok',
    noSleep: 'off',
    autoRestart: 'unknown',
    wakeOnNetwork: 'unknown',
    autoLogin: 'unknown',
    fileVault: 'unknown',
  },
  claude: 'signed_in',
  tz: 'UTC',
};

/** A heartbeat for the e2e computer; without `away` it also clears an earlier one. */
async function beat(page: Page, away?: string): Promise<void> {
  const res = await page.request.post('/api/remoteHeartbeat', {
    data: {
      input: {
        computerId: COMPUTER.id,
        health: HEALTH,
        ...(away === undefined ? {} : { away }),
      },
    },
  });
  expect(res.status()).toBe(200);
}

async function phonePage(
  browser: Browser,
  acct: TestAccount,
): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext(PHONE);
  const page = await ctx.newPage();
  await authenticateAs(page, acct);
  return { ctx, page };
}

test.describe('phone access', () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'one engine is enough for the relay',
  );
  test.skip(
    process.env['PLAYWRIGHT_BASE_URL'] === undefined,
    'needs a dev server started with NATS_URL (see the header)',
  );

  let owner: TestAccount;
  let stranger: TestAccount;
  let desktop: Desktop;
  let repo: string;
  let aiRepo = '';
  let folder = '';

  test.beforeAll(async ({ baseURL, browser }) => {
    owner = await testAccount('ugly-code-remote-owner');
    stranger = await testAccount('ugly-code-remote-stranger');
    repo = makeRepo();
    aiRepo = makeAiRepo();
    folder = makeFolderOfRepos();
    desktop = await startDesktop(baseURL ?? '', owner, repo, aiRepo, folder);
    // An aborted earlier run may have left the computer marked as going away.
    const { ctx, page } = await phonePage(browser, owner);
    await beat(page);
    await ctx.close();
  });

  test.afterAll(() => {
    desktop.stop(); // idempotent
    if (aiRepo !== '') rmSync(aiRepo, { recursive: true, force: true });
    if (folder !== '') rmSync(folder, { recursive: true, force: true });
  });

  test('with phone access on, a phone signed in as the owner answers approvals (also a large Write)', async ({
    browser,
  }, info) => {
    const decided: Promise<PermissionResult> = desktop.canUse()(
      'Bash',
      { command: 'pnpm run test' },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-e2e-1',
        suggestions: [],
      },
    );

    const { ctx, page } = await phonePage(browser, owner);
    await page.goto('/');
    await expect(page.locator('[data-id="remote-home"]')).toBeVisible();
    const computer = page.locator(`[data-id="remote-computer-${COMPUTER.id}"]`);
    await expect(
      computer.locator('[data-id="remote-computer-name"]'),
    ).toHaveText(COMPUTER.name);

    // No pairing: the owner's sign-in is enough while the switch is on.
    await expect(
      computer.locator('[data-id="remote-computer-state"]'),
    ).toHaveText('Online');
    const row = page.locator(`[data-id="remote-session-${SID}"]`);
    await expect(row).toContainText('Fix the failing unit tests');
    await expect(page.locator(`[data-id="remote-status-${SID}"]`)).toHaveText(
      'Needs you',
    );
    await page.screenshot({ path: info.outputPath('phone-home.png') });
    await expectClean(page);

    await row.click();
    await expect(page).toHaveURL(new RegExp(`/${COMPUTER.id}/${SID}$`));
    await expect(page.locator('[data-id="remote-session-title"]')).toHaveText(
      'Fix the failing unit tests',
    );
    const card = page.locator('[data-id="approval-card-tool-e2e-1"]');
    await expect(card).toBeVisible();
    await expect(card).toContainText('pnpm run test');
    await expect(page.locator('[data-id="remote-session-status"]')).toHaveText(
      'Needs you',
    );
    await page.screenshot({ path: info.outputPath('phone-session.png') });
    await expectClean(page);

    // The phone is a live viewer: the desktop proxy sees a remote viewer looking.
    await expect
      .poll(() => desktop.proxy.presence(Date.now()).remoteViewers)
      .toBeGreaterThan(0);

    await card.locator('[data-id="approval-allow"]').click();
    const r = await decided;
    expect(r.behavior).toBe('allow');
    await expect(card).toHaveCount(0);

    // A 120 KB Write: the phone gets a preview, answers it, and Claude gets the full input.
    const content = `export const big = '${'x'.repeat(120 * 1024)}';\n`;
    const write: Promise<PermissionResult> = desktop.canUse()(
      'Write',
      { file_path: '/w/demo-app/big.ts', content },
      {
        signal: new AbortController().signal,
        toolUseID: 'tool-e2e-write',
        suggestions: [],
      },
    );
    const wcard = page.locator('[data-id="approval-card-tool-e2e-write"]');
    await expect(wcard).toBeVisible();
    await expect(wcard).toContainText('big.ts');
    await wcard.locator('[data-id="approval-allow"]').click();
    const w = await write;
    expect(w.behavior).toBe('allow');
    expect(w.behavior === 'allow' && w.updatedInput?.['content']).toBe(content);
    await expect(wcard).toHaveCount(0);
    await ctx.close();
  });

  test('the phone starts a session, reviews and commits its changes, reads its code and undoes a turn', async ({
    browser,
  }, info) => {
    const { ctx, page } = await phonePage(browser, owner);
    await page.goto('/remote');

    // New session on the online computer: the picker lists the computer's folders.
    await page.locator(`[data-id="phone-new-session-${COMPUTER.id}"]`).click();
    const popup = page.locator('[data-id="new-session-popup"]');
    await expect(popup).toBeVisible();
    await expect(popup).not.toContainText('Claude Code was not found');
    await expect(popup).toContainText('phone-repo');
    await popup.locator('[data-id="new-session-start"]').click();
    await expect(page).toHaveURL(new RegExp(`/${COMPUTER.id}/${NEW_SID}$`));
    await expect(page.locator('[data-id="remote-session-title"]')).toHaveText(
      'Bump a to 2',
    );

    // Chat
    await expect(page.locator('[data-id="phone-tab-chat"]')).toBeVisible();
    await expect(page.locator('[data-id="turn-end-1"]')).toBeVisible();
    await page.screenshot({ path: info.outputPath('phone-tab-chat.png') });
    await expectClean(page);

    // Changes: the scripted diff, committed for real in the temp repo.
    await page.locator('[data-id="phone-tab-changes"]').click();
    await expect(page.locator('[data-id="diff-file-a.ts"]')).toBeVisible();
    await page.screenshot({ path: info.outputPath('phone-tab-changes.png') });
    await expectClean(page);
    await page.locator('[data-id="scope-uncommitted"]').click();
    await page.locator('[data-id="commit-open"]').click();
    await page.locator('[data-id="commit-message"] input').fill('Bump a to 2');
    await page.locator('[data-id="commit-submit"]').click();
    await expect(page.locator('[data-id="commit-modal"]')).toHaveCount(0);
    expect(
      execFileSync('git', ['-C', repo, 'log', '-1', '--format=%s'], {
        encoding: 'utf8',
      }).trim(),
    ).toBe('Bump a to 2');

    // Code: the changed file opens read-only (no Edit).
    await page.locator('[data-id="phone-tab-code"]').click();
    await page.locator(`[data-id="code-file-${join(repo, 'a.ts')}"]`).click();
    await expect(page.locator('[data-id="code-editor-host"]')).toContainText(
      'export const a = 2;',
    );
    await expect(page.locator('[data-id="code-mode-edit"]')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('phone-tab-code.png') });
    await expectClean(page);

    // Ask about a selection: the prompt goes into the composer for the user to
    // review and send. Nothing reaches Claude unseen.
    const line = page.locator('[data-id="code-editor"] .cm-line').first();
    const lb = await line.boundingBox();
    if (lb === null) throw new Error('code line has no box');
    await page.mouse.move(lb.x + 2, lb.y + lb.height / 2);
    await page.mouse.down();
    await page.mouse.move(lb.x + lb.width - 2, lb.y + lb.height / 2, {
      steps: 5,
    });
    await page.mouse.up();
    const sentBefore = desktop.newCalls.filter((m) => m === 'send').length;
    await page.locator('[data-id="selection-explain"]').click();
    const composer = page.locator('[data-id="composer-input"]');
    await expect(composer).toHaveValue(/^About a\.ts line 1:/);
    expect(desktop.newCalls.filter((m) => m === 'send')).toHaveLength(
      sentBefore,
    );
    await composer.fill('');

    // Undo: the confirm shows the preview, and the proxy gets undoTurn.
    await page.locator('[data-id="phone-tab-chat"]').click();
    await page.locator('[data-id="turn-menu-open-1"]').click();
    await page.locator('[data-id="undo-turn-1"]').click();
    await expect(page.locator('[data-id="undo-turn-modal"]')).toContainText(
      'a.ts',
    );
    await page.locator('[data-id="undo-turn-confirm"]').click();
    await expect(page.locator('[data-id="undo-turn-modal"]')).toHaveCount(0);
    expect(desktop.newCalls).toContain('undoTurn');

    // Restore what the undo replaced, from the phone's session menu.
    await page.locator('[data-id="phone-session-menu"]').click();
    const menu = page.locator('[data-id="phone-session-menu-popup"]');
    await expect(menu.locator('[data-id="menu-recoveries"]')).toContainText(
      'Before undo of turn 1',
    );
    await menu.locator(`[data-id="menu-restore-${RECOVERY_AT}"]`).click();
    await expect(menu.locator('[data-id="restore-confirm"]')).toContainText(
      'a.ts',
    );
    await menu.locator('[data-id="restore-confirm-yes"]').click();
    await expect(menu).toHaveCount(0);
    expect(desktop.newCalls).toContain('restoreRecovery');
    await expect(page.locator('[data-id="composer-input"]')).toHaveValue(
      'I restored files an undo had replaced: a.ts.',
    );
    await expectClean(page);
    await ctx.close();
  });

  test('the phone lists @ai comments, adds one from the file view, and puts the message in the composer', async ({
    browser,
  }, info) => {
    const file = join(aiRepo, 'src', 'app.ts');
    const { ctx, page } = await phonePage(browser, owner);
    await page.goto(`/${COMPUTER.id}/${SID}`);
    const pill = page.locator('[data-id="ai-tray-pill"]');
    await expect(pill).toHaveText('1 @ai', { timeout: 30_000 });
    await expectClean(page);

    // The tray is a sheet above the composer; open the existing comment's file.
    await pill.click();
    await expect(page.locator('[data-id="ai-tray"]')).toBeVisible();
    await page.screenshot({ path: info.outputPath('phone-ai-tray.png') });
    await expectClean(page);
    await page.locator('[data-id="ai-row-open-src/app.ts:6"]').click();
    const view = page.locator('[data-id="phone-file-view"]');
    await expect(view).toBeVisible();
    await expect(page.locator('[data-id="phone-file-line-6"]')).toHaveAttribute(
      'data-ai',
      'true',
    );
    await expect(
      page.locator('[data-id="phone-file-line-6"]'),
    ).toBeInViewport();

    // Long-press line 3: 500 ms, then "Add @ai comment".
    const target = page.locator('[data-id="phone-file-line-3"]');
    const box = await target.boundingBox();
    if (box === null) throw new Error('line 3 has no box');
    await page.mouse.move(box.x + 100, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    await page.locator('[data-id="phone-ai-add"]').click();
    await page
      .locator('[data-id="ai-input"]')
      .fill('rename this loop variable');
    await page.screenshot({ path: info.outputPath('phone-ai-add.png') });
    await page.locator('[data-id="ai-input-submit"]').click();
    await expect(page.locator('[data-id="phone-ai-add"]')).toHaveCount(0);
    // The file reloads: the new comment is on line 3, the old one moved to 7.
    await expect(page.locator('[data-id="phone-file-line-3"]')).toHaveAttribute(
      'data-ai',
      'true',
    );
    await page.locator('[data-id="phone-file-close"]').click();
    await expect(view).toHaveCount(0);
    await expect(pill).toHaveText('2 @ai', { timeout: 30_000 });

    // Send sheet in phone mode: this session only, then the composer.
    await pill.click();
    await page.locator('[data-id="ai-send"]').click();
    await expect(page.locator('[data-id="ai-send-sheet"]')).toBeVisible();
    await expect(page.locator('[data-id="ai-target-new"]')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('phone-ai-send.png') });
    await page.locator('[data-id="ai-put"]').click();
    const expected = aiCommentsMessage(
      [
        { absPath: file, line: 3, body: 'rename this loop variable' },
        { absPath: file, line: 7, body: 'check the loop bound' },
      ],
      aiRepo,
    ).text;
    await expect(page.locator('[data-id="composer-input"]')).toHaveValue(
      expected,
    );
    await expect(page.locator('[data-id="ai-send-sheet"]')).toHaveCount(0);
    await expectClean(page);
    await ctx.close();
  });

  test('Ask in chat from the phone file view keeps the text the user typed', async ({
    browser,
  }) => {
    const { ctx, page } = await phonePage(browser, owner);
    await page.goto(`/${COMPUTER.id}/${SID}`);
    const pill = page.locator('[data-id="ai-tray-pill"]');
    await expect(pill).not.toHaveText('', { timeout: 30_000 });
    await pill.click();
    await page.locator('[data-id="ai-row-open-src/app.ts:7"]').click();
    const target = page.locator('[data-id="phone-file-line-2"]');
    await expect(target).toBeVisible();
    const box = await target.boundingBox();
    if (box === null) throw new Error('line 2 has no box');
    await page.mouse.move(box.x + 100, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(700);
    await page.mouse.up();
    await page.locator('[data-id="phone-ai-add"]').click();
    await page.locator('[data-id="ai-input"]').fill(ASK_TEXT);
    await page.locator('[data-id="ai-input-submit"]').click();
    await page.locator('[data-id="phone-ai-ask"]').click();
    const composer = page.locator('[data-id="composer-input"]');
    await expect(composer).toHaveValue(/About src\/app\.ts line 2:/);
    await expect(composer).toHaveValue(new RegExp(`${ASK_TEXT}$`));
    await expectClean(page);
    await ctx.close();
  });

  test('a Codex session: its row and header say Codex, and a secret question is answered in a password field', async ({
    browser,
  }, info) => {
    const { ctx, page } = await phonePage(browser, owner);
    await page.goto('/remote');
    const row = page.locator(`[data-id="remote-session-${CODEX_SID}"]`);
    await expect(row).toContainText('Wire the payments API');
    await expect(row).toContainText('pay-app · Codex ·');
    await expect(
      page.locator(`[data-id="remote-status-${CODEX_SID}"]`),
    ).toHaveText('Needs you');
    // The Claude row does not name its agent.
    await expect(
      page.locator(`[data-id="remote-session-${SID}"]`),
    ).not.toContainText('Codex');
    await page.screenshot({ path: info.outputPath('phone-home-codex.png') });
    await expectClean(page);

    await row.click();
    await expect(page).toHaveURL(new RegExp(`/${COMPUTER.id}/${CODEX_SID}$`));
    await expect(page.locator('[data-id="remote-session-title"]')).toHaveText(
      'Wire the payments API',
    );
    await expect(page.locator('[data-id="remote-session-sub"]')).toHaveText(
      `pay-app · Codex · ${COMPUTER.name}`,
    );
    const card = page.locator('[data-id="question-card-codex-q-1"]');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Codex has a question');
    await expect(card).toContainText(CODEX_QUESTION);
    await expect(page.locator('[data-id="composer-input"]')).toHaveAttribute(
      'placeholder',
      /^Message Codex\./,
    );
    await expect(card.locator('[data-id="question-0-other"]')).toHaveCount(0);
    const field = card
      .locator(
        '[data-id="question-0-secret"] input, input[data-id="question-0-secret"]',
      )
      .first();
    await expect(field).toHaveAttribute('type', 'password');
    await field.fill(CODEX_SECRET);
    await page.screenshot({
      path: info.outputPath('phone-codex-question.png'),
    });
    await expectClean(page);
    await card.locator('[data-id="question-submit"]').click();
    await expect
      .poll(() => desktop.codexAnswers)
      .toEqual([
        { behavior: 'allow', answers: { [CODEX_QUESTION]: CODEX_SECRET } },
      ]);
    await expect(card).toHaveCount(0);
    // The secret is never shown back on the page.
    expect(await page.locator('body').innerText()).not.toContain(CODEX_SECRET);
    await ctx.close();
  });

  test("Changes of a Codex session in a folder of repos shows only that session's edits first", async ({
    browser,
  }, info) => {
    const { ctx, page } = await phonePage(browser, owner);
    await page.goto(`/${COMPUTER.id}/${FOLDER_SID}`);
    await page.locator('[data-id="phone-tab-changes"]').click();
    // Only the repo it wrote to; keys holds another session's edit.
    await expect(page.locator('[data-id="changes-repo-mine"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.locator('[data-id="changes-repo-keys"]')).toHaveCount(0);
    await expect(page.locator('[data-id="scope-written"]')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.locator('[data-id="diff-file-a.ts"]')).toBeVisible();
    await expect(page.locator('[data-id="diff-file-b.ts"]')).toHaveCount(0);
    await expect(page.locator('[data-id="ask-claude-commit"]')).toHaveText(
      'Ask Codex to commit',
    );
    await page.screenshot({ path: info.outputPath('phone-changes-mine.png') });
    await expectClean(page);
    expect(desktop.folderScopes[0]).toEqual({
      kind: 'written',
      paths: [join(folder, 'mine', 'a.ts')],
    });

    // The whole repo and the other repos stay one tap away.
    await page.locator('[data-id="scope-uncommitted"]').click();
    await expect(page.locator('[data-id="diff-file-b.ts"]')).toBeVisible();
    await page.locator('[data-id="changes-other-repos"]').click();
    await page.locator('[data-id="changes-repo-keys"]').click();
    await expect(page.locator('[data-id="diff-file-k.txt"]')).toBeVisible();
    await page.screenshot({
      path: info.outputPath('phone-changes-others.png'),
    });
    await expectClean(page);
    await ctx.close();
  });

  test('the phone starts a new Codex session and its URL moves to the thread id', async ({
    browser,
  }, info) => {
    const { ctx, page } = await phonePage(browser, owner);
    let relayCalls = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/api/remoteCall')) relayCalls++;
    });
    await page.goto('/remote');
    await page.locator(`[data-id="phone-new-session-${COMPUTER.id}"]`).click();
    const popup = page.locator('[data-id="new-session-popup"]');
    await expect(popup).toContainText('phone-repo');
    const codex = popup.locator('[data-id="new-session-harness-codex"]');
    await codex.click();
    await expect(codex).toHaveAttribute('aria-selected', 'true');
    // No expectClean here: a modal always overlaps the page under it.
    await popup.screenshot({
      path: info.outputPath('phone-new-codex-popup.png'),
    });
    await popup.locator('[data-id="new-session-start"]').click();
    await expect.poll(() => desktop.newHarness.at(-1)).toBe('codex');
    // It opens on the page id, then moves to the thread Codex named.
    await expect(page).toHaveURL(new RegExp(`/${COMPUTER.id}/${CODEX_NEW}$`));
    // The page being left stays up for the length of the transition.
    await expect(page.locator('[data-id="remote-session-sub"]')).toHaveCount(1);
    await expect(page.locator('[data-id="remote-session-sub"]')).toHaveText(
      `phone-repo · Codex · ${COMPUTER.name}`,
    );
    await expect(page.locator('[data-id="composer-input"]')).toHaveAttribute(
      'aria-label',
      'Message Codex',
    );
    await page.screenshot({ path: info.outputPath('phone-new-codex.png') });
    await expectClean(page);
    // The move happens once. It used to repeat about 1,000 times a second, each
    // time asking the computer for its sessions again (the limit is 120 a minute).
    await page.waitForTimeout(1000);
    expect(relayCalls).toBeLessThan(30);
    await ctx.close();
  });

  test('the phone reads code read-only and highlighted with no language server, and media says to open it on the computer', async ({
    browser,
  }) => {
    const app = join(aiRepo, 'src', 'app.ts');
    const png = join(aiRepo, 'logo.png');
    // A 1x1 PNG; the phone never reads it.
    writeFileSync(
      png,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
        'base64',
      ),
    );
    const { ctx, page } = await phonePage(browser, owner);
    const lspRequests: string[] = [];
    page.on('request', (r) => {
      if (/harness-lsp|editorLspSession/.test(r.url()))
        lspRequests.push(r.url());
    });
    const callsBefore = desktop.taskCalls.length;
    try {
      await page.goto(`/${COMPUTER.id}/${SID}`);
      await page.locator('[data-id="phone-tab-code"]').click();
      await page.locator('[data-id="code-scope-all"]').click();
      await page
        .locator(`[data-id="code-tree-dir-${join(aiRepo, 'src')}"]`)
        .click();
      await page.locator(`[data-id="code-tree-file-${app}"]`).click();
      const editor = page.locator('[data-id="code-editor"] .cm-content');
      await expect(editor).toContainText('export function total');
      await expect(editor).toHaveAttribute('contenteditable', 'false');
      await expect(page.locator('[data-id="code-mode-edit"]')).toHaveCount(0);
      // Highlighted: keywords sit in token spans.
      await expect(
        page.locator('[data-id="code-editor"] .cm-line span[class]').first(),
      ).toBeVisible();
      await expect(page.locator('[data-id="code-lsp-status"]')).toHaveCount(0);
      await expectClean(page);

      // A media file: the phone does not fetch it, it says where to open it.
      const toggle = page.locator('[data-id="code-files-toggle"]');
      if (await toggle.isVisible()) await toggle.click();
      await page.locator(`[data-id="code-tree-file-${png}"]`).click();
      await expect(page.locator('[data-id="code-media-remote"]')).toHaveText(
        'Open this file on your computer.',
      );
      await expectClean(page);
      // No harness-lsp anywhere: not over the relay, not as a page request.
      expect(
        desktop.taskCalls
          .slice(callsBefore)
          .filter((id) => id === 'harness-lsp'),
      ).toEqual([]);
      expect(lspRequests).toEqual([]);
    } finally {
      rmSync(png, { force: true });
      await ctx.close();
    }
  });

  test('a heartbeat that says the Mac is going to sleep makes the card read Asleep', async ({
    browser,
  }) => {
    const { ctx, page } = await phonePage(browser, owner);
    try {
      await beat(page, 'sleep');
      await page.goto('/remote');
      const computer = page.locator(
        `[data-id="remote-computer-${COMPUTER.id}"]`,
      );
      const state = computer.locator('[data-id="remote-computer-state"]');
      await expect(state).toHaveText('Asleep');
      await expect(
        computer.locator('[data-id="remote-computer-hint"]'),
      ).toContainText('Wake the Mac');
      // An offline computer is not asked for sessions and cannot start one.
      await expect(
        computer.locator(`[data-id="phone-new-session-${COMPUTER.id}"]`),
      ).toHaveCount(0);
      // A heartbeat without `away` is the Mac coming back.
      await beat(page);
      await page.reload();
      await expect(state).toHaveText('Online');
    } finally {
      await beat(page); // never leave the shared computer asleep
      await ctx.close();
    }
  });

  test('phone access off: the computer shows Offline', async ({ browser }) => {
    // The desktop switch also sends an `off` heartbeat first (the unit tests
    // cover that); a link that just stops, as here, goes silent and reads Offline.
    desktop.stop();
    const { ctx, page } = await phonePage(browser, owner);
    await page.goto('/remote');
    const computer = page.locator(`[data-id="remote-computer-${COMPUTER.id}"]`);
    await expect(
      computer.locator('[data-id="remote-computer-state"]'),
    ).toContainText('Offline since', { timeout: 30_000 });
    await expect(page.locator(`[data-id="remote-session-${SID}"]`)).toHaveCount(
      0,
    );
    await ctx.close();
  });

  test('a different user is refused', async ({ browser, baseURL }) => {
    const { ctx, page } = await phonePage(browser, stranger);

    // The stranger is signed in (their own list works, and is empty of the owner's computer).
    const mine = await page.request.post(
      `${baseURL ?? ''}/api/remoteComputers`,
      { data: { input: {} } },
    );
    expect(mine.status()).toBe(200);
    expect(JSON.stringify(await mine.json())).not.toContain(COMPUTER.id);

    // The API: a call to the owner's computer is refused and nothing is delivered.
    // (Node answers 500 and Workers 400, both with the refusal's text: ugly-app has no 403.)
    const res = await page.request.post(`${baseURL ?? ''}/api/remoteCall`, {
      data: {
        input: {
          computerId: COMPUTER.id,
          callId: 'c-stranger-0001',
          viewerId: 'v-stranger-0001',
          sessionId: SID,
          method: 'attach',
        },
      },
    });
    expect([400, 403, 500]).toContain(res.status());
    expect(JSON.stringify(await res.json())).toContain(
      'not linked to your account',
    );

    // Registering the owner's computer id as their own is refused too.
    const reg = await page.request.post(
      `${baseURL ?? ''}/api/remoteRegisterComputer`,
      {
        data: { input: { computerId: COMPUTER.id, name: 'Mine now' } },
      },
    );
    expect([400, 403, 500]).toContain(reg.status());
    expect(JSON.stringify(await reg.json())).toContain(
      'belongs to another account',
    );

    // Their phone Home does not list it, and the session link says so.
    await page.goto('/remote');
    await expect(page.locator('[data-id="remote-home"]')).toBeVisible();
    await expect(
      page
        .locator('[data-id="remote-home-empty"], [data-id^="remote-computer-"]')
        .first(),
    ).toBeVisible();
    await expect(
      page.locator(`[data-id="remote-computer-${COMPUTER.id}"]`),
    ).toHaveCount(0);
    await page.goto(`/${COMPUTER.id}/${SID}`);
    await expect(page.locator('[data-id="remote-session-error"]')).toHaveText(
      'This computer is not linked to your account.',
    );
    // The owner's session is untouched by the attempts.
    expect(desktop.proxy.attach().items.some((i) => i.kind === 'user')).toBe(
      true,
    );
    await ctx.close();
  });
});
