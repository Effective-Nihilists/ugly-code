import { describe, expect, it } from 'vitest';
import {
  appendQuote,
  KEEP_PLANNING,
  PLAN_DRAFT_KEY,
  planBlocks,
  quoteBlock,
  revisionMessage,
  shouldToggleQuote,
} from '../../../client/harness/ui/planBlocks';

describe('planBlocks', () => {
  it('splits headings, paragraphs and list items', () => {
    const md = [
      '# Title',
      'Intro line one',
      'intro line two',
      '',
      '## Steps',
      '- first',
      '  more of first',
      '- second',
      '1. numbered',
      '',
      'Closing.',
    ].join('\n');
    expect(planBlocks(md)).toEqual([
      '# Title',
      'Intro line one\nintro line two',
      '## Steps',
      '- first\n  more of first',
      '- second',
      '1. numbered',
      'Closing.',
    ]);
  });
  it('fenced code with blank lines stays one block', () => {
    const md = 'Before\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nAfter';
    expect(planBlocks(md)).toEqual([
      'Before',
      '```ts\nconst a = 1;\n\nconst b = 2;\n```',
      'After',
    ]);
  });
  it('a longer fence is closed only by a matching fence', () => {
    const md = '````\n```\ninner\n```\n````\nx';
    expect(planBlocks(md)).toEqual(['````\n```\ninner\n```\n````', 'x']);
  });
  it('keeps a block quote run as one block', () => {
    expect(planBlocks('> a\n> b\n\ntext')).toEqual(['> a\n> b', 'text']);
  });
});

describe('quoteBlock', () => {
  it('prefixes each line and ends with a blank line', () => {
    expect(quoteBlock('a\n\nb')).toBe('> a\n>\n> b\n\n');
  });
});

describe('revisionMessage', () => {
  it('empty means keep planning', () => {
    expect(revisionMessage('  \n ')).toBe(KEEP_PLANNING);
    expect(revisionMessage(' Add tests ')).toBe('Add tests');
  });
  it('keys the draft by tool-use id', () => {
    expect(PLAN_DRAFT_KEY('p1')).toBe('ugly-code:plan-feedback:p1');
  });
});

describe('appendQuote', () => {
  it('adds a blank line first only when needed', () => {
    expect(appendQuote('', 'a')).toBe('> a\n\n');
    expect(appendQuote('note', 'a')).toBe('note\n\n> a\n\n');
    expect(appendQuote('note\n', 'a')).toBe('note\n\n> a\n\n');
    expect(appendQuote('> x\n\n', 'a')).toBe('> x\n\n> a\n\n');
  });
});

describe('shouldToggleQuote', () => {
  const plain = { closest: () => null };
  const link = { closest: () => ({}) };
  it('toggles on a plain tap', () => {
    expect(shouldToggleQuote(plain, '')).toBe(true);
    expect(shouldToggleQuote(null, '')).toBe(true);
  });
  it('does not toggle on a link or with text selected', () => {
    expect(shouldToggleQuote(link, '')).toBe(false);
    expect(shouldToggleQuote(plain, 'some text')).toBe(false);
  });
});
