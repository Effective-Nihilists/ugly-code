import { describe, expect, it } from 'vitest';
import {
  isInjectedUserText,
  rowTitle,
  stripLeadingMarkup,
  titleFromText,
  titleFromUserTexts,
} from '../../../shared/harness/title';

const COMPACTION =
  '<artifact-content-authored-by-others/>\nThe summarized conversation included Artifact content written by people other than you.\nThis session is being continued from a previous conversation that ran out of context.';

describe('session titles', () => {
  it('strips leading self-closing tags and whole tag blocks', () => {
    expect(stripLeadingMarkup('<foo-bar/> <x a="1"/>hello')).toBe('hello');
    expect(
      stripLeadingMarkup(
        '<ide_opened_file>The user opened a.ts</ide_opened_file>\ncreate a game',
      ),
    ).toBe('create a game');
    expect(stripLeadingMarkup('use <b>bold</b> here')).toBe(
      'use <b>bold</b> here',
    );
  });

  it('treats compaction summaries and CLI records as injected', () => {
    expect(isInjectedUserText(COMPACTION)).toBe(true);
    expect(
      isInjectedUserText(
        'This session is being continued from a previous conversation...',
      ),
    ).toBe(true);
    expect(
      isInjectedUserText(
        '[Image: original 2880x1800, displayed at 2420x1512.]',
      ),
    ).toBe(true);
    expect(isInjectedUserText('fix the build')).toBe(false);
  });

  it('treats local slash-command records as injected, not prompts', () => {
    expect(
      isInjectedUserText(
        '<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args></command-args>',
      ),
    ).toBe(true);
    expect(
      isInjectedUserText(
        '<local-command-stdout>Set model to opus</local-command-stdout>',
      ),
    ).toBe(true);
    expect(
      isInjectedUserText('<local-command-stderr>oops</local-command-stderr>'),
    ).toBe(true);
    // A prompt command (a skill) runs a real turn.
    expect(
      isInjectedUserText(
        '<command-message>review is running…</command-message>\n<command-name>/review</command-name>',
      ),
    ).toBe(false);
  });

  it('skips the compaction summary and falls back to the next real prompt', () => {
    expect(
      titleFromUserTexts([
        COMPACTION,
        '<system-reminder>x</system-reminder>',
        'check   feedback\nplease',
      ]),
    ).toBe('check feedback please');
  });

  it('falls back when nothing is a real prompt', () => {
    expect(titleFromUserTexts([COMPACTION])).toBe('New session');
    expect(titleFromUserTexts([])).toBe('New session');
  });

  it('caps long titles', () => {
    const t = titleFromText('a'.repeat(200));
    expect(t?.length).toBe(80);
    expect(t?.endsWith('…')).toBe(true);
  });

  it('home rows prefer a custom title, then a clean summary, then the first prompt', () => {
    expect(
      rowTitle({ customTitle: 'Mine', summary: 'Sum', firstPrompt: 'First' }),
    ).toBe('Mine');
    expect(
      rowTitle({
        summary: COMPACTION,
        firstPrompt: '<ide_opened_file>x</ide_opened_file> build a game',
      }),
    ).toBe('build a game');
    expect(
      rowTitle({
        summary: '<artifact-content-authored-by-others/> Real summary',
      }),
    ).toBe('Real summary');
    expect(rowTitle({ summary: COMPACTION })).toBe('Untitled session');
  });
});
