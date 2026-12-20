import { describe, expect, it, vi } from 'vitest';

const commitFiles = vi.hoisted(() =>
  vi.fn(() => Promise.resolve({ ok: true, out: 'done' })),
);
vi.mock('../../../client/studio/panels/gitCommit', () => ({ commitFiles }));

import { canEditFile } from '../../../client/harness/ui/CodeView';
import { localChangesSource } from '../../../client/harness/ui/sources';

describe('localChangesSource', () => {
  it('commits exactly the named paths', async () => {
    const r = await localChangesSource('s1').commit(
      '/repo',
      ['a.ts', 'b.ts'],
      'msg',
    );
    expect(commitFiles).toHaveBeenCalledWith('/repo', ['a.ts', 'b.ts'], 'msg', {
      exact: true,
    });
    expect(r).toEqual({ ok: true, out: 'done' });
  });
});

describe('canEditFile', () => {
  const text = { kind: 'text', text: 'x', mtime: 1, editable: true } as const;
  it('offers Edit for an editable text file', () => {
    expect(canEditFile(false, text)).toBe(true);
  });
  it('hides Edit and Save when the view is read-only', () => {
    expect(canEditFile(true, text)).toBe(false);
  });
});
