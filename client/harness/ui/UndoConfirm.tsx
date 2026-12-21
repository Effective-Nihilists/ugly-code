// Confirm before reverting a turn's files (opened with useRouter().openPopup). Lists
// exactly the files undo will touch; nothing else in the repo changes.
import React from 'react';
import { Button, Modal, ScrollView } from 'ugly-app/client';
import { harnessLabel } from '../../../shared/harness/harnessRoute';
import type {
  HarnessKind,
  SkippedPath,
  UndoPreview,
} from '../../../shared/harness/types';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

const SKIP_WHY: Record<SkippedPath['reason'], string> = {
  'nested-repo': 'a nested repository',
  'directory-in-the-way': 'a folder with files in it stands there now',
  'file-in-the-way': 'a file stands where its folder goes',
  'symlink-in-path': 'it is reached through a symlinked folder',
};

/** One plain line per path undo leaves alone. */
export function skipLine(s: SkippedPath): string {
  return `${s.path}: ${SKIP_WHY[s.reason]}`;
}

/** One plain line per file for the confirm list. */
export function undoLine(
  f: UndoPreview['files'][number],
  turn: number,
  harness: HarnessKind = 'claude',
): string {
  const what =
    f.action === 'restore'
      ? 'put back to before this turn'
      : f.byTurn
        ? `removed (${harnessLabel(harness)} created it in this turn)`
        : `removed (added since turn ${turn})`;
  return f.changedLater
    ? `${what}; it changed again after the turn, and that change is replaced too`
    : what;
}

export function UndoConfirm({
  turn,
  harness = 'claude',
  loadPreview,
  onCancel,
  onConfirm,
}: {
  turn: number;
  /** The session's agent; absent: Claude. */
  harness?: HarnessKind;
  loadPreview: () => Promise<UndoPreview>;
  onCancel: () => void;
  onConfirm: () => Promise<string | null>;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [preview, setPreview] = React.useState<UndoPreview | null>(null);

  React.useEffect(() => {
    let alive = true;
    loadPreview()
      .then((p) => {
        if (alive) setPreview(p);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [loadPreview]);

  const files = preview?.files ?? [];
  const nothing = preview !== null && files.length === 0;
  return (
    <Modal
      title={`Undo turn ${turn}?`}
      onClose={onCancel}
      width={520}
      data-id="undo-turn-modal"
    >
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        <div style={{ lineHeight: 1.45 }}>
          {nothing
            ? 'This turn did not change any files, so there is nothing to undo.'
            : `Only the files this turn changed go back to how they were before it. Every other file stays as it is. The conversation stays, and ${harnessLabel(harness)} is told about the revert.`}
        </div>
        {preview === null && error === null && (
          <div style={{ color: v('muted'), fontSize: 13.5 }}>
            Checking which files this turn changed...
          </div>
        )}
        {files.length > 0 && (
          <div
            style={{
              height: Math.min(260, 26 + files.length * 46),
              display: 'flex',
              flexDirection: 'column',
              border: `1px solid ${v('line')}`,
              borderRadius: 12,
            }}
          >
            <ScrollView data-id="undo-turn-files">
              {files.map((f) => (
                <div
                  key={f.path}
                  data-id={`undo-file-${f.path}`}
                  style={{
                    padding: '6px 12px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  <span
                    style={{
                      fontFamily: MONO,
                      fontSize: 12.5,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {f.path}
                  </span>
                  <span style={{ fontSize: 12.5, color: v('muted') }}>
                    {undoLine(f, turn, harness)}
                  </span>
                </div>
              ))}
            </ScrollView>
          </div>
        )}
        {preview !== null && preview.skipped.length > 0 && (
          <div
            data-id="undo-turn-skipped"
            style={{ fontSize: 13, color: v('muted') }}
          >
            <div>Left alone, not changed or removed:</div>
            {preview.skipped.map((s) => (
              <div
                key={s.path}
                style={{
                  fontFamily: MONO,
                  fontSize: 12.5,
                  overflowWrap: 'anywhere',
                }}
              >
                {skipLine(s)}
              </div>
            ))}
          </div>
        )}
        {files.length > 0 && (
          <div style={{ fontSize: 13, color: v('muted'), lineHeight: 1.4 }}>
            The current version of these files is saved first. To get it back,
            use "Restore what Undo replaced" in the session menu.
          </div>
        )}
        {error !== null && (
          <div
            data-id="undo-turn-error"
            style={{ color: v('del'), fontSize: 13.5, lineHeight: 1.4 }}
          >
            {error}
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button data-id="undo-turn-cancel" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            data-id="undo-turn-confirm"
            variant="error"
            disabled={busy || preview === null || nothing}
            onClick={() => {
              setBusy(true);
              void onConfirm().then((err) => {
                setBusy(false);
                setError(err);
              });
            }}
          >
            {files.length > 0
              ? `Undo ${files.length} ${files.length === 1 ? 'file' : 'files'}`
              : 'Undo'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
