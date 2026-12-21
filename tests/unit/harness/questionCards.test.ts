import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  AskInputSchema,
  answersFor,
  pick,
  PlanCard,
  PlanInputSchema,
  QuestionCard,
  questionTitle,
} from '../../../client/harness/ui/QuestionCards';

const input = AskInputSchema.parse({
  questions: [
    {
      question: 'Which library?',
      header: 'Library',
      options: [
        { label: 'date-fns', description: '' },
        { label: 'dayjs', description: '' },
      ],
      multiSelect: false,
    },
    {
      question: 'Which features?',
      header: 'Features',
      options: [
        { label: 'A', description: '' },
        { label: 'B', description: '' },
      ],
      multiSelect: true,
    },
  ],
});
const empty = { picked: [], other: false, otherText: '' };

describe('AskUserQuestion answers', () => {
  it('is null until every question has an answer', () => {
    expect(answersFor(input, [pick(empty, 'dayjs', false), empty])).toBeNull();
  });
  it('keys answers by question text; multi select joins labels; Other adds free text', () => {
    const multi = pick(pick(empty, 'A', true), 'B', true);
    expect(answersFor(input, [pick(empty, 'dayjs', false), multi])).toEqual({
      'Which library?': 'dayjs',
      'Which features?': 'A, B',
    });
    const other = { picked: [], other: true, otherText: ' luxon ' };
    expect(answersFor(input, [other, pick(multi, 'B', true)])).toEqual({
      'Which library?': 'luxon',
      'Which features?': 'A',
    });
  });
  it('single select replaces the previous pick', () => {
    expect(pick(pick(empty, 'date-fns', false), 'dayjs', false).picked).toEqual(
      ['dayjs'],
    );
  });
  it('ExitPlanMode input carries the full plan', () => {
    const plan = 'x'.repeat(5000);
    expect(PlanInputSchema.parse({ plan }).plan).toHaveLength(5000);
  });
});

describe('PlanCard', () => {
  it('plan card has Approve and Send for revision, no Deny', () => {
    const html = renderToStaticMarkup(
      React.createElement(PlanCard, {
        approval: {
          id: 'p1',
          toolName: 'ExitPlanMode',
          askedAt: 0,
          canAlwaysAllow: false,
          input: { plan: '# Plan' },
        },
        plan: '# Plan',
        onAnswer: () => Promise.resolve({ ok: true }),
      }),
    );
    expect(html).toContain('data-id="plan-approve"');
    expect(html).toContain('data-id="plan-revise"');
    expect(html).toContain('Send for revision');
    expect(html).not.toContain('plan-deny');
    expect(html).not.toContain('Deny');
  });
});

describe('QuestionCard: a Codex secret question', () => {
  const secretInput = AskInputSchema.parse({
    questions: [
      { question: 'API key?', header: 'Key', options: [], secret: true },
    ],
  });
  it('keeps the secret flag and answers from the typed text', () => {
    expect(secretInput.questions[0]?.secret).toBe(true);
    expect(
      answersFor(secretInput, [
        { picked: [], other: true, otherText: 'sk-123' },
      ]),
    ).toEqual({ 'API key?': 'sk-123' });
  });
  it('renders a password field and no Other toggle', () => {
    const html = renderToStaticMarkup(
      React.createElement(QuestionCard, {
        approval: {
          id: 'q1',
          toolName: 'AskUserQuestion',
          askedAt: 0,
          canAlwaysAllow: false,
          input: secretInput,
        },
        input: secretInput,
        onAnswer: () => Promise.resolve({ ok: true }),
      }),
    );
    expect(html).toContain('data-id="question-0-secret"');
    expect(html).toMatch(/type="password"/);
    expect(html).not.toContain('data-id="question-0-other"');
  });
});

describe('question card title', () => {
  it('names the session agent', () => {
    expect(questionTitle(1, 'claude')).toBe('Claude has a question');
    expect(questionTitle(2, 'codex')).toBe('Codex has some questions');
  });
});
