// "All files": a lazy directory tree rooted at the session cwd. It lists what FilePanel
// lists (same ignore list, folders first) but cannot be pointed anywhere else: it is rooted
// at the cwd and every folder it expands is checked by real path (files are checked again when opened).
import React from 'react';
import { Pressable } from 'ugly-app/client';
import type { TreeEntry } from '../native/listTree';
import { AiCountChip } from './AiCountChip';
import { localFileSource, type FileSource } from './sources';
import {
  FileCode,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  type LucideIcon,
} from 'lucide-react';
import { SANS, v } from './theme';

type Entry = TreeEntry;

function entryIcon(entry: Entry, expanded: boolean): LucideIcon {
  if (entry.isDir) return expanded ? FolderOpen : Folder;
  if (/\.(png|jpe?g|svg|gif|webp|avif|ico|bmp)$/i.test(entry.name))
    return FileImage;
  if (
    /\.([cm]?[jt]sx?|json|css|scss|html?|py|go|rs|c|cpp|h|java|swift|sh|rb|sql)$/i.test(
      entry.name,
    )
  )
    return FileCode;
  return FileText;
}

export function CodeTree({
  root,
  selected,
  onPick,
  aiCounts,
  files = localFileSource,
}: {
  root: string;
  selected: string | null;
  onPick: (abs: string) => void;
  /** Open @ai comments per absolute file path. */
  aiCounts?: ReadonlyMap<string, number>;
  /** Where folder listings come from; defaults to this computer. */
  files?: FileSource;
}): React.ReactElement {
  const base = root.replace(/\/+$/, '');
  const [open, setOpen] = React.useState<Record<string, Entry[] | undefined>>(
    {},
  );
  const [expanded, setExpanded] = React.useState<Set<string>>(new Set());
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let alive = true;
    setOpen({});
    setExpanded(new Set());
    setError(null);
    files
      .tree(base)
      .then((ents) => {
        if (alive) setOpen({ [base]: ents });
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [base, files]);

  const toggle = async (dir: string): Promise<void> => {
    // The source refuses a folder that resolves outside the root; it stays closed.
    if (open[dir] === undefined) {
      try {
        const ents = await files.tree(dir, base);
        setOpen((prev) => ({ ...prev, [dir]: ents }));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        return;
      }
    }
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      return next;
    });
  };

  const render = (dir: string, depth: number): React.ReactNode =>
    (open[dir] ?? []).map((e) => {
      const Icon = entryIcon(e, expanded.has(e.path));
      return (
        <React.Fragment key={e.path}>
          <Pressable
            data-id={
              e.isDir ? `code-tree-dir-${e.path}` : `code-tree-file-${e.path}`
            }
            aria-label={
              e.isDir
                ? `${expanded.has(e.path) ? 'Collapse' : 'Expand'} ${e.name}`
                : `Open ${e.name}`
            }
            onPress={() => {
              if (e.isDir) void toggle(e.path);
              else onPick(e.path);
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              minHeight: 30,
              paddingLeft: 10 + depth * 14,
              paddingRight: 10,
              fontFamily: SANS,
              fontSize: 13.5,
              background: selected === e.path ? v('accentSoft') : 'transparent',
              color: selected === e.path ? v('accent') : v('text'),
            }}
          >
            <span style={{ flexShrink: 0, width: 10, color: v('muted') }}>
              {e.isDir ? (expanded.has(e.path) ? '▾' : '▸') : ''}
            </span>
            <Icon
              aria-hidden="true"
              size={16}
              strokeWidth={1.7}
              style={{
                flexShrink: 0,
                color: selected === e.path ? 'inherit' : v('muted'),
              }}
            />
            <span
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {e.name}
            </span>
            {!e.isDir && (aiCounts?.get(e.path) ?? 0) > 0 && (
              <AiCountChip
                path={
                  e.path.startsWith(`${base}/`)
                    ? e.path.slice(base.length + 1)
                    : e.path
                }
                n={aiCounts?.get(e.path) ?? 0}
              />
            )}
          </Pressable>
          {e.isDir && expanded.has(e.path) && render(e.path, depth + 1)}
        </React.Fragment>
      );
    });

  return (
    <div data-id="code-tree">
      {error !== null && (
        <div
          data-id="code-tree-error"
          style={{ padding: 10, color: v('del'), fontSize: 12.5 }}
        >
          {error}
        </div>
      )}
      {render(base, 0)}
    </div>
  );
}
