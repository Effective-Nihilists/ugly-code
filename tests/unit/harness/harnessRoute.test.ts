import { describe, expect, it } from 'vitest';
import {
  harnessFromQuery,
  harnessLabel,
} from '../../../shared/harness/harnessRoute';

describe('harness route', () => {
  it('names Codex only for exactly "codex"', () => {
    expect(harnessFromQuery('codex')).toBe('codex');
    expect(harnessFromQuery(undefined)).toBe('claude');
    expect(harnessFromQuery('')).toBe('claude');
    expect(harnessFromQuery('Codex')).toBe('claude');
    expect(harnessFromQuery('codex ')).toBe('claude');
    expect(harnessFromQuery('claude')).toBe('claude');
  });
  it('labels each harness', () => {
    expect(harnessLabel('claude')).toBe('Claude');
    expect(harnessLabel('codex')).toBe('Codex');
  });
});
