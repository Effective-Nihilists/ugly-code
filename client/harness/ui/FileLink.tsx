// A path rendered as a link. Hover (400 ms) shows a small preview, click opens a
// popup with the full preview, Cmd/Ctrl-click opens a Studio tab (popup when Studio
// cannot), Enter on the focused link opens the popup.
import React from 'react';
import { Modal, Pressable } from 'ugly-app/client';
import { assetKind, isInside, normalize } from '../assets/sessionAssets';
import { openInStudioTab } from '../native/openInStudio';
import { useRouter } from '../../router';
import { FilePreview } from './FilePreview';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

export const HOVER_DELAY_MS = 400;

export function resolvePath(path: string, cwd: string): string {
  return path.startsWith('/') ? normalize(path) : normalize(`${cwd}/${path}`);
}

// One hover preview at a time: opening a new one closes the previous.
let closeActive: (() => void) | null = null;

function PreviewPopup({ abs, outside, onClose }: { abs: string; outside: boolean; onClose: () => void }): React.ReactElement {
  const mode = useHarnessMode();
  const name = abs.slice(abs.lastIndexOf('/') + 1);
  return (
    <Modal title={name} onClose={onClose} width={640} data-id="file-preview-popup">
      <div style={{ ...themeVars(mode), fontFamily: SANS, color: v('text'), display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ fontFamily: MONO, fontSize: 12, color: v('muted'), overflowWrap: 'anywhere' }}>
          {abs}
          {outside && <span data-id="file-outside-repo"> (outside repo)</span>}
        </div>
        <FilePreview path={abs} kind={assetKind(abs)} />
      </div>
    </Modal>
  );
}

/** Opens the full-preview popup for a file. */
export function useOpenFilePopup(cwd: string): (abs: string) => void {
  const router = useRouter();
  return React.useCallback(
    (abs: string) => {
      const popup = router.openPopup(
        <PreviewPopup
          abs={abs}
          outside={!isInside(abs, cwd)}
          onClose={() => {
            popup.hide();
          }}
        />,
        { mode: 'transient' },
      );
    },
    [router, cwd],
  );
}

export function useOpenFile(cwd: string): (abs: string, modified: boolean) => void {
  const popup = useOpenFilePopup(cwd);
  return React.useCallback(
    (abs: string, modified: boolean) => {
      if (!modified) {
        popup(abs);
        return;
      }
      void openInStudioTab(abs).then((r) => {
        if (r === 'unsupported') popup(abs);
      });
    },
    [popup],
  );
}

export function FileLink({
  path,
  cwd,
  label,
}: {
  path: string;
  cwd: string;
  /** Text to show instead of the path. */
  label?: string;
}): React.ReactElement {
  const abs = resolvePath(path, cwd);
  const outside = !isInside(abs, cwd);
  const open = useOpenFile(cwd);
  const [hover, setHover] = React.useState(false);
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const modifier = React.useRef(false);
  const close = React.useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    setHover(false);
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
      tabIndex={0}
      style={{ position: 'relative', display: 'inline', outlineOffset: 2 }}
      onMouseEnter={() => {
        if (timer.current !== null) clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          timer.current = null;
          if (closeActive !== null && closeActive !== close) closeActive();
          closeActive = close;
          setHover(true);
        }, HOVER_DELAY_MS);
      }}
      onMouseLeave={() => {
        close();
        if (closeActive === close) closeActive = null;
      }}
      onClickCapture={(e) => {
        modifier.current = e.metaKey || e.ctrlKey;
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          close();
          open(abs, false);
        }
      }}
    >
      <Pressable
        as="span"
        data-id={`file-link-open-${abs}`}
        aria-label={`Preview ${abs}`}
        onPress={() => {
          const mod = modifier.current;
          modifier.current = false;
          close();
          open(abs, mod);
        }}
        style={{ fontFamily: MONO, fontSize: '0.92em', color: v('accent'), textDecoration: 'underline', textDecorationColor: v('line'), textUnderlineOffset: 3, overflowWrap: 'anywhere' }}
      >
        {label ?? path}
      </Pressable>
      {outside && (
        <span data-id="file-link-outside" style={{ marginLeft: 6, fontSize: 11, color: v('muted') }}>
          outside repo
        </span>
      )}
      {hover && (
        <span
          data-id="file-hover-preview"
          style={{ position: 'absolute', left: 0, top: '100%', zIndex: 20, marginTop: 4, width: 320, maxWidth: '80vw', padding: 10, borderRadius: 12, background: v('surface'), boxShadow: 'var(--h-shadow)', border: `1px solid ${v('line')}`, display: 'block', whiteSpace: 'normal' }}
        >
          <FilePreview path={abs} kind={assetKind(abs)} lines={12} maxImageHeight={200} />
        </span>
      )}
    </span>
  );
}
