import { expect, it, vi } from 'vitest';
import { createSessionSender } from '../../../client/harness/proxy/sessionSender';

it('shares one send across simultaneous and late copies of a relay call', async () => {
  const send = vi.fn(async (text: string) => ({ text, queued: false }));
  const once = createSessionSender(send);
  const first = once('hi', 'request1');
  expect(once('hi', 'request1')).toBe(first);
  await first;
  expect(once('hi', 'request1')).toBe(first);
  expect(send).toHaveBeenCalledTimes(1);
  await once('hi', 'request2');
  await once('hi');
  await once('hi');
  expect(send).toHaveBeenCalledTimes(4);
});

it('does not repeat an uncertain send after an error', async () => {
  const send = vi.fn(async () => {
    throw new Error('lost reply');
  });
  const once = createSessionSender(send);
  await expect(once('hi', 'request1')).rejects.toThrow('lost reply');
  await expect(once('hi', 'request1')).rejects.toThrow('lost reply');
  expect(send).toHaveBeenCalledTimes(1);
});
