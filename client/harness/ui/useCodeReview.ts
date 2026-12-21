import React from 'react';
import { z } from 'zod';
import type { ReviewProject } from '../../../shared/harness/codeReview';
import { CommitInfoSchema } from '../../../shared/harness/schemas';
import type { reviewQuery, SessionReposInfo } from '../index/indexClient';
import type { CommitInfo } from '../git/commitLog';
import { filePatches, type FilePatch } from './sourceChanges';
import type { ChangesSource } from './sources';

export interface ReviewSource {
  query: typeof reviewQuery;
  changes: ChangesSource;
  computerId?: string;
}
export interface Revision extends CommitInfo {
  root: string;
}
export interface PatchList {
  root: string;
  files: FilePatch[];
  error?: string;
  truncated?: boolean;
}
export const message = (e: unknown) =>
  e instanceof Error ? e.message : String(e);
const savedSchema = z.array(CommitInfoSchema.extend({ root: z.string() }));
function savedCommits(key: string): Revision[] {
  try {
    return savedSchema.parse(JSON.parse(localStorage.getItem(key) ?? '[]'));
  } catch {
    return [];
  }
}

export function useCodeReview(
  cwd: string,
  sessionId: string,
  repos: SessionReposInfo | null,
  written: string[],
  active: boolean,
  refresh: number,
  { query, changes, computerId }: ReviewSource,
) {
  const [projects, setProjects] = React.useState<ReviewProject[] | null>(null);
  const [error, setError] = React.useState('');
  const [choices, setChoices] = React.useState<
    Record<string, string | undefined>
  >({});
  const [revision, setRevision] = React.useState<Revision | null>(null);
  const [full, setFull] = React.useState(false);
  const [limit, setLimit] = React.useState(40);
  const [logs, setLogs] = React.useState<Revision[]>([]);
  const [more, setMore] = React.useState(false);
  const [lists, setLists] = React.useState<PatchList[]>([]);
  const [loading, setLoading] = React.useState(false);
  const key =
    'ugly-code:commits:' + (computerId ? computerId + ':' : '') + sessionId;
  const [saved, setSaved] = React.useState(() => savedCommits(key));
  const remember = (row: Revision) => {
    const next = [row, ...saved];
    setSaved(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Storage disabled: retain the in-memory list. */
    }
  };
  // Repo status is fetched separately on the phone. Counts can change without
  // changing which checkouts need discovery or another round of diffs.
  const roots =
    repos === null
      ? []
      : repos.kind === 'single'
        ? [repos.root]
        : repos.repos.filter((r) => r.touched > 0).map((r) => r.root);
  const rootsKey = repos === null ? null : JSON.stringify(roots);
  const writtenKey = JSON.stringify(written);
  React.useEffect(() => {
    if (!active || repos === null) return;
    let live = true;
    setError('');
    void query({ kind: 'projects', cwd, sessionId, roots, written })
      .then((r) => {
        if (live) setProjects(r.projects);
      })
      .catch((e: unknown) => {
        if (live) setError(message(e));
      });
    return () => {
      live = false;
    };
  }, [cwd, sessionId, active, refresh, rootsKey, writtenKey, query]);
  const selected = React.useMemo(
    () =>
      projects?.map((p) => ({
        ...p,
        at: p.trees.find((t) => t.root === choices[p.root])?.root ?? p.active,
        relevant:
          p.commits.length > 0 ||
          p.trees.some((t) => roots.includes(t.root)) ||
          p.root !== p.active ||
          choices[p.root] !== undefined ||
          saved.some((s) => s.root === p.root),
      })) ?? [],
    [projects, choices, rootsKey, saved],
  );
  const targets = React.useMemo(
    () => selected.filter((p) => p.relevant),
    [selected],
  );
  const own = React.useMemo(
    () => [
      ...saved.filter((s) => selected.some((p) => p.root === s.root)),
      ...selected.flatMap((p) =>
        p.commits.map((c) => ({ ...c, root: p.root })),
      ),
    ],
    [saved, selected],
  );
  const history = React.useMemo(() => {
    const unique = new Map<string, Revision>();
    for (const c of full ? [...logs, ...own] : own)
      unique.set(c.root + ':' + c.sha, c);
    return [...unique.values()].sort(
      (a, b) => Date.parse(b.date) - Date.parse(a.date),
    );
  }, [own, full, logs]);
  React.useEffect(() => {
    if (!active || !full) return;
    let live = true;
    const cancelled = () => !live;
    void (async () => {
      const entries: Revision[] = [];
      let hasMore = false;
      for (const p of targets) {
        for (let skip = 0; skip < limit; skip += 40) {
          if (cancelled()) return;
          const r = await query({ kind: 'log', cwd: p.at, skip });
          entries.push(...r.commits.map((c) => ({ ...c, root: p.root })));
          if (!r.more) break;
          if (skip + 40 >= limit) hasMore = true;
        }
      }
      if (!cancelled()) {
        setLogs(entries);
        setMore(hasMore);
      }
    })().catch((e: unknown) => {
      if (live) setError(message(e));
    });
    return () => {
      live = false;
    };
  }, [active, targets, full, limit, query]);
  React.useEffect(() => {
    if (!active || projects === null) return;
    let live = true;
    setLoading(true);
    const paths = revision ? [revision.root] : targets.map((p) => p.at);
    void Promise.all(
      paths.map(async (root): Promise<PatchList> => {
        try {
          const r = await changes.diff(
            root,
            revision
              ? { kind: 'commit', sha: revision.sha }
              : { kind: 'uncommitted' },
          );
          return {
            root,
            files: filePatches(r.diff ?? ''),
            truncated: r.truncated,
          };
        } catch (e) {
          return { root, files: [], error: message(e) };
        }
      }),
    ).then((results) => {
      if (live) {
        setLists(results);
        setLoading(false);
      }
    });
    return () => {
      live = false;
    };
  }, [active, targets, revision, projects, changes]);
  return {
    projects,
    selected,
    clearPatches: () => {
      setLists([]);
    },
    history,
    full,
    setFull,
    more,
    loadMore: () => {
      setLimit((n) => n + 40);
    },
    revision,
    setRevision: (row: Revision | null) => {
      if (revision?.sha !== row?.sha || revision?.root !== row?.root)
        setLists([]);
      setRevision(row);
    },
    lists,
    loading,
    error,
    remember,
    choose: (root: string, at: string) => {
      setLists([]);
      setChoices((old) => ({ ...old, [root]: at }));
    },
  };
}
