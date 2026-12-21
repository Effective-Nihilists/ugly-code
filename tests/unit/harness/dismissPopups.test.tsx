// @vitest-environment jsdom
// dismissPopups closes what floats over the text, one thing at a time, so the dialog
// around the editor can give Escape to it first.
import {
  autocompletion,
  completionStatus,
  startCompletion,
} from '@codemirror/autocomplete';
import { openSearchPanel, searchPanelOpen } from '@codemirror/search';
import { showDialog } from '@codemirror/view';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

vi.mock('../../../client/studio/theme/ThemeProvider', () => ({
  useTheme: () => ({ mode: 'light' }),
}));
import {
  CodeMirrorFileEditor,
  type CmEditorHandle,
} from '../../../client/studio/components/CodeMirrorFileEditor';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

const extra = [
  autocompletion({
    override: [() => ({ from: 0, options: [{ label: 'constant' }] })],
  }),
];

it('closes completion, then the dialog, then the search panel, then nothing', async () => {
  const ref = React.createRef<CmEditorHandle>();
  const el = document.createElement('div');
  document.body.append(el);
  const root = createRoot(el);
  act(() => {
    root.render(
      <CodeMirrorFileEditor
        ref={ref}
        path="/s/a.txt"
        value="const"
        onChange={() => undefined}
        onSave={() => undefined}
        extraExtensions={extra}
      />,
    );
  });
  const handle = ref.current!;
  const view = handle.view()!;
  expect(handle.dismissPopups()).toBe(false);

  openSearchPanel(view);
  const { result } = showDialog(view, { label: 'New name', input: {} });
  view.focus();
  startCompletion(view);
  await vi.waitFor(() => {
    expect(completionStatus(view.state)).toBe('active');
    expect(view.dom.querySelector('.cm-tooltip')).not.toBeNull();
  });

  expect(handle.dismissPopups()).toBe(true);
  expect(completionStatus(view.state)).toBeNull();
  expect(view.dom.querySelector('.cm-dialog')).not.toBeNull();

  expect(handle.dismissPopups()).toBe(true);
  expect(await result).toBeNull();
  expect(searchPanelOpen(view.state)).toBe(true);

  await vi.waitFor(() => {
    expect(view.dom.querySelector('.cm-dialog')).toBeNull();
  });
  expect(handle.dismissPopups()).toBe(true);
  expect(searchPanelOpen(view.state)).toBe(false);
  expect(handle.dismissPopups()).toBe(false);
  act(() => {
    root.unmount();
  });
});
