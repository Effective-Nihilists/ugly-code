import { describe, expect, it } from 'vitest';
import { approvalTitle } from '../../../client/harness/ui/toolText';
import { assetToolName } from '../../../shared/harness/assets';

describe('approvalTitle', () => {
  it('names blender_run in words, not by its wire name', () => {
    expect(approvalTitle(assetToolName('blender_run'))).toBe(
      'Run this Blender script?',
    );
  });

  it('any other asset tool gets its human title', () => {
    expect(approvalTitle(assetToolName('generate_image'))).toBe(
      'Generate image?',
    );
  });

  it('keeps the existing titles', () => {
    expect(approvalTitle('Bash')).toBe('Run this command?');
    expect(approvalTitle('Edit')).toBe('Edit this file?');
    expect(approvalTitle('WebFetch')).toBe('Allow WebFetch?');
  });
});
