import { Markdown } from '../ui/Markdown';
import { previewBytes } from './previewBytes';
import { isInside } from '../../../shared/harness/paths';
import { isHtmlPath } from '../ui/fileViewMode';
import { HtmlPreview } from '../ui/HtmlPreview';
import { GlassTabs } from '../ui/GlassTabs';
// A read-only file on the phone: numbered monospace lines, the @ai comments highlighted,
// scrolled to the line the tray or a chat card pointed at. A long press (500 ms) on a line
// offers "Add @ai comment"; the write is the host's narrow insert, never an editor.
import React from 'react';
import { Button, ScrollView } from 'ugly-app/client';
import type { AiOpener } from '../../../shared/harness/aiComments';
import type { AiScan } from '../../../shared/harness/aiCommentSchemas';
import type { AiCommentsApi } from '../ui/aiCommentsApi';
import { AiCommentInput } from '../ui/AiCommentInput';
import { selectionPrompt } from '../ui/askAboutSelection';
import { MONO, v } from '../ui/theme';

export const LONG_PRESS_MS = 500;
/** A finger that moves this far is scrolling, not pressing. */
const MOVE_SLOP_PX = 10;
const ASK_STYLE = 'How do comments start in this file?';

type Load =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; text: string; lines: string[]; truncated: boolean };

