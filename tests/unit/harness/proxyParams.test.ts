import { describe, expect, it } from 'vitest';
import {
  paramsCliPath,
  ProxyParamsSchema,
} from '../../../shared/harness/schemas';

const base = { sessionId: 's1', cwd: '/w', resume: false };

describe('proxy task params', () => {
  it('accepts an older page: no harness, claudePath', () => {
    const p = ProxyParamsSchema.parse({ ...base, claudePath: '/bin/claude' });
    expect(p.harness).toBe('claude');
    expect(paramsCliPath(p)).toBe('/bin/claude');
  });
  it('accepts a Codex session by cliPath', () => {
    const p = ProxyParamsSchema.parse({
      ...base,
      harness: 'codex',
      cliPath: '/Users/a/.local/bin/codex',
    });
    expect(p.harness).toBe('codex');
    expect(paramsCliPath(p)).toBe('/Users/a/.local/bin/codex');
  });
  it('prefers cliPath over claudePath', () => {
    const p = ProxyParamsSchema.parse({
      ...base,
      cliPath: '/new/claude',
      claudePath: '/old/claude',
    });
    expect(paramsCliPath(p)).toBe('/new/claude');
  });
  it('refuses relative or bare paths, and no path at all', () => {
    for (const bad of ['codex', './codex', 'bin/codex']) {
      expect(
        ProxyParamsSchema.safeParse({ ...base, harness: 'codex', cliPath: bad })
          .success,
      ).toBe(false);
      expect(
        ProxyParamsSchema.safeParse({ ...base, claudePath: bad }).success,
      ).toBe(false);
    }
    expect(ProxyParamsSchema.safeParse(base).success).toBe(false);
    expect(
      ProxyParamsSchema.safeParse({ ...base, harness: 'gemini', cliPath: '/x' })
        .success,
    ).toBe(false);
  });
});
