import { describe, expect, it } from 'vitest';
import {
  aiBody,
  aiCommentLines,
  codeBeforeOpener,
  editAiComment,
  insertAiComment,
  removeAiComment,
} from '../../../shared/harness/aiCommentEdits';
import {
  findAiComments,
  styleFromOpener,
  type AiOpener,
  type CommentStyle,
} from '../../../shared/harness/aiComments';

const SLASH: CommentStyle = { kind: 'line', open: '//' };
const CSS: CommentStyle = { kind: 'block', open: '/*', close: '*/' };
const JSX: CommentStyle = { kind: 'block', open: '{/*', close: '*/}' };
const HTML: CommentStyle = { kind: 'block', open: '<!--', close: '-->' };

describe('aiCommentLines', () => {
  it('line comment copies indentation (spaces and tabs)', () => {
    expect(aiCommentLines(SLASH, '    ', 'fix it')).toEqual([
      '    // @ai fix it',
    ]);
    expect(aiCommentLines({ kind: 'line', open: '#' }, '\t\t', 'x')).toEqual([
      '\t\t# @ai x',
    ]);
  });
  it('multi-line text becomes continuation lines', () => {
    expect(aiCommentLines(SLASH, '  ', 'one\ntwo\nthree')).toEqual([
      '  // @ai one',
      '  // two',
      '  // three',
    ]);
  });
  it('block text becomes one block', () => {
    expect(aiCommentLines(CSS, '', 'solo')).toEqual(['/* @ai solo */']);
    expect(aiCommentLines(CSS, ' ', 'a\nb')).toEqual([' /* @ai a', '  * b */']);
    expect(aiCommentLines(HTML, '', 'a\nb')).toEqual([
      '<!-- @ai a',
      '   b -->',
    ]);
    expect(aiCommentLines(JSX, '', 'x')).toEqual(['{/* @ai x */}']);
  });
  it('*/ in typed text cannot close a comment', () => {
    const out = aiCommentLines(CSS, '', 'a */ b').join('\n');
    expect(out).toBe('/* @ai a * / b */');
    expect(findAiComments(out)).toHaveLength(1);
  });
  it('--> in typed text cannot close an html comment', () => {
    expect(aiCommentLines(HTML, '', 'a --> b')).toEqual([
      '<!-- @ai a - -> b -->',
    ]);
  });
});

describe('aiBody', () => {
  it('range adds (next N lines)', () => {
    expect(aiBody({ text: 'tidy', rangeLines: 3 })).toBe('tidy (next 3 lines)');
    expect(aiBody({ text: 'tidy', rangeLines: 1 })).toBe('tidy');
  });
  it('removed quote is cut at 60', () => {
    const q = 'x'.repeat(80);
    expect(aiBody({ text: 'why', removedQuote: q })).toBe(
      `(about removed: "${'x'.repeat(60)}") why`,
    );
  });
});

