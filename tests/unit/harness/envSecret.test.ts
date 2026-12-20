import { describe, expect, it } from 'vitest';
import { takeEnvSecret } from '../../../client/harness/proxy/envSecret';

describe('takeEnvSecret', () => {
  it('returns the value once and removes it, so child processes never inherit it', () => {
    const env: NodeJS.ProcessEnv = {
      UGLY_AUTH_TOKEN: 'fake-token',
      PATH: '/bin',
    };
    expect(takeEnvSecret(env, 'UGLY_AUTH_TOKEN')).toBe('fake-token');
    expect('UGLY_AUTH_TOKEN' in env).toBe(false);
    expect(env.PATH).toBe('/bin');
    expect(takeEnvSecret(env, 'UGLY_AUTH_TOKEN')).toBeUndefined();
  });

  it('treats an empty value as none and still removes it', () => {
    const env: NodeJS.ProcessEnv = { UGLY_AUTH_TOKEN: '' };
    expect(takeEnvSecret(env, 'UGLY_AUTH_TOKEN')).toBeUndefined();
    expect('UGLY_AUTH_TOKEN' in env).toBe(false);
  });
});
