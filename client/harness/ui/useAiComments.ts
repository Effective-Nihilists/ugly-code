// The session's open @ai comments, kept fresh while a view that shows them is open.
// Scans on mount, when `open` turns true, when a turn ends, on window focus, every 30 s
// while open, and after refresh(). One scan at a time; a request made during a scan
// runs once more right after it.
import React from 'react';
import type { AiScan } from '../../../shared/harness/aiCommentSchemas';
import type { AiCommentsApi } from './aiCommentsApi';

export const AI_SCAN_EVERY_MS = 30_000;

export function useAiComments(
  api: AiCommentsApi | null,
  o: { open: boolean; turnEnds: number },
): {
  scan: AiScan | null;
  loading: boolean;
  error: string | null;
  refresh(): void;
} {
  const [scan, setScan] = React.useState<AiScan | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const apiRef = React.useRef(api);
  apiRef.current = api;
  const alive = React.useRef(true);
  const inFlight = React.useRef(false);
  const again = React.useRef(false);

  React.useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const run = React.useCallback((): void => {
    const a = apiRef.current;
    if (a === null) return;
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    setLoading(true);
    a.scan()
      .then((s) => {
        if (!alive.current) return;
        setScan(s);
        setError(null);
      })
      .catch((e: unknown) => {
        if (alive.current) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        inFlight.current = false;
        if (!alive.current) return;
        setLoading(false);
        if (again.current) {
          again.current = false;
          run();
        }
      });
  }, []);

  // Mount, open turning true, a turn ending, or a new api (another session).
  const first = React.useRef(true);
  const lastEnds = React.useRef(o.turnEnds);
  React.useEffect(() => {
    // The first run is the mount scan; later runs while open, and on every turn end even
    // when closed (the outcome cards compare a sent round with the files after the turn).
    const turnEnded = o.turnEnds !== lastEnds.current;
    lastEnds.current = o.turnEnds;
    if (first.current || o.open || turnEnded) run();
    first.current = false;
  }, [run, api, o.open, o.turnEnds]);

  React.useEffect(() => {
    if (!o.open) return;
    const id = setInterval(run, AI_SCAN_EVERY_MS);
    const onFocus = (): void => {
      run();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(id);
      window.removeEventListener('focus', onFocus);
    };
  }, [o.open, run]);

  return { scan, loading, error, refresh: run };
}
