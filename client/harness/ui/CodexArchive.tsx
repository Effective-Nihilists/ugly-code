import React from 'react';
import { Button, Modal } from 'ugly-app/client';
import type { ArchivePage } from '../../../shared/harness/codexArchive';
import { codexArchiveViaTask } from '../index/indexClient';
import { SANS, themeVars, useHarnessMode, v } from './theme';

export function CodexArchive({
  onClose,
  refresh,
}: {
  onClose: () => void;
  refresh: () => Promise<void>;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [items, setItems] = React.useState<ArchivePage>({
    rows: [],
    nextCursor: null,
  });
  const [busy, setBusy] = React.useState(true);
  const [error, setError] = React.useState('');
  const load = React.useCallback(async (cursor?: string) => {
    setBusy(true);
    setError('');
    try {
      const page = await codexArchiveViaTask({ kind: 'list', cursor });
      setItems((prev) => ({
        rows: cursor ? [...prev.rows, ...page.rows] : page.rows,
        nextCursor: page.nextCursor,
      }));
    } catch {
      setError('Could not load the archive. Check that Codex is installed.');
    } finally {
      setBusy(false);
    }
  }, []);
  React.useEffect(() => {
    void load();
  }, [load]);
  const restore = async (id: string) => {
    setBusy(true);
    setError('');
    try {
      await codexArchiveViaTask({ kind: 'restore', id });
      setItems((prev) => ({
        ...prev,
        rows: prev.rows.filter((r) => r.id !== id),
      }));
      await refresh();
    } catch {
      setError('Could not confirm the restore. Refresh to check the archive.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      width={520}
      title="Archived Codex sessions"
      onClose={onClose}
      data-id="codex-archive"
    >
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          maxHeight: '60dvh',
          overflowY: 'auto',
        }}
        aria-busy={busy}
      >
        {error && (
          <div role="alert">
            {error}{' '}
            <Button
              data-id="archive-refresh"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                void load();
              }}
            >
              Refresh
            </Button>
          </div>
        )}
        {items.rows.map((row) => (
          <div
            key={row.id}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              borderBottom: '1px solid ' + v('line'),
              padding: '12px 0',
            }}
          >
            <div style={{ flex: 1, overflowWrap: 'anywhere' }}>
              <b>{row.title}</b>
              <div style={{ color: v('muted'), fontSize: 13 }}>{row.cwd}</div>
            </div>
            <Button
              variant="secondary"
              data-id={'archive-restore-' + row.id}
              disabled={busy}
              onClick={() => {
                void restore(row.id);
              }}
            >
              Restore
            </Button>
          </div>
        ))}
        {!items.rows.length && !error && !items.nextCursor && (
          <p role="status">
            {busy ? 'Loading…' : 'No archived sessions available to restore.'}
          </p>
        )}
        {items.nextCursor && (
          <Button
            data-id="archive-next"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              void load(items.nextCursor ?? undefined);
            }}
          >
            Load more
          </Button>
        )}
      </div>
    </Modal>
  );
}
