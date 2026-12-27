// The repos a session works in, from the harness-index task. Looked up again when the
// set of written files changes or `refresh` bumps (opening Changes). Until the first
// answer it is null; when the lookup fails it falls back to cwd as the one repo, which
// is how the Changes tab behaved before folders of repos were understood.
import React from 'react';
import { findSessionRepos, type SessionReposInfo } from '../index/indexClient';

export function useSessionRepos(
  cwd: string,
  sessionId: string,
  paths: string[],
  refresh: number,
  enabled: boolean,
): SessionReposInfo | null {
  const [repos, setRepos] = React.useState<SessionReposInfo | null>(null);
  const key = React.useMemo(
    () => [...new Set(paths)].sort().join('\n'),
    [paths],
  );
  React.useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    findSessionRepos(cwd, key === '' ? [] : key.split('\n'), sessionId)
      .then((r) => {
        if (alive) setRepos(r);
      })
      .catch((e: unknown) => {
        console.warn('harness: finding session repos failed', e);
        if (alive) setRepos({ kind: 'single', root: cwd });
      });
    return () => {
      alive = false;
    };
  }, [cwd, sessionId, key, refresh, enabled]);
  return repos;
}
