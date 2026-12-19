// New-session popup: pick a repo, then Home navigates to the session page,
// which opens the proxy (Home never calls openProxy itself).
import React from 'react';
import { Button, Input, Modal } from 'ugly-app/client';
import { detectClaudeCli } from '../../studio/agent/claudeCliDetect';
import { GitRepoSelector, REPO_PARAM, useQueryParam } from '../../studio/panels/GitRepoSelector';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

export interface NewSessionPopupProps {
  /** Folder scanned for git repos (parent of the user's known session cwds). */
  root: string | null;
  onStart: (cwd: string) => void;
  onClose: () => void;
}

export function NewSessionPopup({ root, onStart, onClose }: NewSessionPopupProps): React.ReactElement {
  const mode = useHarnessMode();
  const [claude, setClaude] = React.useState<string | null | undefined>(undefined);
  const [repo] = useQueryParam(REPO_PARAM);
  const [typed, setTyped] = React.useState('');

  React.useEffect(() => {
    let alive = true;
    void detectClaudeCli(root)
      .then((p) => {
        if (alive) setClaude(p);
      })
      .catch(() => {
        if (alive) setClaude(null);
      });
    return () => {
      alive = false;
    };
  }, [root]);

  const cwd = typed.trim() !== '' ? typed.trim() : repo;

  return (
    <Modal title="New session" onClose={onClose} width={440} data-id="new-session-popup">
      <div style={{ ...themeVars(mode), fontFamily: SANS, color: v('text'), display: 'flex', flexDirection: 'column', gap: 14 }}>
        {claude === undefined && <span style={{ color: v('muted') }}>Looking for Claude Code...</span>}
        {claude === null && (
          <div data-id="new-session-no-claude" style={{ color: v('del'), lineHeight: 1.45 }}>
            Claude Code was not found on this computer. Install it from claude.com/claude-code, then reopen this window.
          </div>
        )}
        {claude != null && (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 13, color: v('muted') }}>Repo</span>
              {root !== null ? (
                <GitRepoSelector projectPath={root} />
              ) : (
                <span style={{ fontSize: 13, color: v('muted') }}>No repos found yet. Paste a folder path below.</span>
              )}
            </div>
            <Input
              data-id="new-session-path"
              placeholder="Or paste a folder path"
              value={typed}
              onChange={setTyped}
            />
            {cwd !== null && cwd !== '' && (
              <span style={{ fontFamily: MONO, fontSize: 12, color: v('muted'), wordBreak: 'break-all' }}>{cwd}</span>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <Button data-id="new-session-cancel" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
              <Button
                data-id="new-session-start"
                variant="primary"
                style={{ background: v('accent'), color: v('accentText') }}
                disabled={cwd === null || cwd === ''}
                onClick={() => {
                  if (cwd !== null && cwd !== '') onStart(cwd);
                }}
              >
                Start
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
