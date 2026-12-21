import { describe, expect, it } from 'vitest';
import type { ChatItem } from '../../../shared/harness/types';
import type {
  AiComment,
  AiScan,
} from '../../../shared/harness/aiCommentSchemas';
import { aiCommentsMessage } from '../../../shared/harness/aiCommentsMessage';
import { MAX_CALL_BYTES } from '../../../shared/harness/remote';
import {
  captureTarget,
  commentKey,
  initialTicks,
  inScope,
  outcomeFor,
  phoneTooBig,
  sizeNote,
  targetLabel,
} from '../../../client/harness/ui/aiSendModel';

function c(over: Partial<AiComment> = {}): AiComment {
  return {
    absPath: '/r/a.ts',
    repo: '/r',
    relPath: 'a.ts',
    line: 1,
    endLine: 1,
    opener: '//',
    body: 'do it',
    rawLines: ['// @ai do it'],
    origin: { kind: 'uncommitted' },
    byAgent: false,
    insertedHere: false,
    inSessionChange: false,
    ...over,
  };
}
const scanOf = (comments: AiComment[]): AiScan => ({
  comments,
  truncated: false,
  timedOut: false,
  scannedAt: 0,
  errors: [],
});

describe('initialTicks', () => {
  it('ticks mine and uncommitted, not agent or others, and ticks insertedHere', () => {
    const mine = c({
      line: 1,
      origin: { kind: 'committed', author: 'me', at: 1, mine: true },
    });
    const unc = c({ line: 2 });
    const agent = c({ line: 3, byAgent: true });
    const others = c({
      line: 4,
      origin: { kind: 'committed', author: 'Sam', at: 1, mine: false },
    });
    const inserted = c({ line: 5, byAgent: true, insertedHere: true });
    const t = initialTicks(scanOf([mine, unc, agent, others, inserted]));
    expect([...t].sort()).toEqual([mine, unc, inserted].map(commentKey).sort());
    expect(commentKey(unc)).toBe('/r/a.ts:2');
  });
});

describe('inScope', () => {
  it('filters', () => {
    const a = c({ inSessionChange: true });
    const b = c({ absPath: '/r/b.ts', inSessionChange: false });
    expect(inScope(a, 'repo')).toBe(true);
    expect(inScope(b, 'repo')).toBe(true);
    expect(inScope(a, 'session')).toBe(true);
    expect(inScope(b, 'session')).toBe(false);
    expect(inScope(a, 'file', '/r/a.ts')).toBe(true);
    expect(inScope(b, 'file', '/r/a.ts')).toBe(false);
    expect(inScope(b, 'file')).toBe(true);
  });
});

describe('sizeNote', () => {
  it('warns past 40000', () => {
    expect(sizeNote('x'.repeat(40000))).toBeNull();
    expect(sizeNote('x'.repeat(40001))).toBe(
      'This message is long (40001 characters). The phone cannot send it.',
    );
  });
});

describe('phoneTooBig', () => {
  it('counts UTF-8 bytes against MAX_CALL_BYTES - 2048', () => {
    const limit = MAX_CALL_BYTES - 2048;
    expect(phoneTooBig('x'.repeat(limit))).toBe(false);
    expect(phoneTooBig('x'.repeat(limit + 1))).toBe(true);
    // 3-byte characters: fewer characters, same bytes
    expect(phoneTooBig('\u20ac'.repeat(Math.floor(limit / 3) + 1))).toBe(true);
  });
});

describe('outcomeFor', () => {
  const CWD = '/r';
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
  const block = (j: string): string => '```ai-comments\n' + j + '\n```';
  const sent = (bodies: [string, number, string][]) =>
    aiCommentsMessage(
      bodies.map(([p, line, body]) => ({ absPath: p, line, body })),
      CWD,
    ).text;

  it('shows the latest parsed round for a comment still in the scan', () => {
    const items = [
      u('u1', 1, sent([['/r/a.ts', 1, 'do it']])),
      a(
        'a1',
        1,
        block('[{"n":1,"status":"needs_you","reply":"Postgres or SQLite?"}]'),
      ),
      u('u2', 2, sent([['/r/a.ts', 1, 'do it']])),
      a('a2', 2, block('[{"n":1,"status":"declined","reply":"no"}]')),
    ];
    expect(outcomeFor(c(), items, CWD)).toBe('Declined: no');
  });

  it('returns null with no parsed entry, other file or other body', () => {
    const items = [
      u('u1', 1, sent([['/r/a.ts', 1, 'do it']])),
      a('a1', 1, 'working'),
    ];
    expect(outcomeFor(c(), items, CWD)).toBeNull();
    const done = [
      u('u1', 1, sent([['/r/a.ts', 1, 'do it']])),
      a('a1', 1, block('[{"n":1,"status":"done","reply":"ok"}]')),
    ];
    expect(outcomeFor(c({ absPath: '/r/b.ts' }), done, CWD)).toBeNull();
    expect(outcomeFor(c({ body: 'other' }), done, CWD)).toBeNull();
    expect(outcomeFor(c(), done, CWD)).toBe('Done: ok');
  });

  it('matches a cut body by prefix and labels Answered and Needs you', () => {
    const long = 'word '.repeat(100).trim();
    const items = [
      u('u1', 1, sent([['/r/a.ts', 1, long]])),
      a('a1', 1, block('[{"n":1,"status":"answered","reply":"yes"}]')),
    ];
    expect(outcomeFor(c({ body: long }), items, CWD)).toBe('Answered: yes');
  });
});

describe('captureTarget', () => {
  it('copies the comment so a later rescan cannot change what is written', () => {
    const row = c({ rawLines: ['// @ai old'], body: 'old' });
    const t = captureTarget(row);
    row.rawLines.push('// more');
    row.body = 'new';
    expect(t).toEqual({
      absPath: '/r/a.ts',
      line: 1,
      rawLines: ['// @ai old'],
      body: 'old',
    });
  });
});

describe('targetLabel', () => {
  it('names Codex targets and falls back to the id for an untitled one', () => {
    expect(targetLabel({ sessionId: 's1', title: 'Fix login' })).toBe(
      'Fix login',
    );
    expect(
      targetLabel({ sessionId: 'abcdef123456', title: '', harness: 'codex' }),
    ).toBe('abcdef12 · Codex');
    expect(
      targetLabel({ sessionId: 's1', title: 'Port', harness: 'claude' }),
    ).toBe('Port');
  });
});
