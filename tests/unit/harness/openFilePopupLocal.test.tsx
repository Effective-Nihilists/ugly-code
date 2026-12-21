// @vitest-environment happy-dom
// The file popup gets a language server only where the page says files are local. A page
// that says nothing (the phone) opens it with `local` false.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const openPopup = vi.hoisted(() => vi.fn(() => ({ hide: () => undefined })));
const useEditorLsp = vi.hoisted(() =>
  vi.fn(() => ({
    extensions: [],
    status: { label: '', state: 'none', errors: 0, warnings: 0 },
    retry: () => undefined,
    didSave: () => undefined,
  })),
);
vi.mock('../../../client/router', () => ({ useRouter: () => ({ openPopup }) }));
vi.mock('../../../client/harness/lsp/useEditorLsp', () => ({ useEditorLsp }));

import { useOpenFilePopup } from '../../../client/harness/ui/FileLink';
import { LocalFilesContext } from '../../../client/harness/ui/localFiles';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function Opener({ path }: { path: string }): null {
  const open = useOpenFilePopup('/s');
  React.useEffect(() => {
    open(path);
  }, [open, path]);
  return null;
}

async function popupEnabled(
  path: string,
  wrap: (el: React.ReactElement) => React.ReactElement,
): Promise<boolean[]> {
  openPopup.mockClear();
  useEditorLsp.mockClear();
  const root = createRoot(document.createElement('div'));
  await act(async () => {
    root.render(wrap(<Opener path={path} />));
    await Promise.resolve();
  });
  const popup = (
    openPopup.mock.calls as unknown as [React.ReactElement][]
  )[0]![0];
  const second = createRoot(document.createElement('div'));
  await act(async () => {
    second.render(popup);
    await Promise.resolve();
  });
  const seen = (
    useEditorLsp.mock.calls as unknown as [{ enabled: boolean }][]
  ).map((c) => c[0].enabled);
  act(() => {
    second.unmount();
    root.unmount();
  });
  expect(seen.length).toBeGreaterThan(0);
  return [...new Set(seen)];
}

const local = (el: React.ReactElement): React.ReactElement => (
  <LocalFilesContext.Provider value>{el}</LocalFilesContext.Provider>
);

it('a page that does not say its files are local gets no language server', async () => {
  expect(await popupEnabled('/s/a.ts', (el) => el)).toEqual([false]);
});

it('a desktop page gets one, but not for a file outside the session', async () => {
  expect(await popupEnabled('/s/a.ts', local)).toEqual([true]);
  expect(await popupEnabled('/etc/a.ts', local)).toEqual([false]);
});
