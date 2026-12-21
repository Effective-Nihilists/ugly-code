import { describe, expect, it } from 'vitest';
import {
  elapsedMs,
  formatElapsed,
  mergeSubagentItems,
  messagedCards,
  runningSubagents,
  sessionRunningAgents,
  shownSubagent,
  statusLabel,
  subagentKindLine,
  viewItems,
} from '../../../client/harness/ui/subagentModel';
import type { ChatItem, SubagentItem } from '../../../shared/harness/types';

const card = (over: Partial<SubagentItem> = {}): SubagentItem => ({
  kind: 'subagent',
  id: 'T1',
  turn: 1,
  description: 'Fix it',
  prompt: 'Please fix the bug.',
  background: false,
  status: 'running',
  toolUses: 0,
  ...over,
});

describe('subagentModel', () => {
  it('runningSubagents keeps running cards in order', () => {
    const items: ChatItem[] = [
      card({ id: 'a' }),
      { kind: 'user', id: 'u', turn: 1, text: 'x' },
      card({ id: 'b', status: 'done' }),
      card({ id: 'c' }),
    ];
    expect(runningSubagents(items).map((c) => c.id)).toEqual(['a', 'c']);
  });

  it('elapsedMs: running from startedAt, ended from duration or end time', () => {
    expect(elapsedMs(card({ startedAt: 1000 }), 4000)).toBe(3000);
    expect(
      elapsedMs(
        card({ status: 'done', startedAt: 1000, endedAt: 9000 }),
        99_999,
      ),
    ).toBe(8000);
    expect(
      elapsedMs(
        card({
          status: 'done',
          startedAt: 1000,
          endedAt: 9000,
          durationMs: 7000,
        }),
        99_999,
      ),
    ).toBe(7000);
    expect(elapsedMs(card(), 5)).toBeUndefined();
    expect(elapsedMs(card({ startedAt: 10 }), 5)).toBe(0);
  });

  it('formatElapsed', () => {
    expect(formatElapsed(0)).toBe('0s');
    expect(formatElapsed(42_400)).toBe('42s');
    expect(formatElapsed(185_000)).toBe('3m 05s');
    expect(formatElapsed(3_720_000)).toBe('1h 02m');
  });

  it('statusLabel and kind line', () => {
    expect(
      ['running', 'done', 'failed', 'stopped'].map((s) =>
        statusLabel(s as SubagentItem['status']),
      ),
    ).toEqual(['Running', 'Done', 'Failed', 'Stopped']);
    expect(
      subagentKindLine(
        card({ subagentType: 'Explore', model: 'sonnet', background: true }),
      ),
    ).toBe('Explore · sonnet · background');
    expect(subagentKindLine(card())).toBe('Agent');
  });

  it('mergeSubagentItems: file order, live upserts, a finished tool is never regressed', () => {
    const file: ChatItem[] = [
      { kind: 'user', id: 'u', turn: 1, text: 'go' },
      {
        kind: 'tool',
        id: 't',
        turn: 1,
        name: 'Bash',
        input: {},
        status: 'done',
        resultText: 'ok',
        paths: [],
      },
    ];
    const live: ChatItem[] = [
      {
        kind: 'tool',
        id: 't',
        turn: 1,
        name: 'Bash',
        input: {},
        status: 'running',
        paths: [],
      },
      { kind: 'assistant', id: 'a', turn: 1, text: 'more' },
    ];
    const m = mergeSubagentItems(file, live);
    expect(m.map((i) => i.id)).toEqual(['u', 't', 'a']);
    expect(m[1]).toMatchObject({ status: 'done' });
    const m2 = mergeSubagentItems(
      [{ kind: 'assistant', id: 'a', turn: 1, text: 'old' }],
      [{ kind: 'assistant', id: 'a', turn: 1, text: 'new' }],
    );
    expect(m2[0]).toMatchObject({ text: 'new' });
  });

  it('viewItems prepends the prompt when the transcript has none, and adds the report when there is no transcript', () => {
    const c = card({ status: 'done', report: 'All fixed.' });
    expect(viewItems([], c)).toEqual([
      { kind: 'user', id: 'prompt-T1', turn: 0, text: 'Please fix the bug.' },
      { kind: 'assistant', id: 'report-T1', turn: 0, text: 'All fixed.' },
    ]);
    const withPrompt: ChatItem[] = [
      { kind: 'user', id: 'u', turn: 1, text: 'Please fix the bug.' },
      { kind: 'assistant', id: 'a', turn: 1, text: 'Done.' },
    ];
    expect(viewItems(withPrompt, c)).toEqual(withPrompt);
    expect(viewItems(withPrompt, undefined)).toEqual(withPrompt);
  });

  it('shownSubagent shows a running card as stopped once the session failed', () => {
    expect(shownSubagent(card(), 'error').status).toBe('stopped');
    expect(shownSubagent(card(), 'running').status).toBe('running');
    expect(shownSubagent(card({ status: 'done' }), 'error').status).toBe(
      'done',
    );
  });

  it('sessionRunningAgents includes nested cards and nothing after an error', () => {
    const base = {
      items: [card({ id: 'a' }), card({ id: 'b', status: 'done' })],
      nestedAgents: [card({ id: 'n' }), card({ id: 'm', status: 'failed' })],
    };
    expect(
      sessionRunningAgents({ ...base, state: 'running' }).map((c) => c.id),
    ).toEqual(['a', 'n']);
    expect(sessionRunningAgents({ ...base, state: 'error' })).toEqual([]);
  });
});

describe('messagedCards (feedback ae44cf25)', () => {
  const send = (id: string, to: string, resultText?: string): ChatItem => ({
    kind: 'tool',
    id,
    turn: 3,
    name: 'SendMessage',
    input: { to, message: 'Fix round 2' },
    status: 'done',
    ...(resultText !== undefined ? { resultText } : {}),
    paths: [],
  });

  it('maps a SendMessage to the card of the agent it messaged', () => {
    const c = card({ id: 'T1', agentId: 'a2a7', status: 'running' });
    const m = messagedCards([c, send('S1', 'a2a7')]);
    expect(m.get('S1')).toBe(c);
  });

  it('reads the resumed agent from the result when "to" is a name', () => {
    const c = card({ id: 'T1', agentId: 'a2a7' });
    const m = messagedCards([
      c,
      send('S1', 'implementer', '{"success":true,"resumedAgentId":"a2a7"}'),
    ]);
    expect(m.get('S1')).toBe(c);
  });

  it('finds a card started by a sub-agent too, and skips unknown targets and other tools', () => {
    const nested = card({ id: 'N1', agentId: 'ainner' });
    const m = messagedCards(
      [
        send('S1', 'ainner'),
        send('S2', 'nobody'),
        { ...send('S3', 'ainner'), name: 'Bash' },
      ],
      [nested],
    );
    expect(m.get('S1')).toBe(nested);
    expect(m.has('S2')).toBe(false);
    expect(m.has('S3')).toBe(false);
  });
});
