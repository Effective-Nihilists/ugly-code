import { it, expect } from 'vitest';
import { updatePreview } from '../../../client/harness/proxy/updatePreview';

it('previews the request without exposing tool arguments', () => {
  const request = {
    id: 'a',
    toolName: 'Bash',
    input: { command: 'sensitive' },
    askedAt: 0,
    canAlwaysAllow: false,
  };
  expect(updatePreview('needs_you', [], request)).toBe(
    'Review the request to use Bash.',
  );
  expect(
    updatePreview('needs_you', [], {
      ...request,
      input: { questions: [{ question: 'Use the   existing folder?' }] },
    }),
  ).toBe('Use the existing folder?');
});

it('uses only a bounded, scrubbed assistant reply from the latest turn', () => {
  const reply = {
    kind: 'assistant' as const,
    turn: 1,
    id: 'a',
    text: 'token=private ' + 'x'.repeat(180),
  };
  expect(updatePreview('idle', [reply])).toHaveLength(140);
  expect(updatePreview('idle', [reply])).toContain('[redacted]');
  expect(updatePreview('running', [reply])).toBeUndefined();
  expect(
    updatePreview('idle', [
      reply,
      { kind: 'user', turn: 2, id: 'u', text: 'draft' },
    ]),
  ).toBeUndefined();
});
