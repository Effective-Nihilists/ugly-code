import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('ugly-app/native', () => ({
  native: {
    task: {
      ensure: vi.fn(),
      enum: vi.fn(),
      call: vi.fn(),
      listen: vi.fn(),
    },
  },
  taskEntryUrl: (name: string, buildId: string) =>
    `https://app/${buildId}/tasks/${name}.js`,
}));
vi.mock('../../../../shared/TaskBuilds.json', () => ({
  default: { 'harness-lsp': { id: 'b123' } },
}));

import { native } from 'ugly-app/native';

const task = native.task as unknown as Record<
  'ensure' | 'enum' | 'call' | 'listen',
  ReturnType<typeof vi.fn>
>;

type Listener = (event: string, data: unknown) => void;
let listeners: Listener[];
const fire = (event: string, data: unknown) => {
  for (const l of [...listeners]) l(event, data);
};

async function load() {
  vi.resetModules();
  return import('../../../../client/harness/lsp/lspTaskClient');
}

beforeEach(() => {
  listeners = [];
  for (const f of Object.values(task)) f.mockReset();
  task.ensure.mockResolvedValue({ handle: {}, reused: true });
  task.enum.mockResolvedValue([{ id: 'harness-lsp', status: 'running' }]);
  task.call.mockResolvedValue({ ok: true });
  task.listen.mockImplementation((_id: string, cb: Listener) => {
    listeners.push(cb);
    return () => {
      listeners = listeners.filter((l) => l !== cb);
    };
  });
});

