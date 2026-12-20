import { describe, expect, it } from 'vitest';
import {
  chooseCli,
  cliCandidates,
  compareVersions,
  parseCliVersion,
  pickNewestCli,
  versionFromPath,
} from '../../../client/studio/agent/claudeCliPick';

describe('Claude Code CLI choice', () => {
  it('reads the version from --version output', () => {
    expect(parseCliVersion('2.1.352 (Claude Code)')).toBe('2.1.352');
    expect(parseCliVersion('nope')).toBeNull();
  });
  it('compares versions numerically', () => {
    expect(compareVersions('2.1.352', '2.1.119')).toBeGreaterThan(0);
    expect(compareVersions('2.1.9', '2.1.10')).toBeLessThan(0);
    expect(compareVersions('2.1.1', '2.1.1')).toBe(0);
  });
  it('runs the newest Claude Code on the machine, not the first one found', () => {
    expect(
      pickNewestCli([
        { path: '/opt/homebrew/bin/claude', version: '2.1.119' },
        { path: '/Users/a/.local/bin/claude', version: '2.1.118' },
        {
          path: '/Users/a/.vscode/extensions/anthropic.claude-code-2.1.352-darwin-arm64/resources/native-binary/claude',
          version: '2.1.352',
        },
        { path: '/broken', version: null },
      ]),
    ).toEqual({
      path: '/Users/a/.vscode/extensions/anthropic.claude-code-2.1.352-darwin-arm64/resources/native-binary/claude',
      version: '2.1.352',
    });
    expect(pickNewestCli([{ path: '/x', version: null }])).toBeNull();
  });
  it('looks in the installs Claude Code ships: Homebrew, the native installer, and editor extensions', () => {
    const c = cliCandidates('/Users/a', {
      '/Users/a/.local/share/claude/versions': ['2.1.118', '2.1.200'],
      '/Users/a/.vscode/extensions': [
        'anthropic.claude-code-2.1.352-darwin-arm64',
        'ms-python.python-1',
      ],
      '/Users/a/.cursor/extensions': [],
    });
    expect(c).toEqual(
      expect.arrayContaining([
        '/opt/homebrew/bin/claude',
        '/usr/local/bin/claude',
        '/Users/a/.local/bin/claude',
        '/Users/a/.local/share/claude/versions/2.1.200',
        '/Users/a/.vscode/extensions/anthropic.claude-code-2.1.352-darwin-arm64/resources/native-binary/claude',
      ]),
    );
    expect(c.some((p) => p.includes('ms-python'))).toBe(false);
  });
  it('reads a version from where an install lives, without running it', () => {
    expect(
      versionFromPath('/Users/a/.local/share/claude/versions/2.1.353'),
    ).toBe('2.1.353');
    expect(
      versionFromPath(
        '/Users/a/.vscode/extensions/anthropic.claude-code-2.1.352-darwin-arm64/resources/native-binary/claude',
      ),
    ).toBe('2.1.352');
    expect(
      versionFromPath('/opt/homebrew/Caskroom/claude-code/2.1.119/claude'),
    ).toBe('2.1.119');
    expect(versionFromPath('/opt/homebrew/bin/claude')).toBeNull();
    expect(versionFromPath('/Users/a/apps/v1.2.3/claude')).toBeNull();
  });
  it('lists the native installer before Homebrew and /usr/local', () => {
    const c = cliCandidates('/Users/a', {});
    expect(c.indexOf('/Users/a/.local/bin/claude')).toBeLessThan(
      c.indexOf('/opt/homebrew/bin/claude'),
    );
    expect(c.indexOf('/Users/a/.local/bin/claude')).toBeLessThan(
      c.indexOf('/usr/local/bin/claude'),
    );
  });
  it('chooses a known newer version over an unknown or older copy', () => {
    expect(
      chooseCli([
        { path: '/opt/homebrew/bin/claude', exists: true, version: null },
        { path: '/old', exists: true, version: '2.1.119' },
        { path: '/new', exists: true, version: '2.1.352' },
      ]),
    ).toMatchObject({ path: '/new', version: '2.1.352' });
  });
  it('falls back to the first copy that exists when no version is known', () => {
    expect(
      chooseCli([
        { path: '/gone', exists: false, version: null },
        { path: '/Users/a/.local/bin/claude', exists: true, version: null },
        { path: '/opt/homebrew/bin/claude', exists: true, version: null },
      ]),
    ).toMatchObject({ path: '/Users/a/.local/bin/claude', version: null });
    expect(
      chooseCli([{ path: '/gone', exists: false, version: null }]),
    ).toBeNull();
  });
  it('ignores a version for a copy that is not there', () => {
    expect(
      chooseCli([
        { path: '/gone', exists: false, version: '9.9.9' },
        { path: '/here', exists: true, version: '2.1.1' },
      ]),
    ).toMatchObject({ path: '/here' });
  });
});