/** `\r?\n` lines; a final newline does not make an extra empty line. */
export function fileLines(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function PhoneFileView(p: {
  api: AiCommentsApi;
  preview?: boolean;
  hash?: string;
  column?: number;
  computerId?: string;
  sessionId?: string;
  path: string;
  line?: number;
  scan: AiScan | null;
  onClose(): void;
  onChanged(): void;
  /** The folder, to show paths the way the message does (optional). */
  cwd?: string;
  /** An insert the file cannot take: put this question about the line in the composer. */
  onAskInChat?(text: string): void;
}): React.ReactElement {
  const [load, setLoad] = React.useState<Load>({ kind: 'loading' });
  const [view, setView] = React.useState<'source' | 'preview'>('source');
  const markdown = /\.(?:md|markdown|mdx)$/i.test(p.path);
  const outside = !!p.cwd && !isInside(p.path, p.cwd);
  const readAsset = React.useCallback(
    async (path: string) => {
      if (p.computerId && p.sessionId) {
        try {
          return (
            await previewBytes(
              p.computerId,
              p.sessionId,
              path,
              undefined,
              2 * 1024 * 1024,
            )
          ).bytes;
        } catch {
          return null;
        }
      }
      if (!/\.(css|js|mjs|svg)$/i.test(path)) return null;
      const result = await p.api.readFile(path);
      return result.ok && !result.truncated
        ? new TextEncoder().encode(result.text)
        : null;
    },
    [p.api, p.computerId, p.sessionId],
  );
  const [reload, setReload] = React.useState(0);
  const [picked, setPicked] = React.useState<number | null>(null);
  const [composing, setComposing] = React.useState<number | null>(null);
  const [askOpener, setAskOpener] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [canAsk, setCanAsk] = React.useState(false);
  /** What the user typed when the host answered "Ask in chat": it goes into the prompt. */
  const [askText, setAskText] = React.useState('');
  const lineRefs = React.useRef(new Map<number, HTMLDivElement>());
  const press = React.useRef<{
    timer: ReturnType<typeof setTimeout>;
    x: number;
    y: number;
  } | null>(null);
  const scrolledFor = React.useRef(0);

  React.useEffect(() => {
    let alive = true;
    const ctrl = new AbortController();
    const read = async (): ReturnType<AiCommentsApi['readFile']> => {
      const first = outside ? null : await p.api.readFile(p.path);
      if (first && (!first.ok || !first.truncated)) return first;
      if (!p.computerId || !p.sessionId)
        return first ?? { ok: false, error: 'File unavailable.' };
      try {
        const { bytes, mtime } = await previewBytes(
          p.computerId,
          p.sessionId,
          p.path,
          ctrl.signal,
          2 * 1024 * 1024,
        );
        if (bytes.includes(0))
          return { ok: false, error: 'This is a binary file.' };
        return { ok: true, text: new TextDecoder().decode(bytes), mtime };
      } catch (e) {
        if (first) return first;
        throw e;
      }
    };
    void read()
      .then((r) => {
        if (!alive) return;
        setView(
          p.preview && r.ok && !r.truncated && (markdown || isHtmlPath(p.path))
            ? 'preview'
            : 'source',
        );
        setLoad(
          r.ok
            ? {
                kind: 'ready',
                text: r.text,
                lines: fileLines(r.text),
                truncated: r.truncated === true,
              }
            : { kind: 'error', message: r.error },
        );
      })
      .catch((e: unknown) => {
        if (alive)
          setLoad({
            kind: 'error',
            message: e instanceof Error ? e.message : String(e),
          });
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [
    p.api,
    p.path,
    reload,
    p.computerId,
    p.sessionId,
    outside,
    markdown,
    p.preview,
  ]);

  // Scroll to the requested line once per load of the file.
  React.useEffect(() => {
    if (load.kind !== 'ready' || p.line === undefined) return;
    if (scrolledFor.current === reload + 1) return;
    scrolledFor.current = reload + 1;
    lineRefs.current.get(p.line)?.scrollIntoView({ block: 'center' });
  }, [load, p.line, reload]);

  React.useEffect(
    () => () => {
      if (press.current !== null) clearTimeout(press.current.timer);
    },
    [],
  );

  const marked = React.useMemo(() => {
    const s = new Set<number>();
    for (const c of p.scan?.comments ?? [])
      if (c.absPath === p.path)
        for (let n = c.line; n <= Math.max(c.line, c.endLine); n++) s.add(n);
    return s;
  }, [p.scan, p.path]);

  const lines = load.kind === 'ready' ? load.lines : [];
  const truncated = load.kind === 'ready' && load.truncated;
  /** The last line of a cut file is partial: nothing can be anchored there or after. */
  const pressable = (n: number): boolean => !truncated || n < lines.length;

  const cancelPress = (): void => {
    if (press.current !== null) clearTimeout(press.current.timer);
    press.current = null;
  };

  const close = (): void => {
    setComposing(null);
    setAskOpener(false);
    setError(null);
    setCanAsk(false);
  };

  const submit = async (text: string, opener?: AiOpener): Promise<void> => {
    if (composing === null) return;
    const n = composing;
    const lineText = lines[n - 1] ?? '';
    setBusy(true);
    setError(null);
    setCanAsk(false);
    try {
      const r = await p.api.insert({
        path: p.path,
        beforeLine: n,
        expectLine: lineText,
        text,
        ...(opener !== undefined ? { opener } : {}),
      });
      if (r.ok) {
        close();
        setPicked(null);
        setReload((x) => x + 1);
        p.onChanged();
      } else if (r.askInChat === true) {
        setError(r.error);
        setAskText(text);
        setCanAsk(true);
      } else if (r.error === ASK_STYLE) {
        setAskOpener(true);
      } else {
        setError(r.error);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const muted = { fontSize: 12.5, color: v('muted') } as const;
  return (
    <div
      data-id="phone-file-view"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 20,
        display: 'flex',
        flexDirection: 'column',
        background: v('bg'),
        color: v('text'),
        paddingTop: 'var(--safe-area-inset-top)',
        paddingBottom: 'var(--safe-area-inset-bottom)',
        boxSizing: 'border-box',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 12px',
          borderBottom: `1px solid ${v('line')}`,
        }}
      >
        <Button
          data-id="phone-file-close"
          aria-label="Close file"
          variant="ghost"
          style={{ minHeight: 44, minWidth: 44, fontSize: 20 }}
          onClick={() => {
            p.onClose();
          }}
        >
          ‹
        </Button>
        <div
          data-id="phone-file-path"
          style={{
            flex: 1,
            minWidth: 0,
            fontFamily: MONO,
            fontSize: 13,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {p.cwd !== undefined && p.path.startsWith(`${p.cwd}/`)
            ? p.path.slice(p.cwd.length + 1)
            : p.path}
        </div>
        <Button
          data-id="phone-file-ask"
          variant="ghost"
          onClick={() => {
            p.onAskInChat?.('About ' + p.path + ', ');
          }}
        >
          Ask agent
        </Button>
      </div>
      {load.kind === 'loading' && (
        <div data-id="phone-file-loading" style={{ ...muted, padding: 16 }}>
          Opening the file...
        </div>
      )}
      {load.kind === 'error' && (
        <div data-id="phone-file-error" style={{ ...muted, padding: 16 }}>
          {load.message}
        </div>
      )}
      {load.kind === 'ready' && (
        <>
          {(isHtmlPath(p.path) || markdown) && !truncated && (
            <div style={{ padding: '6px 12px' }}>
              <GlassTabs
                ariaLabel={markdown ? 'Markdown view' : 'HTML view'}
                idPrefix="phone-html-"
                selected={view}
                tabs={[
                  { key: 'source', label: 'Source' },
                  { key: 'preview', label: 'Preview' },
                ]}
                onSelect={(next) => {
                  setView(next);
                  setPicked(null);
                }}
                showTrack
                height={36}
                disabled={composing !== null}
              />
            </div>
          )}
          {truncated && (
            <div
              data-id="phone-file-truncated"
              style={{ ...muted, padding: '6px 12px' }}
            >
              This file is cut here. Comments can be added only above the cut.
            </div>
          )}
          <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
            {view === 'preview' && !truncated ? (
              markdown ? (
                <ScrollView data-id="phone-markdown">
                  <div style={{ padding: 16, overflowWrap: 'anywhere' }}>
                    <Markdown
                      text={load.text}
                      cwd={p.cwd ?? ''}
                      base={p.path.slice(0, p.path.lastIndexOf('/'))}
                    />
                  </div>
                </ScrollView>
              ) : (
                <HtmlPreview
                  key={p.path}
                  hash={p.hash ?? ''}
                  path={p.path}
                  html={load.text}
                  read={readAsset}
                />
              )
            ) : (
              <ScrollView data-id="phone-file-lines">
                <div style={{ fontFamily: MONO, fontSize: 12.5 }}>
                  {lines.map((text, i) => {
                    const n = i + 1;
                    const on = marked.has(n);
                    const sel = picked === n;
                    return (
                      <div
                        key={n}
                        ref={(el) => {
                          if (el === null) lineRefs.current.delete(n);
                          else lineRefs.current.set(n, el);
                        }}
                        data-id={`phone-file-line-${n}`}
                        aria-label={`Line ${n}`}
                        data-ai={on ? 'true' : undefined}
                        onPointerDown={(e) => {
                          if (outside || !pressable(n) || composing !== null)
                            return;
                          cancelPress();
                          press.current = {
                            x: e.clientX,
                            y: e.clientY,
                            timer: setTimeout(() => {
                              press.current = null;
                              setPicked(n);
                            }, LONG_PRESS_MS),
                          };
                        }}
                        onPointerMove={(e) => {
                          const s = press.current;
                          if (
                            s !== null &&
                            Math.hypot(e.clientX - s.x, e.clientY - s.y) >
                              MOVE_SLOP_PX
                          )
                            cancelPress();
                        }}
                        onPointerUp={cancelPress}
                        onPointerCancel={cancelPress}
                        onPointerLeave={cancelPress}
                        onContextMenu={(e) => {
                          // A long press raises the context menu on a phone: ours replaces it.
                          e.preventDefault();
                        }}
                        style={{
                          display: 'flex',
                          gap: 10,
                          padding: '1px 12px 1px 0',
                          background: on
                            ? v('accentSoft')
                            : sel
                              ? v('raised')
                              : 'transparent',
                          userSelect: 'none',
                          WebkitUserSelect: 'none',
                          WebkitTouchCallout: 'none',
                        }}
                      >
                        <span
                          style={{
                            flex: 'none',
                            width: 44,
                            textAlign: 'right',
                            color: v('muted'),
                          }}
                        >
                          {n}
                        </span>
                        <span style={{ whiteSpace: 'pre', minHeight: '1.4em' }}>
                          {p.column && n === p.line ? (
                            <>
                              {text.slice(0, p.column - 1)}
                              <mark>
                                {text.slice(p.column - 1, p.column) || ' '}
                              </mark>
                              {text.slice(p.column)}
                            </>
                          ) : (
                            text
                          )}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </ScrollView>
            )}
          </div>
          {picked !== null && composing === null && (
            <div
              style={{
                flex: 'none',
                display: 'flex',
                gap: 8,
                alignItems: 'center',
                padding: '8px 12px',
                borderTop: `1px solid ${v('line')}`,
                background: v('surface'),
              }}
            >
              <span style={{ ...muted, flex: 1 }}>{`Line ${picked}`}</span>
              <Button
                data-id="phone-ai-add"
                aria-label="Add @ai comment"
                variant="primary"
                style={{ minHeight: 44 }}
                onClick={() => {
                  setComposing(picked);
                }}
              >
                Add @ai comment
              </Button>
              <Button
                data-id="phone-ai-add-cancel"
                aria-label="Cancel"
                variant="ghost"
                style={{ minHeight: 44 }}
                onClick={() => {
                  setPicked(null);
                }}
              >
                Cancel
              </Button>
            </div>
          )}
          {composing !== null && (
            <div
              style={{
                flex: 'none',
                position: 'relative',
                height: askOpener || canAsk ? 300 : 220,
                borderTop: `1px solid ${v('line')}`,
              }}
            >
              <AiCommentInput
                anchorTop={8}
                anchorLeft={8}
                askOpener={askOpener}
                busy={busy}
                error={error}
                extra={
                  canAsk && p.onAskInChat !== undefined ? (
                    <Button
                      data-id="phone-ai-ask"
                      aria-label="Ask in chat"
                      variant="ghost"
                      onClick={() => {
                        p.onAskInChat?.(
                          selectionPrompt(
                            p.path,
                            composing,
                            composing,
                            lines[composing - 1] ?? '',
                            askText,
                            p.cwd,
                          ),
                        );
                      }}
                    >
                      Ask in chat
                    </Button>
                  ) : undefined
                }
                onSubmit={(text, opener) => {
                  void submit(text, opener);
                }}
                onCancel={() => {
                  close();
                  setPicked(null);
                }}
              />
            </div>
          )}
        </>
      )}
    </div>
  );
}
