import { describe, expect, it } from 'vitest';
import { CLAUDE_LOOKUP, claudeBinPath } from '../../../client/cli/claudeBin';

describe('claudeBinPath', () => {
  it('returns the login shell answer when it is a full path', async () => {
    const calls: string[][] = [];
    const p = await claudeBinPath({}, async (cmd, args) => {
      calls.push([cmd, ...args]);
      return '/Users/a/.local/bin/claude\n';
    });
    expect(p).toBe('/Users/a/.local/bin/claude');
    expect(calls).toEqual([['/bin/bash', '-lc', CLAUDE_LOOKUP]]);
  });

  it('never returns a bare name (an alias, a function, nothing)', async () => {
    for (const out of ['claude\n', 'alias claude=foo\n', '']) {
      await expect(claudeBinPath({}, async () => out)).rejects.toThrow(
        /full path/,
      );
    }
    await expect(
      claudeBinPath({}, async () => {
        throw new Error('exit 1');
      }),
    ).rejects.toThrow(/full path/);
  });

  it('takes UGLY_CLAUDE_BIN only as a full path', async () => {
    const never = async (): Promise<string> => {
      throw new Error('should not look up');
    };
    expect(await claudeBinPath({ UGLY_CLAUDE_BIN: '/opt/claude' }, never)).toBe(
      '/opt/claude',
    );
    await expect(
      claudeBinPath({ UGLY_CLAUDE_BIN: 'claude' }, never),
    ).rejects.toThrow(/full path/);
  });
});
