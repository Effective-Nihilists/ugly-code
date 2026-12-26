import { describe, expect, it } from 'vitest';
import { noteLimits } from '../../../shared/harness/usageLimits';
import {
  budgetLines,
  usageBadgeText,
  usageDetailRows,
} from '../../../client/harness/ui/usageModel';

describe('usageModel', () => {
  it('formats one compact badge with disk like Home sizes', () => {
    expect(
      usageBadgeText({ weekPct: 78.2, contextPct: 42 }, 212 * 1024 * 1024),
    ).toBe('78% of week used · 212 MB');
    expect(usageBadgeText({})).toBeNull();
    expect(usageBadgeText({}, 2200 * 1024 * 1024)).toBe('2.1 GB');
  });
  it('lists details, with the reset time only when known', () => {
    const rows = usageDetailRows(
      {
        contextPct: 10,
        fiveHourPct: 20,
        weekPct: 30,
        weekResetsAt: Date.UTC(2026, 0, 1) / 1000,
      },
      1024 * 1024,
    );
    expect(rows.map((r) => r.label)).toEqual([
      '5-hour',
      'Week',
      'Session disk',
    ]);
    expect(rows[0].value).toBe('20%');
    expect(rows[1].value).toMatch(/^30% \(resets .*2026|^30% \(resets .*2025/);
    expect(usageDetailRows({ weekPct: 30 })[0].value).toBe('30%');
  });
  it('appends the asset spend to the badge', () => {
    expect(
      usageBadgeText({
        weekPct: 10,
        assets: {
          cap: { kind: 'usd', usd: 5 },
          spentUsd: 0.4,
          entries: [],
          running: [],
        },
      }),
    ).toBe('10% of week used · Assets $0.40 of $5');
  });
});

describe('budget lines', () => {
  it('shows the newest windows per agent, Claude first, and nothing without a report', () => {
    expect(budgetLines([])).toEqual([]);
    expect(budgetLines([{ harness: 'codex', limits: { at: 1 } }])).toEqual([]);
    const lines = budgetLines([
      { harness: 'codex', limits: { fiveHourPct: 10, weekPct: 20, at: 1 } },
      {
        harness: 'codex',
        limits: { fiveHourPct: 42.4, weekPct: 61, weekResetsAt: 1, at: 2 },
      },
      { limits: { weekPct: 78, at: 5 } },
      { harness: 'claude' },
    ]);
    expect(lines.map((l) => l.text)).toEqual([
      'Claude: 78% of week',
      'Codex: 42% of 5-hour · 61% of week',
    ]);
    expect(lines.map((l) => l.compact)).toEqual([
      'Week 78%',
      '5h 42% · Week 61%',
    ]);
    expect(lines[1]?.title).toMatch(/^Week \(resets /);
    expect(lines[0]?.title).toBe('');
  });
});

describe('noteLimits', () => {
  it('keeps the last windows and ignores usage that names none', () => {
    expect(noteLimits(undefined, { contextPct: 4 }, 1)).toBeUndefined();
    const a = noteLimits(undefined, { fiveHourPct: 5, contextPct: 4 }, 1);
    expect(a).toEqual({ fiveHourPct: 5, at: 1 });
    expect(noteLimits(a, { weekPct: 9 }, 2)).toEqual({
      fiveHourPct: 5,
      weekPct: 9,
      at: 2,
    });
    expect(noteLimits(a, { contextPct: 7 }, 3)).toBe(a);
  });
});

it('shows the time left in a weekly window in seconds or milliseconds without context usage', () => {
  const now = Date.now();
  expect(usageBadgeText({ contextPct: 42 })).toBeNull();
  expect(
    usageBadgeText({ weekPct: 31, weekResetsAt: now + 3.1 * 86400000 }),
  ).toBe('31% of week used · 3.1 days left');
  expect(usageBadgeText({ weekPct: 31, weekResetsAt: now / 1000 + 4000 })).toBe(
    '31% of week used · 1 hour left',
  );
});

it('keeps the usage badge useful without a weekly report', () => {
  expect(usageBadgeText({ fiveHourPct: 17, costUsd: 2 }, 1024)).toBe(
    '17% of 5-hour limit used · 1 KB',
  );
  expect(usageBadgeText({ costUsd: 1.234 }, 1024)).toBe(
    '$1.23 session cost · 1 KB',
  );
  expect(usageBadgeText({ weekPct: 0, fiveHourPct: 17 })).toBe(
    '0% of week used',
  );
});
