// @vitest-environment happy-dom
// A failed editor chunk shows a Retry line instead of unmounting the page, and Retry
// asks for the chunk again.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  makeLazyFileEditor,
  type EditorLoader,
} from '../../../client/harness/ui/LazyFileEditor';
import type { CmEditorProps } from '../../../client/studio/components/CodeMirrorFileEditor';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const props: CmEditorProps = {
  path: '/p/a.ts',
  value: 'const a = 1;',
  onChange: () => undefined,
  onSave: () => undefined,
  onDefinition: () => undefined,
  onImplementation: () => undefined,
  onReferences: () => undefined,
  hoverAt: () => Promise.resolve(null),
};

const FakeEditor = React.forwardRef<unknown, CmEditorProps>(
  function FakeEditor(p, _ref) {
    return <div data-id="code-editor">{p.value}</div>;
  },
);

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  vi.restoreAllMocks();
});

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
};

const q = (id: string): Element | null =>
  host.querySelector(`[data-id="${id}"]`);

describe('LazyFileEditor', () => {
  it('shows the loading line, then the editor', async () => {
    const Lazy = makeLazyFileEditor(() =>
      Promise.resolve({ default: FakeEditor }),
    );
    act(() => {
      root.render(<Lazy {...props} />);
    });
    expect(q('code-editor-loading')?.textContent).toBe('Loading editor...');
    await settle();
    expect(q('code-editor')?.textContent).toBe('const a = 1;');
  });

  it('a failed load shows Retry, logs, and Retry loads again', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    let calls = 0;
    const load: EditorLoader = () => {
      calls += 1;
      return calls === 1
        ? Promise.reject(
            new Error('Failed to fetch dynamically imported module'),
          )
        : Promise.resolve({ default: FakeEditor });
    };
    const Lazy = makeLazyFileEditor(load);
    act(() => {
      root.render(
        <div data-id="page">
          <Lazy {...props} />
        </div>,
      );
    });
    await settle();
    // The page around the editor is still mounted.
    expect(q('page')).not.toBeNull();
    expect(q('code-editor-error')?.textContent).toContain(
      'Could not load the editor.',
    );
    expect(q('code-editor')).toBeNull();
    expect(
      logged.mock.calls.some((c) => c[0] === 'Could not load the editor'),
    ).toBe(true);
    expect(calls).toBe(1);

    const retry = q('code-editor-retry');
    expect(retry).not.toBeNull();
    act(() => {
      (retry as HTMLElement).click();
    });
    await settle();
    expect(calls).toBe(2);
    expect(q('code-editor-error')).toBeNull();
    expect(q('code-editor')?.textContent).toBe('const a = 1;');
  });
});
