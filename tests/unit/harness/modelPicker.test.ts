import { describe, expect, it } from 'vitest';
import { pickerFrame } from '../../../client/harness/ui/ModelPicker';

describe('model picker frame', () => {
  it('offers ultracode for Claude only and names the harness', () => {
    expect(pickerFrame('claude', '2.1.0')).toEqual({
      title: 'Claude model',
      ultracode: true,
      footer:
        'Kept for this session and used for new Claude sessions. Claude Code 2.1.0.',
    });
    expect(pickerFrame('codex', undefined)).toEqual({
      title: 'Codex model',
      ultracode: false,
      footer: 'Kept for this session and used for new Codex sessions.',
    });
    expect(pickerFrame('codex', '0.179.0').footer).toMatch(
      /Codex 0\.179\.0\.$/,
    );
  });
});
