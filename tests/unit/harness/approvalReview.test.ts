import { expect, it } from 'vitest';
import { approvalTransfer } from '../../../client/harness/proxy/approvalTransfer';
import { readApproval } from '../../../shared/harness/approvalReview';
import {
  jsonBytes,
  MAX_FRAME_BYTES,
  trimPending,
} from '../../../shared/harness/remote';

const approval = {
  id: 'a',
  askedAt: 123,
  toolName: 'Write',
  input: { file_path: 'demo.ts', content: '🧪\n'.repeat(32000) },
  canAlwaysAllow: true,
};
const request = { approvalId: 'a', askedAt: 123 };
it('requires a complete, current phone review and keeps each part below the frame budget', async () => {
  const transfer = approvalTransfer(() => approval);
  const preview = trimPending([approval]).pending[0];
  expect(preview.incomplete).toBe(true);
  expect(() => transfer.verify('a')).toThrow();
  let count = 0;
  const result = await readApproval(
    preview,
    new AbortController().signal,
    async (p) => {
      const part = transfer.chunk(p);
      count++;
      expect(jsonBytes(part)).toBeLessThan(MAX_FRAME_BYTES - 2048);
      if (!part.done) expect(() => transfer.verify('a', part.token)).toThrow();
      return part;
    },
  );
  expect(count).toBeGreaterThan(1);
  expect(result.approval.input).toEqual(approval.input);
  expect(result.approval.canAlwaysAllow).toBe(false);
  transfer.verify('a', result.token);
  expect(() => transfer.verify('other', result.token)).toThrow();
});
it('rejects stale transfers and a changed request with the same id', async () => {
  let current: typeof approval | undefined = approval;
  const transfer = approvalTransfer(() => current);
  const first = transfer.chunk(request);
  expect(() =>
    transfer.chunk({ ...request, askedAt: 2, token: first.token }),
  ).toThrow();
  transfer.chunk({ ...request, token: first.token });
  expect(() => transfer.chunk({ ...request, token: first.token })).toThrow();
  const result = await readApproval(
    approval,
    new AbortController().signal,
    async (p) => transfer.chunk(p),
  );
  current = { ...approval, input: { ...approval.input, content: 'changed' } };
  expect(() => transfer.verify('a', result.token)).toThrow();
  transfer.verify('a');
  current = undefined;
  expect(() => transfer.verify('a', result.token)).toThrow();
});
it('bounds wide previews and stops fetching when the card closes', async () => {
  const wide = {
    ...approval,
    input: Object.fromEntries(
      Array.from({ length: 3000 }, (_, i) => [String(i), 'field'.repeat(10)]),
    ),
  };
  expect(jsonBytes(trimPending([wide]))).toBeLessThan(3000);
  const controller = new AbortController();
  const transfer = approvalTransfer(() => wide);
  await expect(
    readApproval(wide, controller.signal, async (p) => {
      controller.abort();
      return transfer.chunk(p);
    }),
  ).rejects.toThrow();
});
