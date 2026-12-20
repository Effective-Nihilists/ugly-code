import { describe, expect, it } from 'vitest';
import { codeInsertPlan } from '../../../client/harness/ui/codeInsertPlan';

const TS = [
  'import x from "x";',
  '',
  '  const a = 1;',
  '  const b = 2;',
  '  return a;',
];

describe('codeInsertPlan', () => {
  it('inserts above the first selected line with (next N lines)', () => {
    const plan = codeInsertPlan(
      'src/a.ts',
      TS.join('\n'),
      3,
      5,
      'rename these',
    );
    expect(plan).toEqual({
      kind: 'insert',
      beforeLine: 3,
      lines: ['  // @ai rename these (next 3 lines)'],
      body: 'rename these (next 3 lines)',
    });
  });

  it('single line has no range suffix', () => {
    const plan = codeInsertPlan('src/a.ts', TS.join('\n'), 4, 4, 'why?');
    expect(plan).toMatchObject({ kind: 'insert', beforeLine: 4, body: 'why?' });
  });

  it('json file asks in chat', () => {
    expect(codeInsertPlan('data/a.json', '{\n"a": 1\n}', 2, 2, 'x')).toEqual({
      kind: 'ask',
    });
  });

  it('unknown extension asks for the opener', () => {
    expect(codeInsertPlan('notes/a.zzz', 'one\ntwo', 1, 1, 'x')).toEqual({
      kind: 'pick',
    });
  });

  it('opener given for unknown inserts with it', () => {
    expect(codeInsertPlan('notes/a.zzz', 'one\ntwo', 2, 2, 'x', '#')).toEqual({
      kind: 'insert',
      beforeLine: 2,
      lines: ['# @ai x'],
      body: 'x',
    });
  });

  it('tsx markup line gets the brace form', () => {
    const tsx = ['<div>', '  <span/>', '</div>'].join('\n');
    const plan = codeInsertPlan('src/A.tsx', tsx, 3, 3, 'close');
    expect(plan).toEqual({
      kind: 'insert',
      beforeLine: 3,
      lines: ['{/* @ai close */}'],
      body: 'close',
    });
  });
});
