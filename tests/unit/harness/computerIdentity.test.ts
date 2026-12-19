import { describe, expect, it, vi } from 'vitest';
import {
  loadOrCreateComputer,
  renameComputer,
  renewComputerId,
  type ComputerFs,
} from '../../../client/harness/remote/computerIdentity';

vi.mock('ugly-app/native', () => ({ native: {} }));

function memFs(
  initial: Record<string, string> = {},
): ComputerFs & { files: Record<string, string> } {
  const files = { ...initial };
  return {
    files,
    readFile: (p) =>
      p in files
        ? Promise.resolve(files[p])
        : Promise.reject(new Error('ENOENT')),
    writeFile: (p, d) => {
      files[p] = d;
      return Promise.resolve();
    },
    rename: (a, b) => {
      files[b] = files[a];
      delete files[a];
      return Promise.resolve();
    },
    mkdir: () => Promise.resolve(),
  };
}

const FILE = '/home/u/.ugly-code/computer.json';

describe('computer identity', () => {
  it('is made once from the hostname and then stays the same', async () => {
    const fs = memFs();
    const a = await loadOrCreateComputer(
      fs,
      '/home/u',
      'Studio-Mac.local',
      () => 'abcdefgh',
    );
    expect(a).toEqual({ id: 'studio-mac-abcdefgh', name: 'Studio Mac' });
    const b = await loadOrCreateComputer(
      fs,
      '/home/u',
      'renamed-host',
      () => 'zzzzzzzz',
    );
    expect(b).toEqual(a);
    expect(Object.keys(fs.files)).toEqual([FILE]);
  });

  it('a rename keeps the id', async () => {
    const fs = memFs();
    const a = await loadOrCreateComputer(
      fs,
      '/home/u',
      'box',
      () => 'abcdefgh',
    );
    const b = await renameComputer(
      fs,
      '/home/u',
      'box',
      () => 'qqqqqqqq',
      '  Desk  ',
    );
    expect(b).toEqual({ id: a.id, name: 'Desk' });
    expect(await loadOrCreateComputer(fs, '/home/u', 'box', () => 'x')).toEqual(
      b,
    );
  });

  it('a corrupt file is replaced by a fresh identity', async () => {
    const fs = memFs({ [FILE]: '{"v":1,"id":"../etc","name":""}' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const c = await loadOrCreateComputer(
      fs,
      '/home/u',
      'box',
      () => 'abcdefgh',
    );
    expect(c.id).toBe('box-abcdefgh');
  });

  it('renewing keeps the name and makes a new id', async () => {
    const fs = memFs();
    let n = 0;
    const random = () =>
      ['aaaaaaaa', 'bbbbbbbb'][Math.min(n++, 1)] ?? 'cccccccc';
    const a = await loadOrCreateComputer(
      fs,
      '/home/u',
      'Studio-Mac.local',
      random,
    );
    const b = await renewComputerId(fs, '/home/u', 'Studio-Mac.local', random);
    expect(b).toEqual({ id: 'studio-mac-bbbbbbbb', name: a.name });
    expect(
      await loadOrCreateComputer(fs, '/home/u', 'Studio-Mac.local', random),
    ).toEqual(b);
  });
});
