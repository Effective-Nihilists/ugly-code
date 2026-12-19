// Assistant text with path-looking spans turned into FileLinks. Candidates come
// from the conservative matcher and only become links once a stat confirms the file
// exists. Paths outside the repo are never linked from prose (only tool-call paths
// may point outside).
import React from 'react';
import { findPaths } from '../assets/pathMatch';
import { isInside } from '../assets/sessionAssets';
import { fileExists } from '../native/fileExists';
import { FileLink, resolvePath } from './FileLink';

export function LinkedText({ text, cwd }: { text: string; cwd: string }): React.ReactElement {
  const matches = React.useMemo(
    () => findPaths(text).filter((m) => isInside(resolvePath(m.path, cwd), cwd)),
    [text, cwd],
  );
  const [ok, setOk] = React.useState<ReadonlySet<string>>(new Set());
  React.useEffect(() => {
    let alive = true;
    void Promise.all(
      matches.map(async (m) => {
        const abs = resolvePath(m.path, cwd);
        return (await fileExists(abs)) ? abs : null;
      }),
    ).then((found) => {
      if (alive) setOk(new Set(found.filter((f): f is string => f !== null)));
    });
    return () => {
      alive = false;
    };
  }, [matches, cwd]);

  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const m of matches) {
    if (!ok.has(resolvePath(m.path, cwd))) continue;
    if (m.start < at) continue;
    if (m.start > at) parts.push(text.slice(at, m.start));
    parts.push(<FileLink key={`${m.start}`} path={m.path} cwd={cwd} />);
    at = m.end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}
