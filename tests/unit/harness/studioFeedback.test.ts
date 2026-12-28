import { expect, it, vi } from 'vitest';
import { studioFeedback } from '../../../server/studioFeedback';
it('forwards only reviewed fields to the fixed Studio endpoint and checks acknowledgement', async () => {
  const post = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ result: { ok: true } }))
    .mockResolvedValueOnce(Response.json({ error: 'failed' }));
  const request = {
    type: 'feature',
    title: 'Add fd',
    description: 'Search files',
    requestedCli: 'fd',
  };
  expect(await studioFeedback(request, post)).toEqual({ ok: true });
  const [url, opts] = post.mock.calls[0];
  expect(url).toBe('https://studio.ugly.bot/api/feedbackReportCreateNoAuth');
  expect(opts.headers).toEqual({ 'Content-Type': 'application/json' });
  expect(JSON.parse(opts.body)).toEqual({
    input: {
      type: 'feature',
      description: 'Add fd\n\nSearch files\n\nRequested CLI: fd',
    },
  });
  expect(await studioFeedback(request, post)).toEqual({ ok: false });
  await expect(
    studioFeedback({ ...request, logs: 'private' }, post),
  ).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(2);
});
