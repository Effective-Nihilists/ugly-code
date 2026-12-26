// Assistant text with path-looking spans turned into FileLinks. Candidates come
// from the conservative matcher, are limited to the session cwd, and only become
// links once a stat confirms the file exists.
import React from 'react';
import {
  candidateMatches,
  confirmedMatches,
  resolveInCwd,
} from '../assets/linkable';
import { fileExists } from '../native/fileExists';
import { remoteLinks } from '../remote/remoteLinks';
import { FileLink, RemoteFileContext } from './FileLink';

export function LinkedText({
  text,
  cwd,
  epoch = 0,
}: {
  text: string;
  cwd: string;
  /** Bumps when negative stat results expire. */ epoch?: number;
}): React.ReactElement {
  const remote = React.useContext(RemoteFileContext);
  const matches = React.useMemo(
    () => (remote ? remoteLinks(text) : candidateMatches(text, cwd)),
    [text, cwd, remote],
  );
  const [ok, setOk] = React.useState<ReadonlySet<string>>(new Set());
  React.useEffect(() => {
    if (remote) return;
    let alive = true;
    void confirmedMatches(text, cwd, fileExists).then((found) => {
      if (alive) setOk(new Set(found.map((f) => f.abs)));
    });
    return () => {
      alive = false;
    };
  }, [text, cwd, epoch, remote]);

  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const m of matches) {
    if (!remote && !ok.has(resolveInCwd(m.path, cwd))) continue;
    if (m.start < at) continue;
    if (m.start > at) parts.push(text.slice(at, m.start));
    const label = text.slice(m.start, m.end);
    parts.push(
      remote && /^https?:/i.test(m.path) ? (
        <a key={m.start} href={m.path} className="h-md-link" data-id="md-link">
          {label}
        </a>
      ) : (
        <FileLink key={m.start} path={m.path} cwd={cwd} label={label} />
      ),
    );
    at = m.end;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}
