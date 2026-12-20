import { describe, expect, it } from 'vitest';
import { sessionUrl } from '../../../client/harness/ui/sessionUrl';

describe('sessionUrl', () => {
  it('builds the session page path with the cwd as a query', () => {
    expect(sessionUrl('abc-1', '/Users/me/My Repo')).toBe(
      '/s/abc-1?cwd=%2FUsers%2Fme%2FMy+Repo',
    );
  });
});
