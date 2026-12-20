// Read-only checks of how ready this Mac is to stay reachable from a phone. Every
// command only reads (`pmset -g`, `fdesetup status`, `defaults read`, `claude auth
// status --json`); nothing here changes a setting. Each result is a state, never
// the value read: the auto-login user name and the Claude account stay here.
import { z } from 'zod';
import type {
  CheckState,
  ClaudeSignIn,
  ComputerHealth,
  MachineChecks,
} from '../../../shared/harness/remote';

export type RunCommand = (
  cmd: string,
  args: string[],
) => Promise<{ code: number | null; out: string }>;

const PMSET_KEYS = ['sleep', 'autorestart', 'womp'] as const;

/** `pmset -g`: the keys we read, as numbers; a key that is not listed is absent. */
export function parsePmset(out: string): {
  sleep?: number;
  autorestart?: number;
  womp?: number;
} {
  const r: { sleep?: number; autorestart?: number; womp?: number } = {};
  for (const key of PMSET_KEYS) {
    // Anchored to the line start, so `displaysleep` and `disksleep` never match `sleep`.
    const m = new RegExp(`^[ \\t]*${key}[ \\t]+(\\d+)`, 'm').exec(out);
    if (m?.[1] !== undefined) r[key] = Number(m[1]);
  }
  return r;
}

export function parseFileVault(out: string): 'on' | 'off' | 'unknown' {
  if (out.includes('FileVault is On.')) return 'on';
  if (out.includes('FileVault is Off.')) return 'off';
  return 'unknown';
}

const ClaudeAuthSchema = z.object({ loggedIn: z.boolean() });

/** `claude auth status --json`: only `loggedIn` is read; email and org are dropped. */
export function parseClaudeAuth(
  out: string,
): 'signed_in' | 'signed_out' | 'unknown' {
  let json: unknown;
  try {
    json = JSON.parse(out);
  } catch {
    return 'unknown';
  }
  const r = ClaudeAuthSchema.safeParse(json);
  if (!r.success) return 'unknown';
  return r.data.loggedIn ? 'signed_in' : 'signed_out';
}

/** A command that could not run reads as null. */
async function tryRun(
  run: RunCommand,
  cmd: string,
  args: string[],
): Promise<{ code: number | null; out: string } | null> {
  try {
    const r = await run(cmd, args);
    return r.code === null ? null : r;
  } catch {
    return null;
  }
}

const is = (v: number | undefined, want: number): CheckState =>
  v === undefined ? 'unknown' : v === want ? 'ok' : 'off';

const UNSUPPORTED: MachineChecks = {
  loginItem: 'unsupported',
  background: 'unsupported',
  noSleep: 'unsupported',
  autoRestart: 'unsupported',
  wakeOnNetwork: 'unsupported',
  autoLogin: 'unsupported',
  fileVault: 'unsupported',
};

export async function runMachineChecks(d: {
  platform: string;
  run: RunCommand;
  /** Studio's login item and background mode; null on a Studio too old to say. */
  background(): Promise<{
    openAtLogin: boolean;
    backgroundMode: boolean;
  } | null>;
}): Promise<MachineChecks> {
  // macOS first: every row on another system reads "Not checked on this system".
  if (d.platform !== 'darwin') return { ...UNSUPPORTED };
  const [bg, pmset, fde, autoLogin] = await Promise.all([
    Promise.resolve()
      .then(() => d.background())
      .catch(() => null),
    tryRun(d.run, 'pmset', ['-g']),
    tryRun(d.run, 'fdesetup', ['status']),
    tryRun(d.run, 'defaults', [
      'read',
      '/Library/Preferences/com.apple.loginwindow',
      'autoLoginUser',
    ]),
  ]);
  const pm = pmset !== null && pmset.code === 0 ? parsePmset(pmset.out) : {};
  return {
    loginItem: bg === null ? 'unknown' : bg.openAtLogin ? 'ok' : 'off',
    background: bg === null ? 'unknown' : bg.backgroundMode ? 'ok' : 'off',
    noSleep: is(pm.sleep, 0),
    autoRestart: is(pm.autorestart, 1),
    wakeOnNetwork: is(pm.womp, 1),
    // Only whether a user is set; the name itself is never kept.
    autoLogin:
      autoLogin === null
        ? 'unknown'
        : autoLogin.code === 0 && autoLogin.out.trim() !== ''
          ? 'ok'
          : 'off',
    fileVault: fde === null ? 'unknown' : parseFileVault(fde.out),
  };
}

/** Is Claude Code signed in? `missing` when the CLI is not on this computer. */
export async function checkClaudeSignIn(d: {
  detect(): Promise<string | null>;
  run: RunCommand;
}): Promise<ClaudeSignIn> {
  let cli: string | null;
  try {
    cli = await d.detect();
  } catch {
    return 'unknown';
  }
  if (cli === null) return 'missing';
  // Signed out exits non-zero but still prints the JSON, so the code is not checked.
  const r = await tryRun(d.run, cli, ['auth', 'status', '--json']);
  return r === null ? 'unknown' : parseClaudeAuth(r.out);
}

/** The checks run again after this long (and whenever the desktop checklist asks). */
export const HEALTH_EVERY_MS = 10 * 60_000;

/**
 * Health for the heartbeat: the cached value while it is fresh, else one run of
 * the checks shared by every caller. `refresh` always runs them (the checklist).
 */
export function createHealthCache<T>(o: {
  collect(): Promise<T>;
  now(): number;
}): { get(): Promise<T>; refresh(): Promise<T> } {
  let cached: { at: number; value: T } | null = null;
  let running: Promise<T> | null = null;
  const refresh = (): Promise<T> => {
    running ??= o
      .collect()
      .then((value) => {
        cached = { at: o.now(), value };
        return value;
      })
      .finally(() => {
        running = null;
      });
    return running;
  };
  return {
    get: () =>
      cached !== null && o.now() - cached.at < HEALTH_EVERY_MS
        ? Promise.resolve(cached.value)
        : refresh(),
    refresh,
  };
}

/** This computer's time zone (empty when the runtime cannot say). */
export function timeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone.slice(0, 64);
  } catch {
    return '';
  }
}

/** Health with nothing checked yet: for a going-away beat that cannot wait for the checks. */
export function unknownHealth(tz: string): ComputerHealth {
  return {
    checks: {
      loginItem: 'unknown',
      background: 'unknown',
      noSleep: 'unknown',
      autoRestart: 'unknown',
      wakeOnNetwork: 'unknown',
      autoLogin: 'unknown',
      fileVault: 'unknown',
    },
    claude: 'unknown',
    tz,
  };
}
