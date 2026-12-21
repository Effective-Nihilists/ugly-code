import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChatList } from '../../../client/harness/ui/ChatList';
import { aiCommentsMessage } from '../../../shared/harness/aiComments';
import type { AiScan } from '../../../shared/harness/aiCommentSchemas';
import type { ChatItem, ProxySnapshot } from '../../../shared/harness/types';

const CWD = '/repo';
const msg = aiCommentsMessage(
  [
    { absPath: '/repo/a.ts', line: 3, body: 'rename this' },
    { absPath: '/repo/b.ts', line: 9, body: 'why a loop?' },
    { absPath: '/repo/c.ts', line: 1, body: 'decide the name' },
  ],
  CWD,
);

function block(json: string): string {
  return `Done, see below.\n\n\`\`\`ai-comments\n${json}\n\`\`\`\n`;
}
const GOOD = JSON.stringify([
  { n: 1, status: 'done', reply: 'Renamed it.' },
  { n: 2, status: 'answered', reply: 'Because of order.' },
  { n: 3, status: 'needs_you', reply: 'Which name?' },
]);

function snap(
  items: ChatItem[],
  state: ProxySnapshot['state'] = 'idle',
): ProxySnapshot {
  return {
    state,
    items,
    streamingText: '',
    pending: [],
    queued: [],
    cwd: CWD,
  } as unknown as ProxySnapshot;
}

function scanOf(...c: { absPath: string; body: string }[]): AiScan {
  return {
    comments: c.map((x) => ({
      absPath: x.absPath,
      repo: CWD,
      relPath: x.absPath.replace('/repo/', ''),
      line: 1,
      endLine: 1,
      opener: '// @ai',
      body: x.body,
      rawLines: [],
      origin: { kind: 'uncommitted' },
      byAgent: false,
      insertedHere: false,
      inSessionChange: false,
    })),
    truncated: false,
    timedOut: false,
    scannedAt: 0,
    errors: [],
  } as unknown as AiScan;
}

const user: ChatItem = { kind: 'user', id: 'u1', turn: 1, text: msg.text };
const turnEnd: ChatItem = {
  kind: 'turnEnd',
  id: 'turnEnd-1',
  turn: 1,
  paths: [],
};
const reply = (text: string): ChatItem => ({
  kind: 'assistant',
  id: 'a1',
  turn: 1,
  text,
});

const html = (
  items: ChatItem[],
  scan: AiScan | null = scanOf(),
  state: ProxySnapshot['state'] = 'idle',
): string =>
  renderToStaticMarkup(
    <ChatList
      snap={snap(items, state)}
      onAnswer={async () => ({ ok: true })}
      ai={{ scan }}
    />,
  );

describe('ai outcome cards', () => {
  it('a sent message renders as a compact card', () => {
    const out = html([user]);
    expect(out).toContain('data-id="ai-sent-u1"');
    expect(out).toContain('3 @ai comments sent');
    expect(out).toContain('>a.ts:3</span> &quot;rename this&quot;');
    expect(out).toContain('data-id="ai-sent-full"');
    expect(out).not.toContain('How to handle them');
  });

  it('the reply block is replaced by outcome rows', () => {
    const out = html([user, reply(block(GOOD)), turnEnd]);
    expect(out).not.toContain('ai-comments');
    expect(out).toContain('Done, see below.');
    for (const n of [1, 2, 3])
      expect(out).toContain(`data-id="ai-outcome-${n}"`);
    expect(out).toContain('Renamed it.');
    expect(out).toContain('Answered');
    expect(out).toContain('Needs you');
  });

  it('done with the comment still present shows Still in the file', () => {
    const out = html(
      [user, reply(block(GOOD)), turnEnd],
      scanOf({ absPath: '/repo/a.ts', body: 'rename this' }),
    );
    expect(out).toContain('data-id="ai-outcome-flag-1"');
    expect(out).toContain('Still in the file');
    expect(out).not.toContain('data-id="ai-outcome-flag-2"');
  });

  it('needs you with the comment gone shows Comment was removed', () => {
    const out = html([user, reply(block(GOOD)), turnEnd]);
    expect(out).toContain('Comment was removed');
  });

  it('no block after the turn ended shows the fallback line', () => {
    const out = html(
      [user, reply('All done.'), turnEnd],
      scanOf({ absPath: '/repo/a.ts', body: 'rename this' }),
    );
    expect(out).toContain('The reply had no summary block; read it above');
    expect(out).toContain('Still in the file');
    expect(out).toContain('Removed');
    expect(out).toContain('All done.');
    expect(out.indexOf('ai-outcome-1')).toBeGreaterThan(
      out.indexOf('All done.'),
    );
    expect(out).not.toContain('turn-end-1');
  });

  it('bad json shows the fallback and keeps the reply text', () => {
    const out = html([user, reply(block('{nope')), turnEnd]);
    expect(out).toContain('The reply had no summary block; read it above');
    expect(out).toContain('data-id="ai-outcome-1"');
    expect(out).toContain('{nope');
  });

  it('an idle session with no turn row resolves its last round', () => {
    const out = html([user, reply('All done.')]);
    expect(out).toContain('The reply had no summary block; read it above');
    expect(out).toContain('data-id="ai-outcome-1"');
  });

  it('a running session with no turn row shows nothing yet', () => {
    const out = html([user, reply('All done.')], scanOf(), 'running');
    expect(out).not.toContain('ai-outcome');
  });

  it('a waiting round shows no fallback yet', () => {
    const out = html([user, reply('Working on it.')], scanOf(), 'running');
    expect(out).not.toContain('ai-outcome');
    expect(out).not.toContain('no summary block');
  });

  it('a parsed round with a missing number falls back for that row only', () => {
    const partial = JSON.stringify([{ n: 1, status: 'done', reply: 'ok' }]);
    const out = html([user, reply(block(partial)), turnEnd]);
    expect(out).toContain('data-id="ai-outcome-pill-1"');
    expect(out).not.toContain('data-id="ai-outcome-pill-2"');
    expect(out).toContain('data-id="ai-outcome-file-2"');
    expect(out).not.toContain('no summary block');
  });

  it('no amber in any pill', () => {
    const out = html([user, reply(block(GOOD)), turnEnd]);
    const pills = out.match(/<span data-id="ai-outcome-pill-\d"[^>]*>/g) ?? [];
    expect(pills).toHaveLength(3);
    for (const p of pills) expect(p).not.toMatch(/amber|warn|#f[0-9a-f]{5}/i);
    const needs = pills[2] ?? '';
    expect(needs).toContain('color:var(--h-accent)');
    expect(needs).toContain('background:var(--h-accentSoft)');
    for (const p of pills.slice(0, 2)) {
      expect(p).not.toContain('var(--h-accent');
      expect(p).toContain('color:var(--h-muted)');
    }
  });

  it('turn row shows 2 done, 1 needs you', () => {
    const json = JSON.stringify([
      { n: 1, status: 'done', reply: 'a' },
      { n: 2, status: 'done', reply: 'b' },
      { n: 3, status: 'needs_you', reply: 'c' },
    ]);
    const out = html([user, reply(block(json)), turnEnd]);
    expect(out).toContain('2 done, 1 needs you');
  });

  it('without ai the chat renders as before', () => {
    const out = renderToStaticMarkup(
      <ChatList
        snap={snap([user, reply(block(GOOD)), turnEnd])}
        onAnswer={async () => ({ ok: true })}
      />,
    );
    expect(out).not.toContain('ai-outcome');
    expect(out).not.toContain('ai-sent-');
  });
});
