// @vitest-environment happy-dom
// The page hook: disabled views make no task calls, files without a server say so, and
// a page without the harness-lsp task fails quietly into a Retry state.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('ugly-app/native', () => ({
  native: {
    task: {
      ensure: vi.fn(),
      enum: vi.fn(),
      call: vi.fn(),
      listen: vi.fn(() => () => undefined),
    },
    fs: { readdir: vi.fn(() => Promise.resolve([])) },
  },
  taskEntryUrl: (name: string, buildId: string) =>
    `https://app/${buildId}/tasks/${name}.js`,
}));
vi.mock('../../../../shared/Build', () => ({ buildId: 'b1' }));

import { native } from 'ugly-app/native';
import {
  useEditorLsp,
  type EditorLsp,
  type UseEditorLspOptions,
} from '../../../../client/harness/lsp/useEditorLsp';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const task = native.task as unknown as Record<
  'ensure' | 'enum' | 'call',
  ReturnType<typeof vi.fn>
>;

let latest: EditorLsp | null = null;
function Probe(p: UseEditorLspOptions): null {
  latest = useEditorLsp(p);
  return null;
}

const base: UseEditorLspOptions = {
  path: '/s/a.ts',
  sessionRoot: '/s',
  enabled: true,
  openPath: () => Promise.resolve(null),
  readFile: () => Promise.resolve(null),
  rename: {
    readFile: () => Promise.resolve(null),
    writeFile: () => Promise.resolve(),
    confirm: () => Promise.resolve(false),
  },
};

async function render(p: Partial<UseEditorLspOptions>): Promise<() => void> {
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => {
    root.render(<Probe {...base} {...p} />);
    await new Promise((r) => setTimeout(r, 30));
  });
  return () => {
    act(() => {
      root.unmount();
    });
  };
}

const errors = vi.spyOn(console, 'error');
const warns = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

beforeEach(() => {
  latest = null;
  errors.mockClear();
  warns.mockClear();
  task.ensure.mockReset();
  task.enum.mockReset();
  task.call.mockReset();
  task.ensure.mockResolvedValue({ handle: {}, reused: true });
  task.enum.mockResolvedValue([{ id: 'harness-lsp', status: 'running' }]);
});
afterEach(() => {
  vi.clearAllTimers();
});

describe('useEditorLsp', () => {
  it('disabled: no task calls and no chip', async () => {
    const done = await render({ enabled: false });
    expect(task.ensure).not.toHaveBeenCalled();
    expect(task.call).not.toHaveBeenCalled();
    expect(latest?.status.state).toBe('none');
    expect(latest?.status.label).toBe('');
    expect(latest?.extensions).toEqual([]);
    done();
  });

  it('a file without a server says so and calls nothing', async () => {
    const done = await render({ path: '/s/model.rb' });
    expect(task.call).not.toHaveBeenCalled();
    expect(latest?.status).toMatchObject({
      state: 'none',
      label: 'No language server for .rb',
    });
    done();
  });

  it('no harness-lsp task: error with Retry, no console error', async () => {
    task.call.mockRejectedValue(new Error('unknown task method: open'));
    const done = await render({ path: '/s/b.ts' });
    for (let i = 0; i < 100 && latest?.status.state === 'starting'; i++)
      await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(latest?.status).toMatchObject({
      state: 'error',
      label: 'TypeScript',
    });
    // Only the typing listener: no LSP plugin on a dead server.
    expect(latest?.extensions).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
    done();
  });
});
