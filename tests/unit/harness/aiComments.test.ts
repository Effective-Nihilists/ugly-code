import { describe, expect, it } from 'vitest';
import {
  AI_OPENERS,
  commentStyleFor,
  findAiComments,
  styleFromOpener,
} from '../../../shared/harness/aiComments';

describe('findAiComments', () => {
  it('matches each opener', () => {
    const cases: [string, string, string][] = [
      ['// @ai x', '//', 'x'],
      ['# @ai: x', '#', 'x'],
      ['-- @ai x', '--', 'x'],
      ['; @ai x', ';', 'x'],
      ['% @ai x', '%', 'x'],
      ['/* @ai x */', '/*', 'x'],
      ['{/* @ai x */}', '{/*', 'x'],
      ['<!-- @ai x -->', '<!--', 'x'],
      ['// @ai', '//', ''],
    ];
    for (const [text, opener, body] of cases) {
      const m = findAiComments(text);
      expect(m, text).toHaveLength(1);
      expect(m[0]).toMatchObject({
        line: 1,
        endLine: 1,
        opener,
        body,
        rawLines: [text],
      });
    }
    expect(AI_OPENERS).toHaveLength(8);
  });

  it('does not match @ai-sdk, emails, urls or a quoted string', () => {
    const text = [
      "import { x } from '@ai-sdk/openai';",
      'const mail = foo@ai.dev;',
      'const u = "https://x.dev/@ai/y";',
      'const a = "@ai";',
      'const s = "// @ai x";',
      '// @ai-sdk is great',
    ].join('\n');
    expect(findAiComments(text)).toEqual([]);
  });

  it('ignores quoted examples while keeping actual comments in tests', () => {
    const example = "expect('  // @ai example');";
    expect(findAiComments(example, 'sample.test.ts')).toEqual([]);
    expect(
      findAiComments(example + ' // @ai real', 'sample.test.ts').map(
        (m) => m.body,
      ),
    ).toEqual(['real']);
    expect(findAiComments('Example: `x(); // @ai sample`', 'guide.md')).toEqual(
      [],
    );
  });

  it('trailing comment after code matches', () => {
    const m = findAiComments('run(); // @ai why is this here');
    expect(m).toHaveLength(1);
    expect(m[0]?.body).toBe('why is this here');
    expect(m[0]?.opener).toBe('//');
  });

  it('continuation lines join with spaces and stop at code or a new @ai', () => {
    const text = [
      'a();',
      '// @ai first part',
      '// second part',
      '  // third part',
      '// @ai another one',
      'code();',
      '// not continued',
    ].join('\n');
    const m = findAiComments(text);
    expect(m).toHaveLength(2);
    expect(m[0]).toMatchObject({
      line: 2,
      endLine: 4,
      body: 'first part second part third part',
      rawLines: ['// @ai first part', '// second part', '  // third part'],
    });
    expect(m[1]).toMatchObject({ line: 5, endLine: 5, body: 'another one' });
  });

  it('block comment runs to its close', () => {
    const text = ['/* @ai explain', ' * this', ' */', 'x();'].join('\n');
    const m = findAiComments(text);
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({
      line: 1,
      endLine: 3,
      opener: '/*',
      body: 'explain this',
    });
    const h = findAiComments(['<!-- @ai a', 'b -->', '<p/>'].join('\n'));
    expect(h[0]).toMatchObject({ endLine: 2, body: 'a b' });
    const j = findAiComments(['{/* @ai a', 'b */}'].join('\n'));
    expect(j[0]).toMatchObject({ endLine: 2, body: 'a b', opener: '{/*' });
  });

  it('continuation is capped at 20 lines', () => {
    const lines = ['// @ai start'];
    for (let i = 0; i < 40; i++) lines.push(`// more ${i}`);
    const m = findAiComments(lines.join('\n'));
    expect(m[0]?.endLine).toBe(20);
    expect(m[0]?.rawLines).toHaveLength(20);
    const block = ['/* @ai start'];
    for (let i = 0; i < 40; i++) block.push(`more ${i}`);
    block.push('*/');
    const b = findAiComments(block.join('\n'));
    expect(b[0]?.endLine).toBe(20);
  });

  it('crlf text gives the same matches', () => {
    const lf = ['a', '// @ai one', '// two', '/* @ai x', 'y */'].join('\n');
    const crlf = lf.replace(/\n/g, '\r\n');
    expect(findAiComments(crlf)).toEqual(findAiComments(lf));
    expect(findAiComments(crlf)[0]?.rawLines).toEqual(['// @ai one', '// two']);
  });
});