describe('insertAiComment', () => {
  const file = 'a\n  b\nc\n';
  it('copies the target line indentation and inserts before it', () => {
    const r = insertAiComment(file, 2, '  b', SLASH, 'note');
    expect(r).toEqual({
      ok: true,
      text: 'a\n  // @ai note\n  b\nc\n',
      lines: ['a', '  // @ai note', '  b', 'c'],
    });
  });
  it('expectLine mismatch returns expect', () => {
    expect(insertAiComment(file, 2, 'b', SLASH, 'n')).toEqual({
      ok: false,
      reason: 'expect',
    });
  });
  it('out of range returns range', () => {
    expect(insertAiComment(file, 9, '', SLASH, 'n')).toEqual({
      ok: false,
      reason: 'range',
    });
  });
  it('crlf file keeps crlf', () => {
    const r = insertAiComment('a\r\nb\r\n', 2, 'b', SLASH, 'x\ny');
    expect(r).toMatchObject({
      ok: true,
      text: 'a\r\n// @ai x\r\n// y\r\nb\r\n',
    });
  });
  it('insert at end of file', () => {
    expect(insertAiComment('a\nb\n', 3, '', SLASH, 'end')).toMatchObject({
      ok: true,
      text: 'a\nb\n// @ai end\n',
    });
    expect(insertAiComment('a\nb', 3, '', SLASH, 'end')).toMatchObject({
      ok: true,
      text: 'a\nb\n// @ai end',
    });
    expect(insertAiComment('', 1, '', SLASH, 'end')).toMatchObject({
      ok: true,
      text: '// @ai end\n',
    });
  });
  it.each([
    ['//', SLASH],
    ['#', { kind: 'line', open: '#' } as CommentStyle],
    ['--', { kind: 'line', open: '--' } as CommentStyle],
    [';', { kind: 'line', open: ';' } as CommentStyle],
    ['%', { kind: 'line', open: '%' } as CommentStyle],
    ['/*', CSS],
    ['{/*', JSX],
    ['<!--', HTML],
  ])(
    'round trip: findAiComments sees the inserted comment (%s)',
    (_n, style) => {
      for (const body of ['single note', 'first part\nsecond part']) {
        const r = insertAiComment('\tcode();\n', 1, '\tcode();', style, body);
        if (!r.ok) throw new Error('insert failed');
        const found = findAiComments(r.text);
        expect(found).toHaveLength(1);
        expect(found[0]?.body).toBe(body.replace(/\s+/g, ' '));
        expect(found[0]?.rawLines.every((l) => l.startsWith('\t'))).toBe(true);
      }
    },
  );
});

