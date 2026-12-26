import { BinaryContent, binaryMime } from './BinaryContent';
import { MediaViewer } from './MediaViewer';
import React from 'react';
import { Button } from 'ugly-app/client';
import { native } from 'ugly-app/native';
import { imageMime } from '../../../shared/harness/chatFiles';
import {
  safeLocation,
  type Location,
} from '../../../shared/harness/presentation';
import type { CmEditorHandle } from '../../studio/components/CodeMirrorFileEditor';
import { resolveInside } from '../native/containment';
import { LazyFileEditor } from './LazyFileEditor';
import { ImageViewer } from './ImageViewer';
import { CommandFileNotice } from './FileEditorPopup';
import { Markdown } from './Markdown';
import { HtmlPreview } from './HtmlPreview';
import { isMarkdownPath, isHtmlPath } from './fileViewMode';
import type { Viewing } from './presentationContext';
import { useHarnessMode } from './theme';

interface Props {
  identifier: string;
  reference: number;
  position: { x: number; y: number } | undefined;
  remember: (p: { x: number; y: number }) => void;
  cwd: string;
  path: string;
  loc: Location;
  manual: boolean;
  computer: string | undefined;
  session: string;
  report: (v: Viewing | null) => void;
  step: number;
  title: string;
  explanation: string;
  dismiss: () => void;
}
const MB = 1024 * 1024;
export function PresentationFile({
  identifier,
  reference,
  position,
  remember,
  cwd,
  path,
  loc,
  manual,
  computer,
  session,
  report,
  step,
  title,
  explanation,
  dismiss,
}: Props) {
  const folder = path.slice(0, path.lastIndexOf('/'));
  const mime =
    imageMime(path) ??
    (/\.svg$/i.test(path)
      ? 'image/svg+xml'
      : /\.avif$/i.test(path)
        ? 'image/avif'
        : '');
  const binary =
    manual &&
    /\.(?:pdf|mp4|webm|mov|wav|mp3|zip|gz|docx?|xlsx?|pptx?|bin|ugm)$/i.test(
      path,
    );
  const type = binary
    ? !computer && /\.ugm$/i.test(path)
      ? 'ugm'
      : 'binary'
    : (loc.type ??
      (loc.startLine
        ? 'source'
        : mime
          ? 'image'
          : isHtmlPath(path)
            ? 'html'
            : isMarkdownPath(path)
              ? 'markdown'
              : 'source'));
  const mode = useHarnessMode();
  const digest = React.useRef('');
  const [content, load] = React.useState<string>();
  const [error, fail] = React.useState('');
  const info = React.useMemo<Viewing>(
    () => ({
      file: path,
      type,
      ...(step ? { step, title, walkthrough: identifier, reference } : {}),
      ...(loc.fragment ? { fragment: loc.fragment } : {}),
    }),
    [path, type, step, title, loc.fragment, identifier, reference],
  );
  const read = React.useCallback(
    async (file: string, root: string, limit: number, signal?: AbortSignal) => {
      if (computer) {
        const { previewBytes } = await import('../remote/previewBytes');
        return (await previewBytes(computer, session, file, signal, limit))
          .bytes;
      }
      const abs = root ? await resolveInside(file, root) : file;
      if (!abs) throw new Error('File unavailable in this workspace.');
      const st = await native.fs.stat(abs);
      if (!st.isFile || st.size > limit)
        throw new Error('Cannot preview this file. Try opening it separately.');
      return native.fs.readFileBytes(abs);
    },
    [computer, session],
  );
  const asset = React.useCallback(
    async (file: string) => read(file, folder, 2 * MB).catch(() => null),
    [read, folder],
  );
  React.useEffect(() => {
    const controller = new AbortController();
    let url = '';
    async function start() {
      if (!manual && !safeLocation(loc, cwd))
        throw new Error('Invalid workspace location.');
      if (type === 'ugm') {
        load('');
        report(info);
        return;
      }
      const bytes = await read(
        path,
        manual ? '' : cwd,
        (type === 'binary' ? 32 : type === 'image' ? 16 : 2) * MB,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (type === 'binary') {
        url = URL.createObjectURL(
          new Blob([new Uint8Array(bytes)], { type: binaryMime(path) }),
        );
        load(url);
      } else if (type === 'image') {
        if (!mime) throw new Error('Unsupported image format.');
        url = URL.createObjectURL(
          new Blob([new Uint8Array(bytes)], { type: mime }),
        );
        load(url);
      } else {
        if (bytes.includes(0))
          throw new Error('Binary file. Open separately to inspect.');
        const decoded = new TextDecoder().decode(bytes);
        if (type === 'source') {
          if (
            loc.startLine &&
            (loc.endLine ?? loc.startLine) > decoded.split(/\r\n?|\n/).length
          )
            throw new Error(
              'Line range unavailable. The file may have changed.',
            );
          if (window.isSecureContext)
            digest.current = Array.from(
              new Uint8Array(
                await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)),
              ),
              (b) => b.toString(16).padStart(2, '0'),
            ).join('');
          controller.signal.throwIfAborted();
        }
        load(decoded);
      }
      report(info);
    }
    void start().catch((e: unknown) => {
      if (!controller.signal.aborted)
        fail(e instanceof Error ? e.message : String(e));
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [cwd, path, loc, manual, read, type, mime, report, info]);
  const area = React.useRef<HTMLDivElement>(null);
  const scroll = React.useCallback(
    (top: number) =>
      area.current?.style.setProperty('--scroll', String(top) + 'px'),
    [],
  );
  const navigate = React.useCallback(
    (file: string, fragment: string) => {
      scroll(0);
      report({ ...info, file, fragment });
    },
    [scroll, info, report],
  );
  const [editor, mount] = React.useState<CmEditorHandle | null>(null);
  const start = loc.startLine ?? 1,
    end = loc.endLine ?? start;
  const marks = React.useMemo(
    () =>
      loc.startLine
        ? Array.from(
            { length: Math.min(end - start + 1, 2000) },
            (_, i) => i + start,
          )
        : [],
    [start, end, loc.startLine],
  );
  React.useEffect(() => {
    if (!editor) return;
    let cleanup: (() => void) | undefined;
    const frame = requestAnimationFrame(() => {
      const view = editor.view();
      if (!view) return;
      const el = view.scrollDOM;
      const doc = view.state.doc;
      const block = (n: number) =>
        view.lineBlockAt(doc.line(Math.min(doc.lines, n)).from);
      if (loc.startLine) editor.revealLine(start, false);
      const anchor = Math.min(
        block(end).bottom + 18,
        Math.max(0, block(start).top - 48) + el.clientHeight * 0.55,
      );
      area.current?.style.setProperty('--anchor', String(anchor) + 'px');
      let cursor: number | undefined;
      const update = () => {
        if (el.clientHeight < 2) return;
        scroll(el.scrollTop);
        const lineAt = (y: number) =>
          doc.lineAt(
            view.lineBlockAtHeight(
              Math.min(y, Math.max(0, view.contentHeight - 1)),
            ).from,
          ).number;
        const visible: [number, number] = [
          lineAt(el.scrollTop),
          lineAt(el.scrollTop + el.clientHeight - 1),
        ];
        const sel = view.state.selection.main;
        const a = sel.empty && cursor ? cursor : doc.lineAt(sel.from).number,
          b = sel.empty ? a : doc.lineAt(sel.to).number;
        const next: Viewing = { ...info, visible, revision: digest.current };
        if ((cursor || !sel.empty) && a <= visible[1] && b >= visible[0]) {
          next.lines = [a, b];
          next.focus = sel.empty ? 'Cursor' : 'Selection';
          if (!sel.empty)
            next.excerpt = doc.sliceString(
              sel.from,
              Math.min(sel.to, sel.from + 1200),
            );
        } else if (loc.startLine && start <= visible[1] && end >= visible[0]) {
          next.lines = [start, Math.min(end, doc.lines)];
          next.focus = 'Highlight';
        } else next.focus = 'Visible';
        if (!manual && next.lines && !next.excerpt) {
          const from = doc.line(next.lines[0]).from;
          next.excerpt = doc.sliceString(
            from,
            Math.min(from + 1200, doc.line(next.lines[1]).to),
          );
        }
        report(next);
      };
      const select = (e: PointerEvent | KeyboardEvent) => {
        const pos =
          e instanceof PointerEvent
            ? view.posAtCoords({ x: e.clientX, y: e.clientY })
            : view.state.selection.main.from;
        if (pos !== null) cursor = doc.lineAt(pos).number;
        update();
      };
      const observer = new ResizeObserver(update);
      observer.observe(el);
      el.addEventListener('scroll', update);
      el.addEventListener('pointerup', select);
      el.addEventListener('keyup', select);
      update();
      cleanup = () => {
        observer.disconnect();
        el.removeEventListener('scroll', update);
        el.removeEventListener('pointerup', select);
        el.removeEventListener('keyup', select);
      };
    });
    return () => {
      cancelAnimationFrame(frame);
      cleanup?.();
    };
  }, [editor, start, end, report, info, loc.startLine, scroll, manual]);
  const bubble = React.useRef<HTMLDivElement>(null);
  const drag = React.useRef<{ x: number; y: number } | null>(null);
  const move = (x: number, y: number) => {
    const el = bubble.current,
      parent = area.current;
    if (!el || !parent) return;
    const bounds = parent.getBoundingClientRect();
    const left = Math.max(
      4,
      Math.min(parent.clientWidth - el.offsetWidth - 4, x - bounds.left),
    );
    el.style.left = String(left) + 'px';
    el.style.setProperty(
      '--anchor',
      String(
        Math.max(
          4,
          Math.min(parent.clientHeight - el.offsetHeight - 4, y - bounds.top),
        ) + (parseFloat(parent.style.getPropertyValue('--scroll')) || 0),
      ) + 'px',
    );
    remember({ x: left, y: parseFloat(el.style.getPropertyValue('--anchor')) });
  };
  return (
    <div ref={area} className="uc-content">
      {content === undefined ? (
        <div role="status" className="uc-status">
          {error || 'Loading…'}
        </div>
      ) : (
        <>
          <div
            className="uc-reader"
            onScroll={(e) => scroll(e.currentTarget.scrollTop)}
          >
            {!computer && /\.command$/i.test(path) && (
              <CommandFileNotice path={path} />
            )}
            {type === 'binary' ? (
              <BinaryContent
                url={content}
                name={path.split('/').pop() ?? path}
                type={binaryMime(path)}
              />
            ) : type === 'ugm' ? (
              <MediaViewer
                path={path}
                kind="ugm"
                mime="application/octet-stream"
                local
                cwd={cwd}
                active
              />
            ) : type === 'source' ? (
              <LazyFileEditor
                ref={mount}
                appearance={mode}
                readOnly
                path={path}
                value={content}
                markLines={marks}
                onChange={() => undefined}
                onSave={() => undefined}
              />
            ) : type === 'image' ? (
              <ImageViewer id="view-image" src={content} alt={title} />
            ) : type === 'html' ? (
              <HtmlPreview
                html={content}
                path={path}
                read={asset}
                hash={loc.fragment ?? ''}
                onScrollY={scroll}
                onNavigate={navigate}
              />
            ) : (
              <div className="uc-markdown">
                <Markdown text={content} cwd={cwd} base={folder} />
              </div>
            )}
          </div>
          {explanation && (
            <div
              ref={bubble}
              data-id="explanation"
              className="uc-bubble"
              style={
                position
                  ? ({
                      'left':
                        'min(' +
                        String(position.x) +
                        'px, 94% - min(380px,88%))',
                      '--anchor': String(position.y) + 'px',
                    } as React.CSSProperties)
                  : undefined
              }
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  dismiss();
                }
              }}
            >
              <div className="uc-bar">
                <div
                  className="uc-grow uc-handle"
                  tabIndex={0}
                  role="group"
                  aria-label="Move explanation with arrow keys"
                  data-id="bubble-handle"
                  onPointerDown={(e) => {
                    const rect = bubble.current!.getBoundingClientRect();
                    drag.current = {
                      x: e.clientX - rect.left,
                      y: e.clientY - rect.top,
                    };
                    e.currentTarget.setPointerCapture(e.pointerId);
                  }}
                  onPointerMove={(e) => {
                    if (drag.current)
                      move(
                        e.clientX - drag.current.x,
                        e.clientY - drag.current.y,
                      );
                  }}
                  onLostPointerCapture={() => {
                    drag.current = null;
                  }}
                  onKeyDown={(e) => {
                    const r = bubble.current!.getBoundingClientRect();
                    if (e.key.startsWith('Arrow')) {
                      e.preventDefault();
                      move(
                        r.left +
                          (e.key === 'ArrowRight'
                            ? 16
                            : e.key === 'ArrowLeft'
                              ? -16
                              : 0),
                        r.top +
                          (e.key === 'ArrowDown'
                            ? 16
                            : e.key === 'ArrowUp'
                              ? -16
                              : 0),
                      );
                    }
                  }}
                >
                  ⠿ {title}
                </div>
                <Button
                  variant="ghost"
                  data-id="bubble-dismiss"
                  aria-label="Dismiss explanation"
                  onClick={dismiss}
                >
                  ×
                </Button>
              </div>
              <div className="uc-explanation">
                <Markdown
                  compact
                  text={explanation}
                  cwd={cwd}
                  linkify={false}
                />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
