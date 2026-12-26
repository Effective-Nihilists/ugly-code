import { PresentationContext } from './presentationContext';
// A path rendered as a link. Hover (400 ms) shows a small preview, click opens the
// file in the editor popup, Cmd/Ctrl-click opens a Studio tab (popup when Studio
// cannot), and adding Shift requests a new pane. Enter opens the popup.
import React from 'react';
import { createPortal } from 'react-dom';
import { Pressable } from 'ugly-app/client';
import { fileUri } from '../lsp/catalog';
import { isAbsolutePath, resolveInCwd } from '../../../shared/harness/paths';
import { assetKind, isInside } from '../assets/sessionAssets';
import { openInStudioTab } from '../native/openInStudio';
import { useRouter } from '../../router';
import { FileEditorPopup } from './FileEditorPopup';
import { FilePreview } from './FilePreview';
import { LocalFilesContext } from './localFiles';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

export const HOVER_DELAY_MS = 400;

// One hover preview at a time: opening a new one closes the previous.
let closeActive: (() => void) | null = null;

/** Opens a file in the editor popup (images, PDFs and videos in a preview). */
export function useOpenFilePopup(
  cwd: string,
  hash = '',
): (abs: string) => void {
  const router = useRouter();
  const local = React.useContext(LocalFilesContext);
  return React.useCallback(
    (abs: string) => {
      const popup = router.openPopup(
        <FileEditorPopup
          hash={hash}
          abs={abs}
          cwd={cwd}
          outside={!isInside(abs, cwd)}
          local={local}
          onClose={() => {
            popup.hide();
          }}
        />,
        { mode: 'transient' },
      );
    },
    [router, cwd, local, hash],
  );
}

type FileTarget = 'popup' | 'tab' | 'split';

export function fileTarget(event: React.MouseEvent): FileTarget {
  if (!event.metaKey && !event.ctrlKey) return 'popup';
  return event.button === 0 && event.shiftKey && !event.altKey
    ? 'split'
    : 'tab';
}

export function useOpenFile(
  cwd: string,
  hash = '',
): (abs: string, target?: FileTarget) => void {
  const popup = useOpenFilePopup(cwd, hash);
  const viewer = React.useContext(PresentationContext);
  return React.useCallback(
    (abs: string, target: FileTarget = 'popup') => {
      if (target === 'popup') {
        if (viewer) viewer.openFile(abs, hash);
        else popup(abs);
        return;
      }
      void openInStudioTab(abs, target === 'split').then((r) => {
        if (r === 'unsupported') popup(abs);
      });
    },
    [popup, viewer, hash],
  );
}

const CARD_W = 320;
const CARD_H = 260;

/** Hover card in a fixed layer on document.body (so no ancestor overflow clips it),
 *  placed under the link and flipped/clamped to stay inside the viewport. */
function HoverCard({
  anchor,
  abs,
}: {
  anchor: DOMRect;
  abs: string;
}): React.ReactElement {
  const mode = useHarnessMode();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.min(CARD_W, vw - 16);
  const left = Math.max(8, Math.min(anchor.left, vw - width - 8));
  const below = anchor.bottom + 6;
  const top =
    below + CARD_H > vh - 8 ? Math.max(8, anchor.top - 6 - CARD_H) : below;
  return createPortal(
    <div
      data-id="file-hover-preview"
      style={{
        ...themeVars(mode),
        position: 'fixed',
        left,
        top,
        width,
        maxHeight: CARD_H,
        overflow: 'hidden',
        zIndex: 1000,
        padding: 10,
        boxSizing: 'border-box',
        borderRadius: 12,
        background: v('surface'),
        color: v('text'),
        fontFamily: SANS,
        boxShadow: 'var(--h-shadow)',
        border: `1px solid ${v('line')}`,
        pointerEvents: 'none',
      }}
    >
      <FilePreview
        path={abs}
        kind={assetKind(abs)}
        lines={12}
        maxImageHeight={200}
      />
    </div>,
    document.body,
  );
}

export const RemoteFileContext = React.createContext<
  ((path: string, hash?: string) => void) | null
>(null);

export function FileLink({
  path,
  cwd,
  label,
  row = false,
  hash = '',
}: {
  path: string;
  cwd: string;
  /** Text to show instead of the path. */
  label?: string;
  /** One line with an ellipsis and no "outside repo" tag (the files rail draws its own). */
  row?: boolean;
  hash?: string;
}): React.ReactElement {
  const abs = resolveInCwd(path, cwd);
  const outside = !isInside(abs, cwd);
  const localOpen = useOpenFile(cwd, hash);
  const remoteOpen = React.useContext(RemoteFileContext);
  const open = remoteOpen
    ? (path: string) => {
        remoteOpen(path, hash);
      }
    : localOpen;
  // Native menus use the anchor destination for Copy Link Address. A path
  // on a paired computer must never become a file URL on this device.
  const href = !remoteOpen && isAbsolutePath(abs) ? fileUri(abs) + hash : null;
  const [hover, setHover] = React.useState<DOMRect | null>(null);
  const anchorRef = React.useRef<HTMLSpanElement>(null);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const target = React.useRef<FileTarget>('popup');
  const close = React.useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    setHover(null);
  }, []);
  React.useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
      if (closeActive === close) closeActive = null;
    },
    [close],
  );

  return (
    <span
      data-id={`file-link-${abs}`}
      ref={anchorRef}
      tabIndex={href ? undefined : 0}
      title={`Open file in Ugly Code — ${abs}`}
      style={
        row
          ? {
              display: 'block',
              minWidth: 0,
              overflow: 'hidden',
              outlineOffset: 2,
            }
          : { display: 'inline', outlineOffset: 2 }
      }
      onMouseEnter={() => {
        if (outside || remoteOpen) return;
        if (timer.current !== null) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          timer.current = null;
          if (closeActive !== null && closeActive !== close) closeActive();
          closeActive = close;
          setHover(anchorRef.current?.getBoundingClientRect() ?? null);
        }, HOVER_DELAY_MS);
      }}
      onMouseLeave={() => {
        close();
        if (closeActive === close) closeActive = null;
      }}
      onClickCapture={(e) => {
        if (href) e.preventDefault();
        target.current = fileTarget(e);
      }}
      onKeyDown={(e) => {
        if (!href && e.key === 'Enter') {
          e.preventDefault();
          close();
          open(abs);
        }
      }}
    >
      <Pressable
        {...(href ? { as: 'a', href } : { as: 'span' })}
        data-id={`file-link-open-${abs}`}
        aria-label={`Open ${abs}`}
        onPress={() => {
          const destination = target.current;
          target.current = 'popup';
          close();
          open(abs, destination);
        }}
        style={{
          fontFamily: MONO,
          fontSize: '0.92em',
          color: v('accent'),
          textDecoration: 'underline',
          textDecorationColor: v('line'),
          textUnderlineOffset: 3,
          ...(row
            ? {
                display: 'block',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }
            : { overflowWrap: 'anywhere' }),
        }}
      >
        {label ?? path}
      </Pressable>
      {outside && !row && (
        <span
          data-id="file-link-outside"
          style={{ marginLeft: 6, fontSize: 11, color: v('muted') }}
        >
          outside repo
        </span>
      )}
      {hover !== null && <HoverCard anchor={hover} abs={abs} />}
    </span>
  );
}
