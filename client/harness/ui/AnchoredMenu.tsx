// A small menu that opens under the button that asked for it (the header's "...",
// a turn row's "..."), in the harness look: a surface card with a soft shadow and
// left-aligned rows. Opened through router.openPopup like every other popup; a
// click outside, Escape or a resize closes it.
import React from 'react';
import { Pressable } from 'ugly-app/client';
import type { PopupHandle } from 'ugly-app/client';
import type { useRouter } from '../../router';
import { SANS, SHADOW, themeVars, useHarnessMode, v } from './theme';

type Router = ReturnType<typeof useRouter>;

const GAP = 6;
const EDGE = 8;

const MENU_CSS = `
.h-mi>button{all:unset;box-sizing:border-box;width:100%;display:flex;align-items:center;gap:10px;min-height:34px;padding:7px 10px;border-radius:9px;cursor:pointer;font-size:13.5px;line-height:1.35;color:var(--h-text);text-align:left}
.h-mi>button:hover:not(:disabled){background:var(--h-raised)}
.h-mi>button:focus-visible{outline:2px solid var(--h-accent);outline-offset:-2px}
.h-mi>button:disabled{cursor:default;color:var(--h-muted)}
.h-mi[data-tone="danger"]>button:not(:disabled){color:var(--h-del)}
`;

export interface MenuOptions {
  'data-id': string;
  /** Right edges line up (the default) or left edges. */
  'align'?: 'end' | 'start';
  'width'?: number;
}

/** Open a menu under `anchor`; `render` gets the close function. */
export function openAnchoredMenu(
  router: Router,
  anchor: Element | null,
  render: (close: () => void) => React.ReactNode,
  opts: MenuOptions,
): PopupHandle {
  const rect = anchor?.getBoundingClientRect() ?? null;
  return router.openPopup(null, {
    mode: 'transient',
    renderLayer: ({ hide }) => (
      <MenuLayer
        rect={rect}
        align={opts.align ?? 'end'}
        width={opts.width ?? 280}
        dataId={opts['data-id']}
        onClose={hide}
      >
        {render(hide)}
      </MenuLayer>
    ),
  });
}

function MenuLayer({
  rect,
  align,
  width,
  dataId,
  onClose,
  children,
}: {
  rect: DOMRect | null;
  align: 'end' | 'start';
  width: number;
  dataId: string;
  onClose: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  const mode = useHarnessMode();
  const ref = React.useRef<HTMLDivElement>(null);
  const [pos, setPos] = React.useState<{ top: number; left: number } | null>(
    null,
  );
  const w = Math.min(width, window.innerWidth - 2 * EDGE);

  React.useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const h = el.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const a = rect ?? new DOMRect(vw / 2, vh / 3, 0, 0);
    let top = a.bottom + GAP;
    // Not enough room below: open upward when there is more room there.
    if (top + h > vh - EDGE && a.top - GAP - h >= EDGE) top = a.top - GAP - h;
    top = Math.max(EDGE, Math.min(top, vh - EDGE - h));
    const left0 = align === 'end' ? a.right - w : a.left;
    const left = Math.max(EDGE, Math.min(left0, vw - EDGE - w));
    setPos({ top, left });
    // Focus the first live row, so the keyboard can go on from there.
    el.querySelector<HTMLElement>('button:not(:disabled),a[href]')?.focus();
  }, [rect, align, w]);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const rows = [
        ...(ref.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),a[href]',
        ) ?? []),
      ];
      if (rows.length === 0) return;
      e.preventDefault();
      const at = rows.findIndex((b) => b === document.activeElement);
      const next =
        e.key === 'ArrowDown'
          ? (at + 1) % rows.length
          : (at - 1 + rows.length) % rows.length;
      rows[next]?.focus();
    };
    const onResize = (): void => {
      onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [onClose]);

  return (
    <div
      data-id={`${dataId}-backdrop`}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{ position: 'fixed', inset: 0, zIndex: 1000 }}
    >
      <style>{MENU_CSS}</style>
      <div
        ref={ref}
        role="menu"
        data-id={dataId}
        style={{
          ...themeVars(mode),
          position: 'fixed',
          top: pos?.top ?? 0,
          left: pos?.left ?? 0,
          width: w,
          maxHeight: `calc(100vh - ${2 * EDGE}px)`,
          overflowY: 'auto',
          boxSizing: 'border-box',
          visibility: pos === null ? 'hidden' : 'visible',
          padding: 6,
          borderRadius: 14,
          border: `1px solid ${v('line')}`,
          background: v('surface'),
          boxShadow: SHADOW[mode],
          color: v('text'),
          fontFamily: SANS,
        }}
      >
        {children}
      </div>
    </div>
  );
}

/** One row: a label, an optional muted hint under it, and an optional control at the end. */
export function MenuItem({
  'data-id': id,
  label,
  hint,
  disabled = false,
  tone,
  trailing,
  'aria-label': ariaLabel,
  'aria-pressed': ariaPressed,
  onPress,
}: {
  'data-id': string;
  'label': string;
  'hint'?: string;
  'disabled'?: boolean;
  'tone'?: 'danger';
  'trailing'?: React.ReactNode;
  'aria-label'?: string;
  'aria-pressed'?: boolean;
  'onPress': () => void;
}): React.ReactElement {
  return (
    <div className="h-mi" data-tone={tone}>
      <Pressable
        as="button"
        data-id={id}
        disabled={disabled}
        aria-label={
          ariaLabel ?? (hint !== undefined ? `${label}. ${hint}` : label)
        }
        {...(ariaPressed !== undefined ? { 'aria-pressed': ariaPressed } : {})}
        onPress={onPress}
        activeOpacity={0.7}
      >
        <span
          style={{
            flex: 1,
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <span>{label}</span>
          {hint !== undefined && (
            <span style={{ fontSize: 12, color: v('muted'), marginTop: 1 }}>
              {hint}
            </span>
          )}
        </span>
        {trailing}
      </Pressable>
    </div>
  );
}

export function MenuDivider(): React.ReactElement {
  return (
    <div
      role="separator"
      style={{ height: 1, background: v('line'), margin: '6px 4px' }}
    />
  );
}

/** A small on/off switch drawn at the end of a row (the row is the control). */
export function MenuSwitch({ on }: { on: boolean }): React.ReactElement {
  return (
    <span
      aria-hidden="true"
      style={{
        width: 34,
        height: 20,
        borderRadius: 10,
        background: on ? v('accent') : v('line'),
        position: 'relative',
        flexShrink: 0,
        transition: 'background .15s',
      }}
    >
      <span
        style={{
          position: 'absolute',
          top: 3,
          left: on ? 17 : 3,
          width: 14,
          height: 14,
          borderRadius: 7,
          background: v('surface'),
          transition: 'left .15s',
        }}
      />
    </span>
  );
}
