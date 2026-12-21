import { describe, expect, it } from 'vitest';
import {
  chooseCli,
  cliCandidates,
  cliListingDirs,
  compareVersions,
  isNativeLauncher,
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
    const c = cliCandidates(
      '/Users/a',
      {
        '/Users/a/.local/share/claude/versions': ['2.1.118', '2.1.200'],
        '/Users/a/.vscode/extensions': [
          'anthropic.claude-code-2.1.352-darwin-arm64',
          'ms-python.python-1',
        ],
        '/Users/a/.cursor/extensions': [],
      },
      'darwin',
    );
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
    const c = cliCandidates('/Users/a', {}, 'darwin');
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
        {
          path: '/opt/homebrew/bin/claude',
          exists: true,
          version: null,
          real: null,
        },
        { path: '/old', exists: true, version: '2.1.119', real: null },
        { path: '/new', exists: true, version: '2.1.352', real: null },
      ]),
    ).toMatchObject({ path: '/new', version: '2.1.352' });
  });
  it('falls back to the first copy that exists when no version is known', () => {
    expect(
      chooseCli([
        { path: '/gone', exists: false, version: null, real: null },
        {
          path: '/Users/a/.local/bin/claude',
          exists: true,
          version: null,
          real: null,
        },
        {
          path: '/opt/homebrew/bin/claude',
          exists: true,
          version: null,
          real: null,
        },
      ]),
    ).toMatchObject({ path: '/Users/a/.local/bin/claude', version: null });
    expect(
      chooseCli([{ path: '/gone', exists: false, version: null, real: null }]),
    ).toBeNull();
  });
  it('ignores a version for a copy that is not there', () => {
    expect(
      chooseCli([
        { path: '/gone', exists: false, version: '9.9.9', real: null },
        { path: '/here', exists: true, version: '2.1.1', real: null },
      ]),
    ).toMatchObject({ path: '/here' });
  });

  it('the native launcher wins over a newer editor copy', () => {
    expect(
      chooseCli([
        {
          path: '/Users/a/.local/bin/claude',
          exists: true,
          version: '2.1.353',
          real: '/Users/a/.local/share/claude/versions/2.1.353',
        },
        { path: EXT_MAC, exists: true, version: '2.1.400', real: EXT_MAC },
      ]),
    ).toEqual({
      path: '/Users/a/.local/bin/claude',
      version: '2.1.353',
      why: 'the native installer launcher',
    });
  });
  it('a versions path is never chosen while the launcher exists', () => {
    const v = '/Users/a/.local/share/claude/versions/2.1.354';
    expect(
      chooseCli([
        {
          path: '/Users/a/.local/bin/claude',
          exists: true,
          version: '2.1.353',
          real: '/Users/a/.local/share/claude/versions/2.1.353',
        },
        { path: v, exists: true, version: '2.1.354', real: v },
      ]),
    ).toMatchObject({ path: '/Users/a/.local/bin/claude' });
  });
  it('without a launcher the newest copy still wins', () => {
    expect(
      chooseCli([
        {
          path: '/Users/a/.local/bin/claude',
          exists: false,
          version: null,
          real: null,
        },
        {
          path: '/opt/homebrew/bin/claude',
          exists: true,
          version: '2.1.119',
          real: '/opt/homebrew/Caskroom/claude-code/2.1.119/claude',
        },
        { path: EXT_MAC, exists: true, version: '2.1.400', real: EXT_MAC },
      ]),
    ).toMatchObject({ path: EXT_MAC, version: '2.1.400' });
  });
  it('a plain file at ~/.local/bin/claude is not a launcher', () => {
    const plain = '/Users/a/.local/bin/claude';
    expect(isNativeLauncher(plain, plain)).toBe(false);
    expect(isNativeLauncher(plain, null)).toBe(false);
    expect(
      isNativeLauncher(plain, '/Users/a/.local/share/claude/versions/2.1.353'),
    ).toBe(true);
    expect(
      chooseCli([
        { path: plain, exists: true, version: '2.1.100', real: plain },
        { path: EXT_MAC, exists: true, version: '2.1.400', real: EXT_MAC },
      ]),
    ).toMatchObject({ path: EXT_MAC });
    // Windows ships the launcher as a copy, not a link.
    const win = 'C:\\Users\\a\\.local\\bin\\claude.exe';
    expect(isNativeLauncher(win, win)).toBe(true);
  });
  it('win32 candidates use claude.exe, backslashes, editor win32-x64 folders, and no npm .cmd', () => {
    const h = 'C:\\Users\\a';
    const c = cliCandidates(
      h,
      {
        [`${h}\\.local\\share\\claude\\versions`]: ['2.1.353.exe', 'junk'],
        [`${h}\\.vscode\\extensions`]: [
          'anthropic.claude-code-2.1.352-win32-x64',
          'ms-python.python-1',
        ],
        [`${h}\\.cursor\\extensions`]: [
          'anthropic.claude-code-2.1.300-win32-x64',
        ],
      },
      'win32',
    );
    expect(c).toEqual([
      `${h}\\.local\\bin\\claude.exe`,
      `${h}\\.local\\share\\claude\\versions\\2.1.353.exe`,
      `${h}\\.vscode\\extensions\\anthropic.claude-code-2.1.352-win32-x64\\resources\\native-binary\\claude.exe`,
      `${h}\\.cursor\\extensions\\anthropic.claude-code-2.1.300-win32-x64\\resources\\native-binary\\claude.exe`,
    ]);
    expect(cliListingDirs(h, 'win32')).toContain(
      `${h}\\.local\\share\\claude\\versions`,
    );
    expect(cliListingDirs(h, 'win32')).toContain(`${h}\\.vscode\\extensions`);
    expect(c.some((p) => p.includes('/'))).toBe(false);
    // Node cannot spawn a .cmd without a shell, so the npm shim is no candidate.
    expect(c.some((p) => p.endsWith('.cmd'))).toBe(false);
  });
  it('linux candidates include Linuxbrew', () => {
    const c = cliCandidates('/home/a', {}, 'linux');
    expect(c).toContain('/home/linuxbrew/.linuxbrew/bin/claude');
    expect(c).toContain('/home/a/.local/bin/claude');
    expect(c).toContain('/usr/local/bin/claude');
  });
  it('versionFromPath reads Windows paths', () => {
    expect(
      versionFromPath('C:\\Users\\a\\.local\\share\\claude\\versions\\2.1.353'),
    ).toBe('2.1.353');
    expect(
      versionFromPath(
        'C:\\Users\\a\\.local\\share\\claude\\versions\\2.1.353.exe',
      ),
    ).toBe('2.1.353');
    expect(
      versionFromPath(
        'C:\\Users\\a\\.vscode\\extensions\\anthropic.claude-code-2.1.352-win32-x64\\resources\\native-binary\\claude.exe',
      ),
    ).toBe('2.1.352');
    expect(versionFromPath('C:\\Users\\a\\.local\\bin\\claude.exe')).toBeNull();
  });
});

const EXT_MAC =
  '/Users/a/.vscode/extensions/anthropic.claude-code-2.1.400-darwin-arm64/resources/native-binary/claude';

describe('isAbsoluteCliPath', () => {
  it('accepts POSIX and Windows full paths, never a bare name or a shim', async () => {
    const { isAbsoluteCliPath } =
      await import('../../../client/studio/agent/claudeCliPick');
    expect(isAbsoluteCliPath('/Users/a/.local/bin/claude')).toBe(true);
    expect(isAbsoluteCliPath('C:\\Users\\a\\.local\\bin\\claude.exe')).toBe(
      true,
    );
    expect(isAbsoluteCliPath('\\\\srv\\share\\claude.exe')).toBe(true);
    for (const bad of [
      'claude',
      'bin/claude',
      './claude',
      'C:claude.exe',
      'C:\\npm\\claude.cmd',
      'C:\\npm\\claude.bat',
      '',
    ])
      expect(isAbsoluteCliPath(bad)).toBe(false);
  });
});
