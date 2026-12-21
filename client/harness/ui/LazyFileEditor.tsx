// The code editor, loaded the first time a file shows. CodeMirror and its grammars live
// in their own chunk, so the session page does not carry them.
import React from 'react';
import type {
  CmEditorHandle,
  CmEditorProps,
} from '../../studio/components/CodeMirrorFileEditor';
import { v } from './theme';

const Editor = React.lazy(() =>
  import('../../studio/components/CodeMirrorFileEditor').then((m) => ({
    default: m.CodeMirrorFileEditor,
  })),
);

export const LazyFileEditor = React.forwardRef<CmEditorHandle, CmEditorProps>(
  function LazyFileEditor(props, ref) {
    return (
      <React.Suspense
        fallback={
          <div
            data-id="code-editor-loading"
            style={{ color: v('muted'), fontSize: 13, padding: '8px 12px' }}
          >
            Loading editor...
          </div>
        }
      >
        <Editor ref={ref} {...props} />
      </React.Suspense>
    );
  },
);
