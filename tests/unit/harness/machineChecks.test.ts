import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  HEALTH_EVERY_MS,
  checkClaudeSignIn,
  createHealthCache,
  parseClaudeAuth,
  parseFileVault,
  parsePmset,
  runMachineChecks,
} from '../../../client/harness/remote/machineChecks';

const fixture = (name: string): string =>
  readFileSync(join(__dirname, 'fixtures', name), 'utf8');

type Run = (
  cmd: string,
  args: string[],
) => Promise<{ code: number | null; out: string }>;

function fakeRun(
  answers: Record<string, { code: number | null; out: string }>,
) {
  const calls: string[] = [];
  const run: Run = (cmd, args) => {
    const key = [cmd, ...args].join(' ');
    calls.push(key);
    return Promise.resolve(answers[key] ?? { code: 1, out: '' });
  };
  return { run, calls };
}

const PMSET = 'pmset -g';
const FDE = 'fdesetup status';
const AUTOLOGIN =
  'defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser';

describe('parsePmset', () => {
  it('reads sleep 0 with the powerd note, autorestart 1 and womp 1', () => {
    expect(parsePmset(fixture('pmset-always-on.txt'))).toEqual({
      sleep: 0,
      autorestart: 1,
      womp: 1,
    });
  });

  it('reads one line on its own', () => {
    expect(
      parsePmset(' sleep                 0 (sleep prevented by powerd)'),
    ).toEqual({ sleep: 0 });
    expect(parsePmset(' autorestart          1')).toEqual({ autorestart: 1 });
    expect(parsePmset(' womp                 1')).toEqual({ womp: 1 });
  });

  it('does not take displaysleep or disksleep for sleep; a missing key is absent', () => {
    expect(parsePmset(fixture('pmset-laptop.txt'))).toEqual({
      sleep: 1,
      womp: 0,
    });
    expect(parsePmset(' displaysleep 0\n disksleep 0')).toEqual({});
  });
});

describe('parseFileVault', () => {
  it('on, off, and anything else unknown', () => {
    expect(parseFileVault('FileVault is On.\n')).toBe('on');
    expect(parseFileVault('FileVault is Off.\n')).toBe('off');
    expect(parseFileVault('')).toBe('unknown');
    expect(parseFileVault('Error: something')).toBe('unknown');
  });
});

describe('parseClaudeAuth', () => {
  it('reads loggedIn only and ignores email and org fields', () => {
    expect(
      parseClaudeAuth(
        JSON.stringify({
          loggedIn: true,
          authMethod: 'claude.ai',
          email: 'someone@example.com',
          orgId: 'org-1',
          orgName: 'Acme',
        }),
      ),
    ).toBe('signed_in');
    expect(parseClaudeAuth(JSON.stringify({ loggedIn: false }))).toBe(
      'signed_out',
    );
  });

  it('bad JSON or a missing loggedIn is unknown', () => {
    expect(parseClaudeAuth('not json')).toBe('unknown');
    expect(parseClaudeAuth(JSON.stringify({ email: 'a@b.c' }))).toBe('unknown');
    expect(parseClaudeAuth(JSON.stringify({ loggedIn: 'yes' }))).toBe(
      'unknown',
    );
  });
});

