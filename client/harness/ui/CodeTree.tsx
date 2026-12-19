// "All files": a lazy directory tree rooted at the session cwd. It lists what FilePanel
// lists (same ignore list, folders first) but cannot be pointed anywhere else: it is rooted
// at the cwd and every folder it expands is checked by real path (files are checked again when opened).
import React from 'react';
import { Pressable } from 'ugly-app/client';
import { native } from 'ugly-app/native';
import { resolveInside } from '../native/containment';
import { MONO, v } from './theme';

const IGNORED = new Set([
  '.git',
  'node_modules',
  '.next',
  'dist',
  '.turbo',
  '.cache',
  '.DS_Store',
]);

interface Entry {
  name: string;
  path: string;
  isDir: boolean;
}

async function list(dir: string): Promise<Entry[]> {
  const ents = await native.fs.readdir(dir);
  return ents
    .filter((e) => !IGNORED.has(e.name))
    .map((e) => ({
      name: e.name,
      path: `${dir}/${e.name}`,
      isDir: e.isDirectory,
    }))
    .sort((a, b) =>
      a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1,
    );
}

export function CodeTree({
  root,
  selected,
  onPick,
}: {
  root: string;
  selected: string | null;
  onPick: (abs: string) => void;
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
    list(base)
      .then((ents) => {
        if (alive) setOpen({ [base]: ents });
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [base]);

  const toggle = async (dir: string): Promise<void> => {
    // A folder link that resolves outside the root is refused, not listed.
    if ((await resolveInside(dir, base)) === null) {
      setError('That folder leads outside this project.');
      return;
    }
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      return next;
    });
    if (open[dir] === undefined) {
      list(dir)
        .then((ents) => {
          setOpen((prev) => ({ ...prev, [dir]: ents }));
        })
        .catch((e: unknown) => {
          setError(e instanceof Error ? e.message : String(e));
        });
    }
  };

  const render = (dir: string, depth: number): React.ReactNode =>
    (open[dir] ?? []).map((e) => (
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
            fontFamily: MONO,
            fontSize: 12.5,
            background: selected === e.path ? v('accentSoft') : 'transparent',
            color: selected === e.path ? v('accent') : v('text'),
          }}
        >
          <span style={{ width: 10, color: v('muted') }}>
            {e.isDir ? (expanded.has(e.path) ? '▾' : '▸') : ''}
          </span>
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {e.name}
          </span>
        </Pressable>
        {e.isDir && expanded.has(e.path) && render(e.path, depth + 1)}
      </React.Fragment>
    ));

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
