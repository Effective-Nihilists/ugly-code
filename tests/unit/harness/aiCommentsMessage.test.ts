import { describe, expect, it } from 'vitest';
import type { ChatItem } from '../../../shared/harness/types';
import {
  AI_FIRST_LINE,
  aiCommentsMessage,
  aiRounds,
  checkRef,
  findReplyBlock,
  outcomeFlag,
  outcomeSummary,
  parseSentMessage,
  refAbsPath,
  stripReplyBlock,
} from '../../../shared/harness/aiCommentsMessage';
import * as viaAiComments from '../../../shared/harness/aiComments';

const FENCE = '```';
const EXPECTED = `Please handle these @ai comments. Each one is a request or a question from me,
written as a code comment about the code right below it.

1. server/rooms.ts:44 "Why a Map here and not the DB? Is this safe with two servers?"
2. client/Chat.tsx:12 "make the socket a hook"
3. README.md:5 "add setup steps for Windows"

How to handle them:
- A request: make the change, then delete the comment.
- A question: answer it in your reply, then delete the comment. Change code only if
  the answer shows a bug I would want fixed, and say so.
- If you think it should not be done: leave the comment and the code as they are,
  and say why.
- If you need a decision from me: leave the comment and ask.
- Only touch the @ai comments listed here; leave any others. Do not commit unless a
  comment asks you to.
- End your reply with this block, one entry per number:
${FENCE}ai-comments
[{"n":1,"status":"answered","reply":"..."},{"n":2,"status":"done","reply":"..."}]
${FENCE}
status is one of: done, answered, declined, needs_you. reply is one or two
sentences: what you changed, your answer, why not, or your question.`;

const CWD = '/work/app';
const three = [
  {
    absPath: '/work/app/server/rooms.ts',
    line: 44,
    body: 'Why a Map here and not the DB? Is this safe with two servers?',
  },
  {
    absPath: '/work/app/client/Chat.tsx',
    line: 12,
    body: 'make the socket a hook',
  },
  {
    absPath: '/work/app/README.md',
    line: 5,
    body: 'add setup steps for Windows',
  },
];

const block = (json: string, fence = FENCE): string =>
  `${fence}ai-comments\n${json}\n${fence}`;
const OK =
  '[{"n":1,"status":"done","reply":"ok"},{"n":2,"status":"declined","reply":"no"}]';

describe('aiCommentsMessage', () => {
  it('builds the exact text', () => {
    expect(aiCommentsMessage(three, CWD).text).toBe(EXPECTED);
  });

  it('re-exports through aiComments', () => {
    expect(viaAiComments.aiCommentsMessage).toBe(aiCommentsMessage);
  });

  it('paths outside the target cwd stay absolute', () => {
    const { text, refs } = aiCommentsMessage(
      [{ absPath: '/other/x.ts', line: 3, body: 'hi' }],
      CWD,
    );
    expect(text).toContain('1. /other/x.ts:3 "hi"');
    expect(refs[0]?.path).toBe('/other/x.ts');
  });

  it('long body is cut with (continues in the file)', () => {
    const { refs, text } = aiCommentsMessage(
      [{ absPath: '/work/app/a.ts', line: 1, body: 'x'.repeat(400) }],
      CWD,
    );
    expect(refs[0]?.body).toBe(`${'x'.repeat(300)} (continues in the file)`);
    expect(text).toContain(`"${'x'.repeat(300)} (continues in the file)"`);
    const exact = aiCommentsMessage(
      [{ absPath: '/work/app/a.ts', line: 1, body: 'y'.repeat(300) }],
      CWD,
    );
    expect(exact.refs[0]?.body).toBe('y'.repeat(300));
  });

  it('parseSentMessage round trips the builder', () => {
    const { text, refs } = aiCommentsMessage(three, CWD);
    expect(parseSentMessage(text)).toEqual(refs);
    expect(refs[1]).toEqual({
      n: 2,
      path: 'client/Chat.tsx',
      line: 12,
      body: 'make the socket a hook',
    });
  });

  it('edited list is not a sent message', () => {
    const { text } = aiCommentsMessage(three, CWD);
    expect(
      parseSentMessage(
        text.replace('2. client/Chat.tsx:12 "make', '2. client/Chat.tsx "make'),
      ),
    ).toBeNull();
    expect(
      parseSentMessage(text.replace(AI_FIRST_LINE, 'Please handle these')),
    ).toBeNull();
    expect(parseSentMessage('hello')).toBeNull();
  });

  it('body containing quotes and a path with a colon round trip', () => {
    const { text, refs } = aiCommentsMessage(
      [
        {
          absPath: '/work/app/we:ird/a:b.ts',
          line: 7,
          body: 'say "hi" and "bye"',
        },
        { absPath: '/work/app/b.ts', line: 2, body: 'why is x ` "q" ` here' },
      ],
      CWD,
    );
    const parsed = parseSentMessage(text);
    expect(parsed).toEqual(refs);
    expect(parsed?.[0]).toEqual({
      n: 1,
      path: 'we:ird/a:b.ts',
      line: 7,
      body: 'say "hi" and "bye"',
    });
  });
});

