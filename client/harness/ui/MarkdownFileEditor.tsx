import React from 'react';
import { MarkdownEditor } from 'ugly-app/markdown/client';
import { useOpenFile } from './FileLink';
import { resolveMdRef } from './Markdown';
import { preserveImagePaths } from './markdownFileText';
import { useHarnessMode } from './theme';

// Front matter is metadata, not editable prose. Keep it verbatim until the
// user opens Raw. Switching views alone must never serialize the document.
export function MarkdownFileEditor({
  path,
  cwd,
  text,
  onChange,
  onSave,
}: {
  path: string;
  cwd: string;
  text: string;
  onChange: (next: string) => void;
  onSave: () => void;
}): React.ReactElement {
  const host = React.useRef<HTMLDivElement>(null);
  const [width, setWidth] = React.useState(0);
  const mode = useHarnessMode();
  const openFile = useOpenFile(cwd);
  const metadata =
    /^---[ \t]*\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(text)?.[0] ?? '';
  React.useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(() => {
      setWidth(el.clientWidth);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, []);
  return (
    <div
      ref={host}
      data-id="file-markdown-editor"
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        overflow: 'auto',
        fontSize: 15,
      }}
      onKeyDownCapture={(event) => {
        if (
          (event.metaKey || event.ctrlKey) &&
          event.key.toLowerCase() === 's' &&
          !event.altKey &&
          !event.shiftKey
        ) {
          event.preventDefault();
          event.stopPropagation();
          onSave();
        }
      }}
    >
      <MarkdownEditor
        editorMode="prose"
        value={text.slice(metadata.length)}
        onValueChanged={(next) => {
          onChange(
            metadata + preserveImagePaths(text.slice(metadata.length), next),
          );
        }}
        onLinkOpen={(href) => {
          const target = resolveMdRef(
            href,
            path.slice(0, path.lastIndexOf('/')),
          );
          if (target) openFile(target, false);
          else if (/^(?:https?:\/\/|mailto:)/i.test(href))
            window.open(href, '_blank', 'noopener,noreferrer');
        }}
        showToolbar
        menuAbove={false}
        limitedToolbar={false}
        width={width}
        fileId={null}
        isDark={mode === 'dark'}
      />
    </div>
  );
}