describe('commentStyleFor', () => {
  it('tsx markup gets the brace form', () => {
    const lines = ['<div>', '  <p />', '</div>'];
    expect(commentStyleFor('a.tsx', lines, 2)).toEqual({
      kind: 'block',
      open: '{/*',
      close: '*/}',
    });
    expect(commentStyleFor('a.tsx', lines, 3)).toMatchObject({ open: '{/*' });
  });

  it('return paren gets a line comment', () => {
    expect(
      commentStyleFor('a.tsx', ['return (', '  <div>', '  </div>', ');'], 2),
    ).toEqual({
      kind: 'line',
      open: '//',
    });
  });

  it('arrow line is not jsx', () => {
    expect(commentStyleFor('a.tsx', ['const f = () =>', '  x;'], 2)).toEqual({
      kind: 'line',
      open: '//',
    });
    expect(
      commentStyleFor('a.jsx', ['const f = () =>', '', '  x;'], 3),
    ).toEqual({
      kind: 'line',
      open: '//',
    });
  });

  it('vue script and style sections', () => {
    const lines = [
      '<template>',
      '  <div />',
      '</template>',
      '<script setup>',
      'const a = 1;',
      '</script>',
      '<style>',
      '.a {}',
      '</style>',
    ];
    expect(commentStyleFor('A.vue', lines, 2)).toEqual({
      kind: 'block',
      open: '<!--',
      close: '-->',
    });
    expect(commentStyleFor('A.vue', lines, 5)).toEqual({
      kind: 'line',
      open: '//',
    });
    expect(commentStyleFor('A.svelte', lines, 6)).toEqual({
      kind: 'line',
      open: '//',
    });
    expect(commentStyleFor('A.vue', lines, 7)).toEqual({
      kind: 'block',
      open: '<!--',
      close: '-->',
    });
    expect(commentStyleFor('A.vue', lines, 8)).toEqual({
      kind: 'block',
      open: '/*',
      close: '*/',
    });
    expect(commentStyleFor('A.vue', lines, 10)).toEqual({
      kind: 'block',
      open: '<!--',
      close: '-->',
    });
  });

  it('tsconfig.app.json is jsonc', () => {
    expect(commentStyleFor('x/tsconfig.app.json', [], 1)).toEqual({
      kind: 'line',
      open: '//',
    });
    expect(commentStyleFor('.vscode/settings.json', [], 1)).toEqual({
      kind: 'line',
      open: '//',
    });
    expect(commentStyleFor('a/b.jsonc', [], 1)).toEqual({
      kind: 'line',
      open: '//',
    });
  });

  it('package.json is none', () => {
    expect(commentStyleFor('package.json', [], 1)).toBe('none');
    expect(commentStyleFor('data.csv', [], 1)).toBe('none');
    expect(commentStyleFor('logo.PNG', [], 1)).toBe('none');
  });

  it('pnpm-lock.yaml is none', () => {
    expect(commentStyleFor('pnpm-lock.yaml', [], 1)).toBe('none');
    expect(commentStyleFor('a/Cargo.lock', [], 1)).toBe('none');
  });

  it('clock.ts is not a lockfile', () => {
    expect(commentStyleFor('clock.ts', [], 1)).toEqual({
      kind: 'line',
      open: '//',
    });
  });

  it('Dockerfile and Makefile by name', () => {
    expect(commentStyleFor('a/Dockerfile', [], 1)).toEqual({
      kind: 'line',
      open: '#',
    });
    expect(commentStyleFor('Makefile', [], 1)).toEqual({
      kind: 'line',
      open: '#',
    });
    expect(commentStyleFor('.gitignore', [], 1)).toEqual({
      kind: 'line',
      open: '#',
    });
  });

  it('other families', () => {
    expect(commentStyleFor('a.css', [], 1)).toEqual({
      kind: 'block',
      open: '/*',
      close: '*/',
    });
    expect(commentStyleFor('a.md', [], 1)).toEqual({
      kind: 'block',
      open: '<!--',
      close: '-->',
    });
    expect(commentStyleFor('a.sql', [], 1)).toEqual({
      kind: 'line',
      open: '--',
    });
    expect(commentStyleFor('a.el', [], 1)).toEqual({ kind: 'line', open: ';' });
    expect(commentStyleFor('a.tex', [], 1)).toEqual({
      kind: 'line',
      open: '%',
    });
  });

  const SL = { kind: 'line', open: '//' };
  const BR = { kind: 'block', open: '{/*', close: '*/}' };
  it.each([
    [
      'markup after )}',
      [
        '    <div>',
        '      {open && (',
        '        <Panel />',
        '      )}',
        '      <Footer />',
        '    </div>',
      ],
      5,
      BR,
    ],
    [
      'markup after {expr}',
      ['    <div>', '      {children}', '      <Footer />', '    </div>'],
      3,
      BR,
    ],
    [
      'markup after a line of text',
      ['    <p>', '      Hello there', '      <b>x</b>', '    </p>'],
      3,
      BR,
    ],
    [
      'text after an open tag',
      ['  return (', '    <div>', '      text', '    </div>', '  );'],
      3,
      BR,
    ],
    [
      'an expression child after an open tag',
      [
        '    <ul>',
        '      {items.map((i) => (',
        '        <li/>',
        '      ))}',
        '    </ul>',
      ],
      2,
      BR,
    ],
    [
      'markup right after a map arrow paren',
      [
        '    <ul>',
        '      {items.map((i) => (',
        '        <li/>',
        '      ))}',
        '    </ul>',
      ],
      3,
      SL,
    ],
    ['markup after &&', ['      {open &&', '        <Panel />}'], 2, SL],
    ['markup after ?', ['  const x = ok ?', '    <A /> : null;'], 2, SL],
    ['markup after =', ['  const el =', '    <A />;'], 2, SL],
    ['markup after return', ['  return', '    <A />;'], 2, SL],
    [
      'a type member after a generic',
      ['interface A {', '  m: Map<string, number>', '  b: string', '}'],
      3,
      SL,
    ],
    ['a generic call', ['const x = useState<number>', '  (0)'], 2, SL],
    [
      'class member after a generic',
      ['class A extends React.Component<Props> {', '  render() {}', '}'],
      2,
      SL,
    ],
    [
      'an attribute inside an open tag',
      ['<Button', '  onClick={x}', '>'],
      2,
      SL,
    ],
    [
      'code after a closed tag line',
      ['  const a = <b>x</b>', '  const c = 1;'],
      2,
      SL,
    ],
  ] as const)('jsx: %s', (_n, lines, at, want) => {
    expect(commentStyleFor('a.tsx', [...lines], at)).toEqual(want);
  });

  it('a line inside a multi-line template literal cannot take a comment', () => {
    const tpl = ['const q = `', '  SELECT *', '  FROM t', '`;', 'run(q);'];
    expect(commentStyleFor('a.ts', tpl, 3)).toBe('none');
    expect(commentStyleFor('a.ts', tpl, 4)).toBe('none');
    expect(commentStyleFor('a.ts', tpl, 5)).toEqual(SL);
    expect(commentStyleFor('a.tsx', tpl, 2)).toBe('none');
    // An escaped backtick does not open a string; two on one line close it.
    expect(commentStyleFor('a.js', ['const a = `x`;', 'f();'], 2)).toEqual(SL);
    expect(commentStyleFor('a.ts', ['const a = "\\`";', 'f();'], 2)).toEqual(
      SL,
    );
    // Other languages are not checked.
    expect(commentStyleFor('a.py', ['x = `', 'y'], 2)).toEqual({
      kind: 'line',
      open: '#',
    });
  });

  it('.m is unknown (Objective-C or MATLAB)', () => {
    expect(commentStyleFor('Foo.m', ['@implementation Foo'], 1)).toBe(
      'unknown',
    );
  });

  it('.foo is unknown', () => {
    expect(commentStyleFor('a.foo', [], 1)).toBe('unknown');
    expect(commentStyleFor('README', [], 1)).toBe('unknown');
  });
});

describe('styleFromOpener', () => {
  it('maps every opener', () => {
    expect(styleFromOpener('#')).toEqual({ kind: 'line', open: '#' });
    expect(styleFromOpener('/*')).toEqual({
      kind: 'block',
      open: '/*',
      close: '*/',
    });
    expect(styleFromOpener('{/*')).toEqual({
      kind: 'block',
      open: '{/*',
      close: '*/}',
    });
    expect(styleFromOpener('<!--')).toEqual({
      kind: 'block',
      open: '<!--',
      close: '-->',
    });
  });
});