describe('reply block', () => {
  it('findReplyBlock parses the block', () => {
    const r = findReplyBlock(`Done.\n\n${block(OK)}\n`);
    expect(r).toEqual({
      entries: [
        { n: 1, status: 'done', reply: 'ok' },
        { n: 2, status: 'declined', reply: 'no' },
      ],
    });
    expect(findReplyBlock(`x\n${block(OK, '````')}\n`)).not.toBeNull();
  });

  it('no block', () => {
    expect(findReplyBlock('just text\n```json\n[]\n```')).toBeNull();
  });

  it('malformed json', () => {
    expect(findReplyBlock(block('[{"n":1,'))).toEqual({ error: 'bad-json' });
  });

  it('wrong status is bad-json', () => {
    expect(
      findReplyBlock(block('[{"n":1,"status":"maybe","reply":"x"}]')),
    ).toEqual({ error: 'bad-json' });
  });

  it('stripReplyBlock removes only the block', () => {
    expect(stripReplyBlock(`Before.\n\n${block(OK)}\n\nAfter.`)).toBe(
      'Before.\n\nAfter.',
    );
    expect(stripReplyBlock(`Before.\n\n${block(OK)}\n`)).toBe('Before.');
    expect(stripReplyBlock('no block here')).toBe('no block here');
  });
});

const refs1 = aiCommentsMessage(three, CWD);
const u = (id: string, turn: number, text: string): ChatItem => ({
  kind: 'user',
  id,
  turn,
  text,
});
const a = (id: string, turn: number, text: string): ChatItem => ({
  kind: 'assistant',
  id,
  turn,
  text,
});
const te = (turn: number): ChatItem => ({
  kind: 'turnEnd',
  id: `turnEnd-${turn}`,
  turn,
  summary: '',
  paths: [],
});

