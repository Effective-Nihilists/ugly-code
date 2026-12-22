// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import {
  POLL_MS,
  useListedTitle,
} from '../../../client/harness/ui/useSessionList';

const list = vi.hoisted(() => vi.fn(async () => []));
vi.mock('../../../client/harness/index/indexClient', () => ({
  listSessionRowsFromTask: list,
}));
vi.mock('../../../client/harness/ui/useSeen', () => ({ reloadSeen: vi.fn() }));
vi.mock('../../../client/harness/proxy/proxyClient', () => ({
  liveProxyStatuses: async () => [],
}));

function Title() {
  return <span>{useListedTitle('session')}</span>;
}

it('shares one scan, pauses background polling and refreshes on return', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<Title />));
    await act(async () =>
      root.render(
        <>
          <Title />
          <Title />
        </>,
      ),
    );
    expect(list).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(true);
    await act(async () =>
      vi.advanceTimersByTimeAsync(3 * POLL_MS).then(() => undefined),
    );
    expect(list).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(list).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    hidden.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
  document.dispatchEvent(new Event('visibilitychange'));
  await Promise.resolve();
  expect(list).toHaveBeenCalledTimes(2);
});
