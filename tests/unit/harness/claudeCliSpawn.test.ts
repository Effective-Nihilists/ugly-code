// The Claude CLI chat runner never spawns the binary by path (Studio's gate
// refuses that); it hands bash the path and arguments, never a command line.
import { describe, expect, it } from 'vitest';
import {
  isWindowsPath,
  viaBash,
} from '../../../client/studio/agent/claudeCliSpawn';

describe('viaBash', () => {
  it('passes the path and every argument through verbatim', () => {
    const args = ['--print', '$(rm -rf ~)', 'a; echo hi', '--model', 'opus'];
    expect(viaBash('/h/.local/bin/claude', args)).toEqual([
      '-c',
      '"$0" "$@"',
      '/h/.local/bin/claude',
      '--print',
      '$(rm -rf ~)',
      'a; echo hi',
      '--model',
      'opus',
    ]);
  });
});

describe('viaBash full paths', () => {
  it('refuses a bare or relative name ("$0" would be looked up on PATH)', () => {
    for (const bad of ['claude', './claude', 'bin/claude'])
      expect(() => viaBash(bad, ['--print'])).toThrow(/full path/);
  });
});

describe('isWindowsPath', () => {
  it('refuses a Windows launcher and accepts a POSIX one', () => {
    expect(isWindowsPath('C:\\Users\\a\\.local\\bin\\claude.exe')).toBe(true);
    expect(isWindowsPath('C:/Users/a/.local/bin/claude.exe')).toBe(true);
    expect(isWindowsPath('/Users/a/.local/bin/claude')).toBe(false);
  });
});
