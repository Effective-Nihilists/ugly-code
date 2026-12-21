// The code editor, loaded the first time a file shows. CodeMirror and its grammars live
// in their own chunk, so the session page does not carry them. A failed load (a deploy
// renamed the chunk, the network dropped) shows a line with Retry instead of taking the
// whole page down.
import React from 'react';
import { Button } from 'ugly-app/client';
import type {
  CmEditorHandle,
  CmEditorProps,
} from '../../studio/components/CodeMirrorFileEditor';
import { useHarnessMode, v } from './theme';

type EditorComponent = React.ComponentType<
  CmEditorProps & React.RefAttributes<CmEditorHandle>
>;
export type EditorLoader = () => Promise<{ default: EditorComponent }>;

const loadEditor: EditorLoader = () =>
  import('../../studio/components/CodeMirrorFileEditor').then((m) => ({
    default: m.CodeMirrorFileEditor,
  }));

const muted: React.CSSProperties = {
  color: v('muted'),
  fontSize: 13,
  padding: '8px 12px',
};

/** Builds the lazy editor around `load`. Exported so tests can pass a loader that fails. */
export function makeLazyFileEditor(
  load: EditorLoader,
): React.ForwardRefExoticComponent<
  CmEditorProps & React.RefAttributes<CmEditorHandle>
> {
  // React.lazy keeps a rejected import forever; Retry swaps in a fresh one.
  let Editor = React.lazy(load);

  class LoadBoundary extends React.Component<
    // A render function, so a Retry renders the fresh lazy component, not the old element.
    { children: () => React.ReactNode },
    { failed: boolean }
  > {
    override state = { failed: false };

    static getDerivedStateFromError(): { failed: boolean } {
      return { failed: true };
    }

    override componentDidCatch(error: unknown): void {
      console.error('Could not load the editor', error);
    }

    retry = (): void => {
      Editor = React.lazy(load);
      this.setState({ failed: false });
    };

    override render(): React.ReactNode {
      if (!this.state.failed) return this.props.children();
      return (
        <div
          data-id="code-editor-error"
          style={{ ...muted, display: 'flex', alignItems: 'center', gap: 8 }}
        >
          Could not load the editor.
          <Button
            data-id="code-editor-retry"
            aria-label="Load the editor again"
            variant="ghost"
            onClick={this.retry}
          >
            Retry
          </Button>
        </div>
      );
    }
  }

  return React.forwardRef<CmEditorHandle, CmEditorProps>(
    function LazyFileEditor(props, ref) {
      const mode = useHarnessMode();
      return (
        <LoadBoundary>
          {() => (
            <React.Suspense
              fallback={
                <div data-id="code-editor-loading" style={muted}>
                  Loading editor...
                </div>
              }
            >
              <Editor ref={ref} {...props} appearance={mode} />
            </React.Suspense>
          )}
        </LoadBoundary>
      );
    },
  );
}

export const LazyFileEditor = makeLazyFileEditor(loadEditor);