describe('lspTaskClient', () => {
  it('ensures the task with its bundle and opens a server', async () => {
    const c = await load();
    task.call.mockResolvedValue({ key: 'typescript:/r', state: 'installing' });
    const reply = await c.lspOpen({ serverId: 'typescript', root: '/r' });
    expect(reply).toEqual({ key: 'typescript:/r', state: 'installing' });
    expect(task.ensure).toHaveBeenCalledWith({
      id: 'harness-lsp',
      entry: 'https://app/b123/tasks/harness-lsp.js',
      kind: 'harness-lsp',
    });
    expect(task.call).toHaveBeenCalledWith('harness-lsp', 'open', {
      serverId: 'typescript',
      root: '/r',
    });
  });

  it('rejects a malformed open reply', async () => {
    const c = await load();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    task.call.mockResolvedValue({ state: 'nope' });
    await expect(
      c.lspOpen({ serverId: 'typescript', root: '/r' }),
    ).rejects.toThrow(/malformed/);
  });

  it('transport sends through the task and delivers only its key', async () => {
    const c = await load();
    await c.ensureLspTask();
    const a = c.taskTransport('typescript:/a');
    const b = c.taskTransport('pyright:/b');
    const gotA: string[] = [];
    const gotB: string[] = [];
    const ha = (m: string) => gotA.push(m);
    a.subscribe(ha);
    b.subscribe((m) => gotB.push(m));
    expect(task.listen).toHaveBeenCalledTimes(1);

    a.send('{"id":1}');
    a.send('{"id":2}');
    await vi.waitFor(() => expect(task.call).toHaveBeenCalledTimes(2));
    expect(task.call.mock.calls).toEqual([
      ['harness-lsp', 'send', { key: 'typescript:/a', message: '{"id":1}' }],
      ['harness-lsp', 'send', { key: 'typescript:/a', message: '{"id":2}' }],
    ]);

    fire('lsp', { key: 'typescript:/a', message: 'A1' });
    fire('lsp', { key: 'pyright:/b', message: 'B1' });
    fire('lsp', { key: 'css:/c', message: 'C1' });
    expect(gotA).toEqual(['A1']);
    expect(gotB).toEqual(['B1']);

    a.unsubscribe(ha);
    fire('lsp', { key: 'typescript:/a', message: 'A2' });
    expect(gotA).toEqual(['A1']);
  });

  it('logs and drops a malformed event', async () => {
    const c = await load();
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const got: string[] = [];
    c.taskTransport('k').subscribe((m) => got.push(m));
    fire('lsp', { key: 'k', message: 42 });
    fire('status', { key: 'k', serverId: 'nope', state: 'ready' });
    expect(got).toEqual([]);
    expect(err).toHaveBeenCalledTimes(2);
  });

  it('delivers status events until unsubscribed', async () => {
    const c = await load();
    const seen: unknown[] = [];
    const off = c.onLspStatus((e) => seen.push(e));
    const ev = { key: 'k', serverId: 'typescript', state: 'ready' };
    fire('status', ev);
    off();
    fire('status', ev);
    expect(seen).toEqual([ev]);
  });

  it('a failed send is logged, not thrown', async () => {
    const c = await load();
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    task.call.mockResolvedValueOnce({ ok: false, error: 'Server is stopped.' });
    task.call.mockRejectedValueOnce(new Error('ipc down'));
    c.taskTransport('k').send('1');
    c.taskTransport('k2').send('2');
    await vi.waitFor(() => expect(err).toHaveBeenCalledTimes(2));
  });

  it('re-subscribes when ensure started a new task', async () => {
    const c = await load();
    const got: string[] = [];
    c.taskTransport('k').subscribe((m) => got.push(m));
    expect(listeners).toHaveLength(1);
    task.ensure.mockResolvedValue({ handle: {}, reused: false });
    await c.ensureLspTask();
    expect(task.listen).toHaveBeenCalledTimes(2);
    expect(listeners).toHaveLength(1);
    fire('lsp', { key: 'k', message: 'x' });
    expect(got).toEqual(['x']);
  });

  it('resetLspTask re-ensures the task and renews the subscription', async () => {
    const c = await load();
    const got: string[] = [];
    c.taskTransport('k').subscribe((m) => got.push(m));
    await c.ensureLspTask();
    await c.ensureLspTask();
    expect(task.ensure).toHaveBeenCalledTimes(1);
    expect(task.listen).toHaveBeenCalledTimes(1);
    c.resetLspTask();
    await c.ensureLspTask();
    expect(task.ensure).toHaveBeenCalledTimes(2);
    expect(task.listen).toHaveBeenCalledTimes(2);
    expect(listeners).toHaveLength(1);
    fire('lsp', { key: 'k', message: 'y' });
    expect(got).toEqual(['y']);
    // Renewed once only.
    c.resetLspTask();
    task.ensure.mockRejectedValueOnce(new Error('host down'));
    await expect(c.ensureLspTask()).rejects.toThrow('host down');
    await c.ensureLspTask();
    expect(task.listen).toHaveBeenCalledTimes(3);
  });

  it('the task exiting tells the page and renews the subscription', async () => {
    const c = await load();
    const down = vi.fn();
    c.onLspDown(down);
    await c.ensureLspTask();
    fire('exit', { code: null, signal: null, intentional: true });
    expect(down).toHaveBeenCalledWith({ replacing: false });
    await c.ensureLspTask();
    expect(task.ensure).toHaveBeenCalledTimes(2);
    expect(task.listen).toHaveBeenCalledTimes(2);
  });

  it('the exit of an older task this page is replacing is marked as such', async () => {
    const c = await load();
    const down = vi.fn();
    c.onLspDown(down);
    c.onLspStatus(() => undefined);
    task.ensure.mockImplementation(() => {
      fire('exit', { code: null, signal: null, intentional: true });
      return Promise.resolve({ handle: {}, reused: false });
    });
    await c.ensureLspTask();
    expect(down).toHaveBeenCalledWith({ replacing: true });
    await c.ensureLspTask();
    // The exit did not throw away the task just started.
    expect(task.ensure).toHaveBeenCalledTimes(1);
  });

  it('a send the task never answered tells the page, once per outage', async () => {
    const c = await load();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const down = vi.fn();
    c.onLspDown(down);
    task.call.mockRejectedValue(new Error('unknown task: harness-lsp'));
    const tr = c.taskTransport('k');
    tr.send('1');
    tr.send('2');
    await vi.waitFor(() => expect(down).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 10));
    expect(down).toHaveBeenCalledTimes(1);
    expect(task.call).toHaveBeenCalledTimes(1);
  });

  it('a send the server refused stops only its key', async () => {
    const c = await load();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const down = vi.fn();
    c.onLspDown(down);
    task.call.mockResolvedValue({ ok: false, error: 'Server is stopped.' });
    c.taskTransport('k').send('1');
    await vi.waitFor(() =>
      expect(down).toHaveBeenCalledWith({ replacing: false, key: 'k' }),
    );
  });
});
