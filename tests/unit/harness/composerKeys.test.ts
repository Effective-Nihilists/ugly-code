import { describe, expect, it } from 'vitest';
import {
  composerPlaceholder,
  isSendKey,
} from '../../../client/harness/ui/Composer';

const k = (key: string, metaKey = false, ctrlKey = false) => ({
  key,
  metaKey,
  ctrlKey,
});

describe('composer keys', () => {
  it('Enter alone is a new line; Cmd or Ctrl+Enter sends', () => {
    expect(isSendKey(k('Enter'))).toBe(false);
    expect(isSendKey(k('Enter', true))).toBe(true);
    expect(isSendKey(k('Enter', false, true))).toBe(true);
    expect(isSendKey(k('a', true))).toBe(false);
  });
  it('the placeholder names the send keys, but not on a touch screen', () => {
    expect(composerPlaceholder({ mac: true, touch: false })).toMatch(
      /⌘Enter to send\.$/,
    );
    expect(composerPlaceholder({ mac: false, touch: false })).toMatch(
      /Ctrl\+Enter to send\.$/,
    );
    expect(composerPlaceholder({ mac: true, touch: true })).not.toMatch(
      /to send/,
    );
    expect(composerPlaceholder({ mac: true, touch: true })).toMatch(
      /^Message Claude\./,
    );
    expect(
      composerPlaceholder({ mac: true, touch: false, harness: 'codex' }),
    ).toBe('Message Codex. Type / for commands. ⌘Enter to send.');
  });
});
