// The assets list for a session: tool-call paths plus git porcelain. Porcelain is
// refreshed when a turn ends and when the page becomes visible, never on a timer.
import React from 'react';
import type { ChatItem } from '../../../shared/harness/types';
import { collectAssets, normalize, type Asset } from '../assets/sessionAssets';
import { repoStatus, type RepoStatus } from '../native/gitPorcelain';

export function useSessionAssets(items: ChatItem[] | undefined, cwd: string): Asset[] {
  const [status, setStatus] = React.useState<RepoStatus>({ root: cwd, porcelain: '' });
  const turnEnds = (items ?? []).reduce((n, i) => (i.kind === 'turnEnd' ? n + 1 : n), 0);

  React.useEffect(() => {
    let alive = true;
    const refresh = (): void => {
      void repoStatus(cwd).then((s) => {
        if (alive) setStatus((prev) => (prev.root === s.root && prev.porcelain === s.porcelain ? prev : s));
      });
    };
    refresh();
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [cwd, turnEnds]);

  // Tool paths may be relative to the session cwd; collectAssets wants them absolute.
  const absolute = React.useMemo(
    () =>
      (items ?? []).map((it) =>
        it.kind === 'tool' || it.kind === 'turnEnd'
          ? { ...it, paths: it.paths.map((p) => (p.startsWith('/') ? p : normalize(`${cwd}/${p}`))) }
          : it,
      ),
    [items, cwd],
  );
  return React.useMemo(() => collectAssets(absolute, status.porcelain, status.root), [absolute, status]);
}
