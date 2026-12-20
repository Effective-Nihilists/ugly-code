import { describe, expect, it } from 'vitest';
import {
  cliCandidates,
  compareVersions,
  parseCliVersion,
  pickNewestCli,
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
});
