import { describe, expect, it } from 'vitest';
import {
  crumbs,
  expandTyped,
  filterRepos,
  harnessPickCopy,
  parentPath,
  tildify,
} from '../../../client/harness/ui/folderPickerModel';

const HOME = '/Users/a';

describe('folder picker model', () => {
  it('builds breadcrumbs from home or from the root', () => {
    expect(crumbs('/Users/a/Documents/GitHub', HOME)).toEqual([
      { label: '~', path: '/Users/a' },
      { label: 'Documents', path: '/Users/a/Documents' },
      { label: 'GitHub', path: '/Users/a/Documents/GitHub' },
    ]);
    expect(crumbs(HOME, HOME)).toEqual([{ label: '~', path: HOME }]);
    expect(crumbs('/opt/x', HOME)).toEqual([
      { label: '/', path: '/' },
      { label: 'opt', path: '/opt' },
      { label: 'x', path: '/opt/x' },
    ]);
    expect(crumbs('/Users/ab', HOME)[0]).toEqual({ label: '/', path: '/' });
  });

  it('finds the parent folder', () => {
    expect(parentPath('/Users/a/x')).toBe('/Users/a');
    expect(parentPath('/x')).toBe('/');
  });

  it('shortens home to ~', () => {
    expect(tildify('/Users/a/x', HOME)).toBe('~/x');
    expect(tildify('/Users/a', HOME)).toBe('~');
    expect(tildify('/Users/ab', HOME)).toBe('/Users/ab');
  });

  it('expands typed paths', () => {
    expect(expandTyped('  ', HOME, '/x')).toBeNull();
    expect(expandTyped('~', HOME, '/x')).toBe(HOME);
    expect(expandTyped('~/code/', HOME, '/x')).toBe('/Users/a/code');
    expect(expandTyped('/opt//y/../z', HOME, '/x')).toBe('/opt/z');
    expect(expandTyped('sub', HOME, '/x')).toBe('/x/sub');
    expect(expandTyped('..', HOME, '/x/y')).toBe('/x');
  });

  it('filters repos by every word, on name and path', () => {
    const repos = [
      { path: '/Users/a/GitHub/ugly-code', name: 'ugly-code' },
      { path: '/Users/a/GitHub/ugly-app', name: 'ugly-app', branch: 'main' },
      { path: '/Users/a/work/billing', name: 'billing' },
    ];
    expect(filterRepos(repos, '', HOME)).toHaveLength(3);
    expect(filterRepos(repos, 'UGLY', HOME).map((r) => r.name)).toEqual([
      'ugly-code',
      'ugly-app',
    ]);
    expect(filterRepos(repos, 'github app', HOME).map((r) => r.name)).toEqual([
      'ugly-app',
    ]);
    expect(filterRepos(repos, '~/work', HOME).map((r) => r.name)).toEqual([
      'billing',
    ]);
  });

  it('names the picked agent in its detection copy', () => {
    expect(harnessPickCopy('claude')).toEqual({
      looking: 'Looking for Claude Code...',
      missing:
        'Claude Code is not installed yet. Starting the session installs it through Ugly Studio.',
      notRepo:
        "Not a git repo. Claude can still work here, but changes won't be tracked.",
    });
    const codex = harnessPickCopy('codex');
    expect(codex.looking).toBe('Looking for Codex...');
    expect(codex.missing).toMatch(/^Codex is not installed yet\./);
    expect(codex.notRepo).toMatch(/Codex can still work here/);
    expect(JSON.stringify(codex)).not.toMatch(/Claude|\u2014/);
  });
});
