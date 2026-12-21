// The real codexForker runs inside the harness-index task, which keeps the user's
// session token (UGLY_AUTH_TOKEN) for the computer link. The Codex app-server it
// spawns, and everything Codex runs, must not inherit it.
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('ugly-app/native', () => ({ native: {} }));
vi.mock('../../../client/studio/agent/codexCliDetect', () => ({
  detectCodexCli: async () => '/opt/codex/bin/codex',
}));
const started: { env: NodeJS.ProcessEnv }[] = [];
vi.mock('../../../client/harness/codex/appServer', () => ({
  startAppServer: (o: { env: NodeJS.ProcessEnv }) => {
    started.push(o);
    return {
      initialize: async () => ({}),
      call: async (m: string) => {
        if (m === 'thread/turns/list')
          return {
            data: [{ id: 't1', status: 'completed' }],
            nextCursor: null,
          };
        if (m === 'thread/fork') return { thread: { id: 'forked', turns: [] } };
        return {};
      },
      close: async () => undefined,
    };
  },
}));

import { codexForker } from '../../../client/harness/forks/codexForker';
import { envWithoutSecrets } from '../../../client/harness/proxy/envSecret';

afterEach(() => {
  delete process.env['UGLY_AUTH_TOKEN'];
});

describe('codexForker env', () => {
  it('spawns Codex without the session token the index task keeps', async () => {
    process.env['UGLY_AUTH_TOKEN'] = 'fake-token';
    await codexForker.fork({
      sourceSessionId: 'src',
      sourceCwd: '/repo',
      turn: 1,
      title: 'T',
      newCwd: '/forks/f1',
    });
    expect(started).toHaveLength(1);
    expect(started[0]?.env['UGLY_AUTH_TOKEN']).toBeUndefined();
    expect(started[0]?.env['PATH']).toBe(process.env['PATH']);
    // The task's own copy is untouched.
    expect(process.env['UGLY_AUTH_TOKEN']).toBe('fake-token');
  });

  it('envWithoutSecrets copies, never mutates', () => {
    const env: NodeJS.ProcessEnv = { UGLY_AUTH_TOKEN: 'x', HOME: '/h' };
    expect(envWithoutSecrets(env)).toEqual({ HOME: '/h' });
    expect(env['UGLY_AUTH_TOKEN']).toBe('x');
  });
});