describe('aiRounds', () => {
  it('takes the first block after the anchor and stops at the next user item', () => {
    const items = [
      u('u1', 1, refs1.text),
      a('a1', 1, 'working'),
      a('a2', 1, `done\n${block(OK)}`),
      a('a3', 1, block('[{"n":3,"status":"done","reply":"later"}]')),
      u('u2', 2, 'thanks'),
      a('a4', 2, block('[{"n":3,"status":"done","reply":"other"}]')),
    ];
    const rounds = aiRounds(items);
    expect(rounds).toHaveLength(1);
    const r = rounds[0]!;
    expect(r.userItemId).toBe('u1');
    expect(r.turn).toBe(1);
    expect(r.replyItemId).toBe('a2');
    expect(r.result).toBe('parsed');
    expect(r.entries.get(1)?.status).toBe('done');
    expect(r.entries.has(3)).toBe(false);
    expect(r.ended).toBe(true);
  });

  it('queued message anchors on its user item, not earlier text', () => {
    const items = [
      a('a0', 1, block(OK)),
      u('u1', 2, refs1.text),
      a('a1', 2, 'no block here'),
      te(2),
    ];
    const r = aiRounds(items)[0]!;
    expect(r.replyItemId).toBeNull();
    expect(r.result).toBe('no-block');
    expect(r.ended).toBe(true);
  });

  it('is waiting until the turn ends', () => {
    const r = aiRounds([u('u1', 1, refs1.text), a('a1', 1, 'busy')])[0]!;
    expect(r.result).toBe('waiting');
    expect(r.ended).toBe(false);
  });

  it('bad json and unparseable messages', () => {
    const items = [
      u('u1', 1, refs1.text),
      a('a1', 1, block('nope')),
      u('u2', 2, 'plain'),
    ];
    const rounds = aiRounds(items);
    expect(rounds).toHaveLength(1);
    expect(rounds[0]!.result).toBe('bad-json');
    expect(rounds[0]!.replyItemId).toBe('a1');
  });

  it('missing numbers fall back per comment', () => {
    const r = aiRounds([u('u1', 1, refs1.text), a('a1', 1, block(OK))])[0]!;
    expect(r.entries.has(2)).toBe(true);
    expect(r.entries.has(3)).toBe(false);
  });
});

describe('checks and outcomes', () => {
  const ref = { n: 1, path: 'a.ts', line: 3, body: 'make   it\n fast' };
  it('refAbsPath joins relative paths', () => {
    expect(refAbsPath(ref, CWD)).toBe('/work/app/a.ts');
    expect(refAbsPath({ ...ref, path: '/x/y.ts' }, CWD)).toBe('/x/y.ts');
  });

  it('checkRef', () => {
    expect(checkRef(ref, CWD, null)).toBe('unknown');
    expect(
      checkRef(ref, CWD, [
        { absPath: '/work/app/a.ts', body: ' make it  fast ' },
      ]),
    ).toBe('present');
    expect(
      checkRef(ref, CWD, [
        { absPath: '/work/app/moved.ts', body: 'make it fast' },
      ]),
    ).toBe('present');
    expect(
      checkRef(ref, CWD, [{ absPath: '/work/app/a.ts', body: 'other' }]),
    ).toBe('gone');
    expect(checkRef(ref, CWD, [])).toBe('gone');
    const cut = { ...ref, body: 'abc def (continues in the file)' };
    expect(
      checkRef(cut, CWD, [{ absPath: '/z.ts', body: 'abc def ghi jkl' }]),
    ).toBe('present');
    expect(checkRef(cut, CWD, [{ absPath: '/z.ts', body: 'abc xyz' }])).toBe(
      'gone',
    );
  });

  it('done but still present is flagged', () => {
    expect(outcomeFlag('done', 'present')).toBe('still-in-file');
    expect(outcomeFlag('answered', 'present')).toBe('still-in-file');
    expect(outcomeFlag('done', 'gone')).toBeNull();
    expect(outcomeFlag('done', 'unknown')).toBeNull();
    expect(outcomeFlag(undefined, 'present')).toBeNull();
  });

  it('declined but removed is flagged', () => {
    expect(outcomeFlag('declined', 'gone')).toBe('comment-removed');
    expect(outcomeFlag('needs_you', 'gone')).toBe('comment-removed');
    expect(outcomeFlag('needs_you', 'present')).toBeNull();
  });

  it('outcomeSummary', () => {
    const r = aiRounds([
      u('u1', 1, refs1.text),
      a(
        'a1',
        1,
        block(
          '[{"n":1,"status":"needs_you","reply":""},{"n":2,"status":"done","reply":""},{"n":3,"status":"done","reply":""}]',
        ),
      ),
    ])[0]!;
    expect(outcomeSummary(r)).toBe('2 done, 1 needs you');
    const none = aiRounds([u('u1', 1, refs1.text)])[0]!;
    expect(outcomeSummary(none)).toBe('');
  });
});
