// findOrInstallClaudeCli: a session that finds no Claude Code at all asks
// Ugly Studio to install it (native.cli.ensure), then detects again and runs
// whatever Studio put there. Detection and the bridge are fakes: no test
// installs anything.
import { afterEach, describe, expect, it, vi } from 'vitest';

interface Fakes {
  /** detectClaudeCli answers, in call order (the last one repeats). */
  detects: (string | null)[];
  /** native.cli.ensure; absent = an older Studio without the channel. */
  ensure?: () => Promise<unknown>;
}

async function load(f: Fakes) {
  vi.resetModules();
  let i = 0;
  const detect = vi.fn(async () => {
    const v = f.detects[Math.min(i, f.detects.length - 1)] ?? null;
    i++;
    return v;
  });
  const ensure = vi.fn(async (p: { cli: string }) => {
    if (p.cli !== 'claude') throw new Error('bad cli');
    if (!f.ensure) throw new Error('NativeUnavailable: cli.ensure');
    return f.ensure();
  });
  vi.doMock('ugly-app/native', () => ({ native: { cli: { ensure } } }));
  vi.doMock('../../../client/studio/agent/claudeCliDetect', () => ({
    detectClaudeCli: detect,
  }));
  const m = await import('../../../client/studio/agent/claudeCliInstall');
  return { m, detect, ensure };
}

afterEach(() => {
  vi.doUnmock('ugly-app/native');
  vi.doUnmock('../../../client/studio/agent/claudeCliDetect');
  vi.restoreAllMocks();
  vi.resetModules();
});

describe('findOrInstallClaudeCli', () => {
  it('asks Studio only when no copy exists', async () => {
    const { m, ensure, detect } = await load({
      detects: ['/opt/homebrew/bin/claude'],
      ensure: async () => ({
        status: 'present',
        path: '/x',
        version: '1.0.0',
      }),
    });
    const onInstalling = vi.fn();
    const r = await m.findOrInstallClaudeCli('/Users/a/p', onInstalling);
    expect(r).toEqual({ path: '/opt/homebrew/bin/claude' });
    expect(ensure).not.toHaveBeenCalled();
    expect(onInstalling).not.toHaveBeenCalled();
    expect(detect).toHaveBeenCalledWith('/Users/a/p');
  });

  it('an older Studio without cli.ensure reads as unsupported and shows where to install', async () => {
    const { m } = await load({ detects: [null] });
    expect(await m.askStudioToInstallClaude()).toEqual({
      result: 'unsupported',
    });
    const r = await m.findOrInstallClaudeCli('/Users/a/p');
    expect(r.path).toBeNull();
    expect(r.failure).toBe(m.CLAUDE_NOT_FOUND);
  });

  it('after an install the session runs the new launcher', async () => {
    const { m, ensure, detect } = await load({
      detects: [null, '/h/.local/bin/claude'],
      ensure: async () => ({
        status: 'installed',
        path: '/h/.local/bin/claude',
        version: '2.1.354',
      }),
    });
    const onInstalling = vi.fn();
    const r = await m.findOrInstallClaudeCli('/h/p', onInstalling);
    expect(r).toEqual({ path: '/h/.local/bin/claude' });
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(onInstalling).toHaveBeenCalledTimes(1);
    expect(detect).toHaveBeenCalledTimes(2);
  });

  it('a failed install says why', async () => {
    const { m } = await load({
      detects: [null],
      ensure: async () => ({
        status: 'failed',
        path: null,
        version: null,
        message: 'curl exited 6',
      }),
    });
    const r = await m.findOrInstallClaudeCli('/h/p');
    expect(r).toEqual({
      path: null,
      failure:
        'Ugly Studio could not install Claude Code: curl exited 6. Try Install in Ugly Studio Settings, Coding CLIs.',
    });
  });

  it('an answer of the wrong shape reads as unsupported', async () => {
    const { m } = await load({
      detects: [null],
      ensure: async () => ({ status: 'maybe' }),
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await m.askStudioToInstallClaude()).result).toBe('unsupported');
  });
});

describe('findOrStartClaudeInstall (remote starts)', () => {
  it('a copy on the computer runs without asking Studio', async () => {
    const { m, ensure } = await load({ detects: ['/h/.local/bin/claude'] });
    expect(await m.findOrStartClaudeInstall('/h/p')).toEqual({
      path: '/h/.local/bin/claude',
    });
    expect(ensure).not.toHaveBeenCalled();
  });

  it('starts the install in the background and says to start again, without waiting for it', async () => {
    let finish: (v: unknown) => void = () => undefined;
    const { m, ensure } = await load({
      detects: [null],
      ensure: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    });
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const r = await m.findOrStartClaudeInstall('/h/p', 5);
    expect(r).toEqual({ path: null, failure: m.CLAUDE_INSTALLING_REMOTE });
    expect(m.CLAUDE_INSTALLING_REMOTE).toBe(
      'Installing Claude Code on this computer through Ugly Studio. Start the session again in a few minutes.',
    );
    expect(ensure).toHaveBeenCalledTimes(1);
    finish({ status: 'installed', path: '/h/.local/bin/claude', version: '2' });
    await new Promise((res) => setTimeout(res, 0));
    expect(info).toHaveBeenCalled();
  });

  it('an older Studio without cli.ensure says where to install', async () => {
    const { m } = await load({ detects: [null] });
    expect(await m.findOrStartClaudeInstall('/h/p', 50)).toEqual({
      path: null,
      failure: m.CLAUDE_NOT_FOUND,
    });
  });
});