describe('runMachineChecks', () => {
  it('a Mac set up to stay on reads ok everywhere', async () => {
    const { run, calls } = fakeRun({
      [PMSET]: { code: 0, out: fixture('pmset-always-on.txt') },
      [FDE]: { code: 0, out: 'FileVault is Off.\n' },
      [AUTOLOGIN]: { code: 0, out: 'someone\n' },
    });
    expect(
      await runMachineChecks({
        platform: 'darwin',
        run,
        background: () =>
          Promise.resolve({ openAtLogin: true, backgroundMode: true }),
      }),
    ).toEqual({
      loginItem: 'ok',
      background: 'ok',
      noSleep: 'ok',
      autoRestart: 'ok',
      wakeOnNetwork: 'ok',
      autoLogin: 'ok',
      fileVault: 'off',
    });
    // Read-only commands only, nothing else.
    expect(calls.sort()).toEqual([AUTOLOGIN, FDE, PMSET].sort());
  });

  it('the result never carries the auto-login user name', async () => {
    const { run } = fakeRun({
      [AUTOLOGIN]: { code: 0, out: 'secret-user\n' },
    });
    const r = await runMachineChecks({
      platform: 'darwin',
      run,
      background: () => Promise.resolve(null),
    });
    expect(JSON.stringify(r)).not.toContain('secret-user');
    expect(r.autoLogin).toBe('ok');
  });

  it('a laptop: sleep on, womp off, no autorestart key, no auto-login', async () => {
    const { run } = fakeRun({
      [PMSET]: { code: 0, out: fixture('pmset-laptop.txt') },
      [FDE]: { code: 0, out: 'FileVault is On.\n' },
      [AUTOLOGIN]: { code: 1, out: '' },
    });
    expect(
      await runMachineChecks({
        platform: 'darwin',
        run,
        background: () =>
          Promise.resolve({ openAtLogin: false, backgroundMode: false }),
      }),
    ).toEqual({
      loginItem: 'off',
      background: 'off',
      noSleep: 'off',
      autoRestart: 'unknown',
      wakeOnNetwork: 'off',
      autoLogin: 'off',
      fileVault: 'on',
    });
  });

  it('an old Studio (no background status) and failed commands read unknown', async () => {
    const { run } = fakeRun({
      [PMSET]: { code: null, out: '' },
      [FDE]: { code: null, out: '' },
      [AUTOLOGIN]: { code: null, out: '' },
    });
    expect(
      await runMachineChecks({
        platform: 'darwin',
        run,
        background: () => Promise.resolve(null),
      }),
    ).toEqual({
      loginItem: 'unknown',
      background: 'unknown',
      noSleep: 'unknown',
      autoRestart: 'unknown',
      wakeOnNetwork: 'unknown',
      autoLogin: 'unknown',
      fileVault: 'unknown',
    });
  });

  it('a throwing command or background status reads unknown, never throws', async () => {
    const r = await runMachineChecks({
      platform: 'darwin',
      run: () => Promise.reject(new Error('spawn failed')),
      background: () => Promise.reject(new Error('old studio')),
    });
    expect(Object.values(r).every((v) => v === 'unknown')).toBe(true);
  });

  it('linux gives unsupported and runs nothing', async () => {
    const { run, calls } = fakeRun({});
    const background = vi.fn(() =>
      Promise.resolve({ openAtLogin: true, backgroundMode: true }),
    );
    expect(
      await runMachineChecks({ platform: 'linux', run, background }),
    ).toEqual({
      loginItem: 'unsupported',
      background: 'unsupported',
      noSleep: 'unsupported',
      autoRestart: 'unsupported',
      wakeOnNetwork: 'unsupported',
      autoLogin: 'unsupported',
      fileVault: 'unsupported',
    });
    expect(calls).toEqual([]);
  });
});

describe('checkClaudeSignIn', () => {
  it('missing when no CLI is found', async () => {
    const { run, calls } = fakeRun({});
    expect(
      await checkClaudeSignIn({ detect: () => Promise.resolve(null), run }),
    ).toBe('missing');
    expect(calls).toEqual([]);
  });

  it('runs `claude auth status --json` with the detected CLI', async () => {
    const { run, calls } = fakeRun({
      '/opt/homebrew/bin/claude auth status --json': {
        code: 0,
        out: JSON.stringify({ loggedIn: true, email: 'x@y.z' }),
      },
    });
    expect(
      await checkClaudeSignIn({
        detect: () => Promise.resolve('/opt/homebrew/bin/claude'),
        run,
      }),
    ).toBe('signed_in');
    expect(calls).toEqual(['/opt/homebrew/bin/claude auth status --json']);
  });

  it('signed out still exits non-zero with JSON; a crash is unknown', async () => {
    const signedOut = fakeRun({
      'claude auth status --json': {
        code: 1,
        out: JSON.stringify({ loggedIn: false }),
      },
    });
    expect(
      await checkClaudeSignIn({
        detect: () => Promise.resolve('claude'),
        run: signedOut.run,
      }),
    ).toBe('signed_out');
    expect(
      await checkClaudeSignIn({
        detect: () => Promise.resolve('claude'),
        run: () => Promise.reject(new Error('boom')),
      }),
    ).toBe('unknown');
  });
});

describe('createHealthCache', () => {
  it('runs the checks once, reuses them for 10 minutes, and refresh always runs', async () => {
    let clock = 0;
    let n = 0;
    const cache = createHealthCache({
      collect: () => Promise.resolve(++n),
      now: () => clock,
    });
    expect(await Promise.all([cache.get(), cache.get()])).toEqual([1, 1]);
    clock = HEALTH_EVERY_MS - 1;
    expect(await cache.get()).toBe(1);
    clock = HEALTH_EVERY_MS;
    expect(await cache.get()).toBe(2);
    expect(await cache.refresh()).toBe(3);
    expect(await cache.get()).toBe(3);
  });

  it('a failed run is not cached', async () => {
    let fail = true;
    const cache = createHealthCache({
      collect: () =>
        fail ? Promise.reject(new Error('x')) : Promise.resolve(7),
      now: () => 0,
    });
    await expect(cache.get()).rejects.toThrow('x');
    fail = false;
    expect(await cache.get()).toBe(7);
  });
});