describe('editAiComment and removeAiComment', () => {
  const file = 'a\n  /* @ai old\n   * more */\nz\n';
  const at = { line: 2, rawLines: ['  /* @ai old', '   * more */'] };
  it('edit replaces the body and keeps the opener', () => {
    const r = editAiComment(file, at, 'new');
    expect(r).toMatchObject({ ok: true, text: 'a\n  /* @ai new */\nz\n' });
    const l = editAiComment(
      'x\n    # @ai old\ny\n',
      {
        line: 2,
        rawLines: ['    # @ai old'],
      },
      'n1\nn2',
    );
    expect(l).toMatchObject({
      ok: true,
      text: 'x\n    # @ai n1\n    # n2\ny\n',
    });
  });
  it('edit and remove refuse a trailing comment (code before the opener)', () => {
    const at1 = { line: 1, rawLines: ['f(); // @ai old'] };
    expect(editAiComment('f(); // @ai old\n', at1, 'new')).toEqual({
      ok: false,
      reason: 'trailing',
    });
    expect(removeAiComment('f(); // @ai old\n', at1)).toEqual({
      ok: false,
      reason: 'trailing',
    });
    expect(codeBeforeOpener('f(); // @ai old')).toBe(true);
    expect(codeBeforeOpener('  // @ai old')).toBe(false);
    expect(codeBeforeOpener('  {/* @ai old */}')).toBe(false);
  });
  it('a match inside a string is never cut out of the line', () => {
    // Reproduced: Remove left `expect(findAiComments('x();` behind.
    const file =
      "it('trailing', () => {\n  expect(findAiComments('x(); // @ai why')).toHaveLength(1);\n});\n";
    const m = findAiComments(file)[0];
    const at = { line: m.line, rawLines: m.rawLines };
    expect(removeAiComment(file, at)).toEqual({
      ok: false,
      reason: 'trailing',
    });
    expect(editAiComment(file, at, 'changed')).toEqual({
      ok: false,
      reason: 'trailing',
    });
    const j = '{\n  "scripts": { "x": "echo hi # @ai later" }\n}\n';
    const mj = findAiComments(j)[0];
    expect(
      removeAiComment(j, { line: mj.line, rawLines: mj.rawLines }),
    ).toEqual({ ok: false, reason: 'trailing' });
  });
  it('edit and remove refuse when the comment lines changed', () => {
    const bad = { line: 2, rawLines: ['  /* @ai old', '   * other */'] };
    expect(editAiComment(file, bad, 'x')).toEqual({
      ok: false,
      reason: 'changed',
    });
    expect(removeAiComment(file, bad)).toEqual({
      ok: false,
      reason: 'changed',
    });
    expect(removeAiComment(file, { line: 9, rawLines: ['q'] })).toEqual({
      ok: false,
      reason: 'changed',
    });
  });
  it('remove deletes exactly the comment lines', () => {
    expect(removeAiComment(file, at)).toMatchObject({
      ok: true,
      text: 'a\nz\n',
      lines: ['a', 'z'],
    });
  });
  it('crlf is kept on edit and remove', () => {
    const f = 'a\r\n// @ai x\r\nb\r\n';
    const a = { line: 2, rawLines: ['// @ai x'] };
    expect(editAiComment(f, a, 'p\nq')).toMatchObject({
      text: 'a\r\n// @ai p\r\n// q\r\nb\r\n',
    });
    expect(removeAiComment(f, a)).toMatchObject({ text: 'a\r\nb\r\n' });
  });
  it('edit style comes from the opener', () => {
    const o: AiOpener = '<!--';
    const r = editAiComment(
      '<!-- @ai a -->\n',
      { line: 1, rawLines: ['<!-- @ai a -->'] },
      'b',
    );
    expect(r).toMatchObject({ text: '<!-- @ai b -->\n' });
    expect(styleFromOpener(o).kind).toBe('block');
  });

  it('keeps code after the closer of a multi-line block', () => {
    const f = '/* @ai a\n * b */ g();\nz\n';
    const at = { line: 1, rawLines: ['/* @ai a', ' * b */ g();'] };
    expect(removeAiComment(f, at)).toMatchObject({
      ok: true,
      text: 'g();\nz\n',
    });
    expect(editAiComment(f, at, 'n')).toMatchObject({
      ok: true,
      text: '/* @ai n */ g();\nz\n',
    });
    const t = 'foo(); /* @ai a\n * b */ g();\nz\n';
    const tat = { line: 1, rawLines: ['foo(); /* @ai a', ' * b */ g();'] };
    expect(removeAiComment(t, tat)).toEqual({ ok: false, reason: 'trailing' });
  });
  it('<!-- bodies never contain --', () => {
    expect(aiCommentLines(HTML, '', 'run it with --force')).toEqual([
      '<!-- @ai run it with - -force -->',
    ]);
    expect(aiCommentLines(HTML, '', 'a---b')).toEqual(['<!-- @ai a- - -b -->']);
    expect(aiCommentLines(CSS, '', 'run --force')).toEqual([
      '/* @ai run --force */',
    ]);
  });
  it('refuses a block whose closer is past the 20 line cap', () => {
    const rows = [
      '/* @ai x',
      ...Array.from({ length: 24 }, (_, i) => ` * r${i}`),
      ' */',
    ];
    const f = rows.join('\n') + '\n';
    const at = { line: 1, rawLines: rows.slice(0, 20) };
    expect(removeAiComment(f, at)).toEqual({ ok: false, reason: 'changed' });
    expect(editAiComment(f, at, 'n')).toEqual({ ok: false, reason: 'changed' });
  });
});

describe('line terminators in a body', () => {
  it('lone CR, NEL, LS and PS split into comment lines, never code', () => {
    const lines = aiCommentLines(SLASH, '', 'a\rb\u0085c\u2028d\u2029e');
    expect(lines).toEqual(['// @ai a', '// b', '// c', '// d', '// e']);
    const r = insertAiComment(
      'x();\ny();\n',
      2,
      'y();',
      SLASH,
      'why\rglobalThis.P=1',
    );
    expect(r.ok && r.text).toBe('x();\n// @ai why\n// globalThis.P=1\ny();\n');
  });
});
