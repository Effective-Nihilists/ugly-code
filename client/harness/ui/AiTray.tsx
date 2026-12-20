// The @ai tray: a small pill bottom right with the open comment count, and an anchored
// panel listing them by repo and file. Open, edit and remove act on the file; the one
// primary action opens the send sheet. Nothing here sends anything.
import React from 'react';
import { Button, Pressable, ScrollView } from 'ugly-app/client';
import {
  originLabel,
  type AiComment,
  type AiScan,
} from '../../../shared/harness/aiCommentSchemas';
import type { ChatItem } from '../../../shared/harness/types';
import type { AiCommentsApi } from './aiCommentsApi';
import { AiCommentInput } from './AiCommentInput';
import {
  captureTarget,
  commentKey,
  outcomeFor,
  type AiEditTarget,
} from './aiSendModel';
import { MONO, SANS, v } from './theme';

function group(comments: AiComment[]): [string, [string, AiComment[]][]][] {
  const repos = new Map<string, Map<string, AiComment[]>>();
  for (const c of comments) {
    const files = repos.get(c.repo) ?? new Map<string, AiComment[]>();
    const list = files.get(c.relPath) ?? [];
    list.push(c);
    files.set(c.relPath, list);
    repos.set(c.repo, files);
  }
  return [...repos].map(([r, f]) => [r, [...f]]);
}

function RowAction({
  'data-id': id,
  label,
  disabled,
  onPress,
}: {
  'disabled': boolean;
  'data-id': string;
  'label': string;
  'onPress': () => void;
}): React.ReactElement {
  return (
    <Pressable
      data-id={id}
      aria-label={label}
      onPress={onPress}
      disabled={disabled}
      style={{ fontSize: 12.5, color: v('accent'), padding: '2px 6px' }}
    >
      {label}
    </Pressable>
  );
}

