import { z } from 'zod';
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { BINARIES_ROOT, findTool } from 'ugly-app/native/server/binaries';
import {
  GithubAuthRequest,
  GithubLogin,
  accountArgs,
  type GithubAuthState,
} from '../../../shared/harness/githubAuth';
import { run } from './gitRun';

// One interactive login per desktop CLI. Only the caller that started it
// can retrieve its short-lived code. gh owns the OAuth exchange and storage.
interface Attempt {
  id: string;
  state: GithubAuthState;
  stop: () => void;
}
let current: Attempt | undefined;
const error = (message: string): GithubAuthState => ({
  state: 'error',
  message,
});
const failed = () =>
  error(
    'GitHub sign-in failed or expired. Check the connection and try again.',
  );
const missing = () =>
  error('Install the GitHub CLI in Studio’s Bundled tools on this computer.');
async function account(): Promise<GithubAuthState> {
  try {
    const raw = await run(homedir(), 'gh', [
      'auth',
      'status',
      '--hostname',
      'github.com',
      '--json',
      'hosts',
      '--jq',
      '[.hosts["github.com"][]? | {login,active,state}]',
    ]);
    const rows = z
      .array(
        z.object({
          login: GithubLogin,
          active: z.boolean(),
          state: z.string(),
        }),
      )
      .parse(JSON.parse(raw));
    const active = rows.find((r) => r.active && r.state === 'success');
    if (active)
      return {
        state: 'connected',
        login: active.login,
        accounts: rows.map((r) => r.login),
        managed:
          Boolean(process.env.GH_TOKEN) || Boolean(process.env.GITHUB_TOKEN),
      };
  } catch (e) {
    if (e instanceof Error && e.message.includes('CLI is unavailable'))
      return missing();
  }
  return { state: 'disconnected' };
}

export function stopGithubLogin() {
  const old = current;
  current = undefined;
  if (old?.state.state === 'pending') old.stop();
}

export async function githubAuth(raw: unknown): Promise<GithubAuthState> {
  const q = GithubAuthRequest.parse(raw);
  if (q.op === 'status') return account();
  if ('login' in q) {
    const before = await account();
    if (
      before.state !== 'connected' ||
      before.managed ||
      current?.state.state === 'pending' ||
      (q.op === 'switch'
        ? !before.accounts?.includes(q.login)
        : before.login !== q.login)
    )
      return error('The GitHub account changed. Refresh and try again.');
    try {
      await run(homedir(), 'gh', accountArgs(q));
      return await account();
    } catch {
      return error(
        'GitHub could not complete this change on the selected computer.',
      );
    }
  }
  if (q.op === 'cancel') {
    if (current?.id === q.id) stopGithubLogin();
    return { state: 'disconnected' };
  }
  if (current?.id === q.id) return current.state;
  if (q.op === 'poll') return failed();
  if (current?.state.state === 'pending')
    return error('A GitHub sign-in is already in progress on this computer.');
  if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN)
    return error(
      'This computer uses an environment token. Check the token before signing in.',
    );
  const child = spawn(
    findTool(BINARIES_ROOT, 'gh') ?? 'gh',
    [
      'auth',
      'login',
      '--hostname',
      'github.com',
      '--web',
      '--git-protocol',
      'https',
      '--skip-ssh-key',
    ],
    {
      cwd: homedir(),
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 10 * 60_000,
      env: {
        ...process.env,
        GH_HOST: 'github.com',
        GH_BROWSER: process.platform === 'win32' ? 'cmd /c rem' : 'true',
        GH_NO_UPDATE_NOTIFIER: '1',
        NO_COLOR: '1',
      },
    },
  );
  const attempt: Attempt = {
    id: q.id,
    state: { state: 'pending' },
    stop: () => {
      child.kill();
    },
  };
  current = attempt;
  // Never log or forward the command output, account secrets or child errors.
  let tail = '';
  const read = (chunk: Buffer) => {
    if (
      current !== attempt ||
      attempt.state.state !== 'pending' ||
      attempt.state.code
    )
      return;
    tail = (tail + chunk.toString()).slice(-2048);
    const code = /one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})\b/i.exec(
      tail,
    )?.[1];
    if (code) {
      attempt.state = { state: 'pending', code: code.toUpperCase() };
      tail = '';
    }
  };
  child.stderr.on('data', read);
  child.stdout.on('data', read);
  child.once('error', () => {
    attempt.state = missing();
  });
  child.once('close', (status) => {
    if (current !== attempt || attempt.state.state !== 'pending') return;
    tail = '';
    if (status !== 0) {
      attempt.state = failed();
      return;
    }
    void account().then((result) => {
      attempt.state = result.state === 'connected' ? result : failed();
    });
  });
  return attempt.state;
}
