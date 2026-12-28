// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { FeedbackCard } from '../../../client/harness/ui/FeedbackCard';
vi.mock('ugly-app/client', () => ({
  Button: 'button',
  Input: 'input',
  ValidatedTextInput: ({
    onChangeText,
    value,
  }: {
    onChangeText: (x: string) => void;
    value: string;
  }) => (
    <textarea
      value={value}
      onInput={(e) => onChangeText(e.currentTarget.value)}
    />
  ),
}));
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
    <FeedbackCard
      id="test"
      request={{
        type: 'bug',
        title: 'Copy button',
        description: 'Disappears on scroll',
      }}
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
        type: 'bug',
        message: 'Copy button\n\nDisappears on scroll',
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

it('defaults missing tools to Studio and never sends dismissed drafts', async () => {
  const el = document.createElement('div');
  const root = createRoot(el);
  const post = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ result: { ok: true } }),
  });
  vi.stubGlobal('fetch', post);
  const request = {
    type: 'feature' as const,
    title: 'Add fd',
    description: 'Search files',
    requestedCli: 'fd',
  };
  try {
    await act(async () =>
      root.render(<FeedbackCard id="dismiss" request={request} />),
    );
    expect(el.textContent).toContain('Ugly Studio');
    await act(async () =>
      el
        .querySelector<HTMLButtonElement>('[data-id="feedback-dismiss"]')!
        .click(),
    );
    expect(post).not.toHaveBeenCalled();
    await act(async () =>
      root.render(<FeedbackCard key="new" id="new" request={request} />),
    );
    await act(async () => el.querySelector('button')!.click());
    expect(post.mock.calls[0][0]).toBe('/api/sendStudioFeedback');
    expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({ input: request });
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    localStorage.clear();
  }
});

it('sends the edited text to the selected destination only after review', async () => {
  const el = document.createElement('div');
  const root = createRoot(el);
  const post = vi
    .fn()
    .mockResolvedValue({
      ok: true,
      json: async () => ({ result: { ok: true } }),
    });
  vi.stubGlobal('fetch', post);
  const click = async (id: string) =>
    act(async () =>
      el
        .querySelector<HTMLButtonElement>('[data-id="feedback-' + id + '"]')!
        .click(),
    );
  try {
    await act(async () =>
      root.render(
        <FeedbackCard
          id="edit"
          request={{ type: 'design', title: 'Tabs', description: 'Original' }}
        />,
      ),
    );
    await click('edit');
    await click('route');
    const input = el.querySelector('textarea')!;
    await act(async () => {
      input.value = 'Revised';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click('review');
    expect(el.textContent).toContain('Revised');
    expect(post).not.toHaveBeenCalled();
    await click('send');
    expect(post.mock.calls[0][0]).toBe('/api/sendStudioFeedback');
    expect(JSON.parse(post.mock.calls[0][1].body).input.description).toBe(
      'Revised',
    );
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    localStorage.clear();
  }
});