export function AiTray({
  scan,
  scanError = null,
  api,
  items,
  cwd,
  open,
  onToggle,
  onOpenFile,
  onSend,
  onChanged,
}: {
  scan: AiScan | null;
  /** The last scan threw (the task is down): with no comments the pill shows "@ai ?". */
  scanError?: string | null;
  api: AiCommentsApi;
  items: ChatItem[];
  cwd: string;
  open: boolean;
  onToggle: () => void;
  onOpenFile: (absPath: string, line: number) => void;
  onSend: () => void;
  /** After an edit or remove: rescan. */
  onChanged: () => void;
}): React.ReactElement | null {
  const [editing, setEditing] = React.useState<{
    key: string;
    target: AiEditTarget;
  } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<{
    key: string;
    text: string;
  } | null>(null);
  const comments = scan?.comments ?? [];
  const now = Date.now();
  const grouped = React.useMemo(() => group(comments), [scan]);
  // A scan that failed outright (no comments, errors) is not "nothing to show": say so, quietly.
  const failure =
    comments.length > 0
      ? null
      : (scanError ??
        (scan !== null && scan.errors.length > 0
          ? scan.errors.join('\n')
          : null));
  if (comments.length === 0 && failure === null) return null;
  const note =
    scan?.truncated === true
      ? 'Showing the first 500 @ai comments'
      : scan?.timedOut === true
        ? 'The scan took too long; some comments may be missing'
        : null;

  const fail = (key: string, r: { ok: boolean; error?: string }): boolean => {
    if (r.ok) return false;
    setError({ key, text: r.error ?? 'Could not change the file.' });
    return true;
  };
  const run = async (
    key: string,
    f: () => ReturnType<AiCommentsApi['edit']>,
  ): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const r = await f();
      if (!r.ok) {
        fail(key, r);
        return false;
      }
      onChanged();
      return true;
    } catch (e) {
      setError({ key, text: e instanceof Error ? e.message : String(e) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-id="ai-tray-bar"
      style={{
        flex: 'none',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        gap: 6,
        padding: '4px 16px',
        fontFamily: SANS,
      }}
    >
      {open && (
        <div
          data-id="ai-tray"
          role="dialog"
          aria-label="@ai comments"
          style={{
            order: 2,
            alignSelf: 'stretch',
            boxSizing: 'border-box',
            maxHeight: '40vh',
            display: 'flex',
            flexDirection: 'column',
            background: v('surface'),
            border: `1px solid ${v('line')}`,
            borderRadius: 14,
            boxShadow: 'var(--h-shadow)',
            color: v('text'),
          }}
        >
          {failure !== null && (
            <div
              data-id="ai-tray-error"
              style={{
                padding: '10px 12px',
                fontSize: 12.5,
                color: v('muted'),
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
              }}
            >
              {`Could not look for @ai comments: ${failure}`}
            </div>
          )}
          {note !== null && (
            <div
              data-id="ai-tray-note"
              style={{ padding: '8px 12px 0', fontSize: 12, color: v('muted') }}
            >
              {note}
            </div>
          )}
          {failure === null && (
            <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
              <ScrollView data-id="ai-tray-list">
                {grouped.map(([repo, files]) => (
                  <div key={repo} style={{ padding: '8px 12px' }}>
                    {grouped.length > 1 && (
                      <div style={{ fontSize: 12, color: v('muted') }}>
                        {repo}
                      </div>
                    )}
                    {files.map(([rel, list]) => (
                      <div key={rel}>
                        {list.map((c) => {
                          const id = `${c.relPath}:${c.line}`;
                          const k = commentKey(c);
                          const outcome = outcomeFor(c, items, cwd);
                          return (
                            <div
                              key={k}
                              data-id={`ai-row-${id}`}
                              style={{
                                padding: '8px 0',
                                borderTop: `1px solid ${v('line')}`,
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 2,
                              }}
                            >
                              <span
                                style={{ fontFamily: MONO, fontSize: 12.5 }}
                              >
                                {id}
                              </span>
                              <span
                                style={{
                                  fontSize: 13.5,
                                  lineHeight: 1.4,
                                  wordBreak: 'break-word',
                                }}
                              >
                                {c.body}
                              </span>
                              <span style={{ fontSize: 12, color: v('muted') }}>
                                {originLabel(c, now)}
                              </span>
                              {outcome !== null && (
                                <span
                                  data-id={`ai-row-outcome-${id}`}
                                  style={{ fontSize: 12.5, color: v('accent') }}
                                >
                                  {outcome}
                                </span>
                              )}
                              {error?.key === k && (
                                <span
                                  data-id={`ai-row-error-${id}`}
                                  style={{ fontSize: 12.5, color: v('muted') }}
                                >
                                  {error.text}
                                </span>
                              )}
                              {editing?.key === k ? (
                                <div
                                  style={{
                                    position: 'relative',
                                    minHeight: 120,
                                  }}
                                >
                                  <AiCommentInput
                                    anchorTop={4}
                                    anchorLeft={0}
                                    askOpener={false}
                                    initial={editing.target.body}
                                    busy={busy}
                                    onCancel={() => {
                                      setEditing(null);
                                    }}
                                    onSubmit={(text) => {
                                      void run(k, () =>
                                        api.edit({
                                          path: editing.target.absPath,
                                          line: editing.target.line,
                                          rawLines: editing.target.rawLines,
                                          text,
                                        }),
                                      ).then((ok) => {
                                        if (ok) setEditing(null);
                                      });
                                    }}
                                  />
                                </div>
                              ) : (
                                <div style={{ display: 'flex', gap: 4 }}>
                                  <RowAction
                                    data-id={`ai-row-open-${id}`}
                                    disabled={busy}
                                    label="Open"
                                    onPress={() => {
                                      onOpenFile(c.absPath, c.line);
                                    }}
                                  />
                                  {/* A phone comment cut to fit a frame, or one with code before it (maybe in a
                                    string) or in a file that cannot hold comments, is edited in the file. */}
                                  {c.clipped !== true && c.noEdit !== true && (
                                    <>
                                      <RowAction
                                        data-id={`ai-row-edit-${id}`}
                                        disabled={busy}
                                        label="Edit"
                                        onPress={() => {
                                          setError(null);
                                          setEditing({
                                            key: k,
                                            target: captureTarget(c),
                                          });
                                        }}
                                      />
                                      <RowAction
                                        data-id={`ai-row-remove-${id}`}
                                        disabled={busy}
                                        label="Remove"
                                        onPress={() => {
                                          void run(k, () =>
                                            api.remove({
                                              path: c.absPath,
                                              line: c.line,
                                              rawLines: c.rawLines,
                                            }),
                                          );
                                        }}
                                      />
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                ))}
              </ScrollView>
            </div>
          )}
          {failure === null && (
            <div
              style={{
                padding: 10,
                display: 'flex',
                justifyContent: 'flex-end',
                borderTop: `1px solid ${v('line')}`,
              }}
            >
              <Button
                data-id="ai-send"
                aria-label="Send to Claude"
                variant="primary"
                onClick={onSend}
              >
                Send to Claude
              </Button>
            </div>
          )}
        </div>
      )}
      <Pressable
        data-id="ai-tray-pill"
        aria-label={
          failure !== null
            ? '@ai comments could not be scanned'
            : `${comments.length} @ai comments`
        }
        aria-expanded={open}
        onPress={onToggle}
        style={{
          padding: '4px 12px',
          borderRadius: 999,
          fontSize: 13,
          background: v('raised'),
          border: `1px solid ${v('line')}`,
          color: failure !== null ? v('muted') : v('text'),
          boxShadow: 'var(--h-shadow)',
        }}
      >
        {failure !== null ? '@ai ?' : `${comments.length} @ai`}
      </Pressable>
    </div>
  );
}
