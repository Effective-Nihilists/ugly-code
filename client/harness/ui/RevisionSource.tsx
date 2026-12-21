import React from 'react';
import type { CmEditorHandle } from '../../studio/components/CodeMirrorFileEditor';
import { reviewQuery } from '../index/indexClient';
import type { FileSource } from './sources';
import { LazyFileEditor } from './LazyFileEditor';
import { message, type Revision } from './useCodeReview';
import type { sourceChanges } from './sourceChanges';
import { v } from './theme';

export function revisionSource(
  { root, sha }: Revision,
  query = reviewQuery,
): FileSource {
  return {
    tree: async (dir) =>
      (
        await query({
          kind: 'tree',
          cwd: root,
          sha,
          path: dir.slice(root.length + 1),
        })
      ).entries,
    read: async (path) => ({
      kind: 'text',
      text: (
        await query({
          kind: 'blob',
          cwd: root,
          sha,
          path: path.slice(root.length + 1),
        })
      ).text,
      editable: false,
      mtime: 0,
    }),
  };
}

export function RevisionSource({
  revision,
  files,
  path,
  changes,
  line,
  nonce,
}: {
  revision: Revision;
  files: FileSource;
  path: string;
  changes: ReturnType<typeof sourceChanges>;
  line: number;
  nonce: number;
}): React.ReactElement {
  const [text, setText] = React.useState<string>();
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    let live = true;
    void files
      .read(path, revision.root)
      .then((r) => {
        if (live && r.kind === 'text') setText(r.text);
      })
      .catch((e: unknown) => {
        if (live) setError(message(e));
      });
    return () => {
      live = false;
    };
  }, [revision, path, files]);
  const ref = React.useCallback(
    (h: CmEditorHandle | null) => {
      if (h && line > 0)
        requestAnimationFrame(() => {
          h.revealLine(line);
        });
    },
    [line, nonce],
  );
  if (text === undefined)
    return (
      <div style={{ padding: 16, color: v('muted') }}>
        {error || 'Loading revision…'}
      </div>
    );
  return (
    <LazyFileEditor
      ref={ref}
      readOnly
      changes={changes}
      path={path}
      value={text}
      onChange={() => undefined}
      onSave={() => undefined}
    />
  );
}
