// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { CliRequestCard } from '../../../client/harness/ui/CliRequestCard';
vi.mock('ugly-app/client', () => ({ Button: 'button' }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
it('waits for a click, retries failure, sends only the suggestion and remembers delivery', async () => {
  const el = document.createElement('div');
  const root = createRoot(el);
  const post = vi
    .fn()
    .mockRejectedValueOnce(Error('offline'))
    .mockResolvedValue({
      ok: true,
      json: async () => ({ result: { ok: true } }),
    });
  vi.stubGlobal('fetch', post);
  const card = (
    <CliRequestCard
      id="test"
      request={{ command: 'fd', reason: 'Search files' }}
    />
  );
  try {
    await act(async () => root.render(card));
    expect(post).not.toHaveBeenCalled();
    await act(async () => el.querySelector('button')!.click());
    expect(el.textContent).toContain('Try again');
    await act(async () => el.querySelector('button')!.click());
    expect(post.mock.calls[1][0]).toBe('/api/submitFeedbackBot');
    expect(JSON.parse(post.mock.calls[1][1].body)).toEqual({
      input: {
        type: 'feature',
        message: 'Add fd to Studio CLI tools\n\nSearch files',
      },
    });
    expect(el.textContent).toContain('Feedback sent');
    await act(async () => root.render(null));
    await act(async () => root.render(card));
    expect(el.querySelector('button')).toBeNull();
    expect(post).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    localStorage.clear();
  }
});
