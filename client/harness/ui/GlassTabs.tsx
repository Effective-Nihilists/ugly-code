// A frosted-glass segmented control: a pill springs to the selected segment and
// stretches like a drop on the way (after ugly-news's phone tab bar), held still
// under prefers-reduced-motion. Tabs keep tablist/tab semantics, arrow-key moves
// and a `${idPrefix}${key}` data-id per segment.
//
// The framework Pressable always forces role=button, so the segments are plain
// elements with the tab role, click and keyboard handling of their own.
import React from 'react';
import { useHarnessMode, v } from './theme';

const STYLE = `
.gt-pill{transition:transform .5s cubic-bezier(.3,1.5,.45,1)}
.gt-pill.gt-moving{animation:gt-flow .55s ease-out}
@keyframes gt-flow{from{scale:1 1}25%{scale:1.18 .86}55%{scale:.96 1.05}78%{scale:1.02 .98}to{scale:1 1}}
.gt-tab{transition:color .25s}
.gt-tab:focus-visible{outline:2px solid var(--h-accent);outline-offset:-3px;border-radius:999px}
.gt-tab:active .gt-label{transform:scale(.94)}
.gt-label{display:inline-block;transition:transform .15s}
@media (prefers-reduced-motion: reduce){.gt-pill{transition:none}.gt-pill.gt-moving{animation:none}}
`;

const GLASS = {
  light: {
    band: 'rgba(236,236,231,.62)',
    edge: 'rgba(20,20,30,.07)',
    inner:
      'inset 0 1px 0 rgba(255,255,255,.9), 0 1px 2px rgba(20,20,30,.04), 0 6px 18px rgba(20,20,30,.05)',
    pill: '#FFFFFF',
    pillShadow: '0 1px 2px rgba(20,20,30,.10), 0 4px 14px rgba(20,20,30,.08)',
  },
  dark: {
    band: 'rgba(40,40,46,.55)',
    edge: 'rgba(255,255,255,.08)',
    inner: 'inset 0 1px 0 rgba(255,255,255,.06), 0 6px 18px rgba(0,0,0,.3)',
    pill: 'rgba(255,255,255,.12)',
    pillShadow: '0 1px 2px rgba(0,0,0,.3), 0 4px 14px rgba(0,0,0,.25)',
  },
} as const;

export function glassBand(mode: keyof typeof GLASS): React.CSSProperties {
  const g = GLASS[mode];
  return {
    background: g.band,
    backdropFilter: 'blur(18px) saturate(1.8)',
    WebkitBackdropFilter: 'blur(18px) saturate(1.8)',
    border: `1px solid ${g.edge}`,
    boxShadow: g.inner,
  };
}

export interface GlassTab<K extends string> {
  key: K;
  label: string;
  /** Accessible name when it differs from the label. */
  ariaLabel?: string;
}

export function GlassTabs<K extends string>({
  tabs,
  selected,
  onSelect,
  idPrefix,
  ariaLabel,
  height = 40,
  embedded = false,
  disabled = false,
  'data-id': dataId,
}: {
  'tabs': readonly GlassTab<K>[];
  'selected': K;
  'onSelect': (k: K) => void;
  /** data-id of a segment is `${idPrefix}${key}`. */
  'idPrefix': string;
  'ariaLabel': string;
  'height'?: number;
  'embedded'?: boolean;
  'disabled'?: boolean;
  'data-id'?: string;
}): React.ReactElement {
  const mode = useHarnessMode();
  const g = GLASS[mode];
  const at = Math.max(
    0,
    tabs.findIndex((t) => t.key === selected),
  );
  const refs = React.useRef<(HTMLDivElement | null)[]>([]);

  // The drop-like stretch plays on a change of tab, not on the first paint.
  const [moving, setMoving] = React.useState(false);
  const first = React.useRef(true);
  React.useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setMoving(true);
    const t = setTimeout(() => {
      setMoving(false);
    }, 600);
    return () => {
      clearTimeout(t);
      setMoving(false);
    };
  }, [at]);

  const move = (to: number): void => {
    const n = tabs.length;
    const i = ((to % n) + n) % n;
    onSelect(tabs[i].key);
    refs.current[i]?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      {...(dataId !== undefined ? { 'data-id': dataId } : {})}
      style={{
        position: 'relative',
        display: 'flex',
        height,
        padding: 4,
        boxSizing: 'border-box',
        borderRadius: height / 2,
        ...(embedded ? {} : glassBand(mode)),
      }}
    >
      <style>{STYLE}</style>
      <div
        aria-hidden="true"
        className={moving ? 'gt-pill gt-moving' : 'gt-pill'}
        style={{
          position: 'absolute',
          top: 4,
          bottom: 4,
          left: 4,
          width: `calc((100% - 8px) / ${tabs.length})`,
          transform: `translateX(${at * 100}%)`,
          pointerEvents: 'none',
        }}
      >
        <span
          style={{
            display: 'block',
            width: '100%',
            height: '100%',
            borderRadius: (height - 8) / 2,
            background: g.pill,
            boxShadow: g.pillShadow,
          }}
        />
      </div>
      {tabs.map((t, i) => {
        const on = i === at;
        return (
          <div
            key={t.key}
            ref={(el) => {
              refs.current[i] = el;
            }}
            role="tab"
            className="gt-tab"
            aria-selected={on}
            {...(t.ariaLabel !== undefined
              ? { 'aria-label': t.ariaLabel }
              : {})}
            aria-disabled={disabled}
            tabIndex={on && !disabled ? 0 : -1}
            data-id={`${idPrefix}${t.key}`}
            onClick={() => {
              if (!disabled) onSelect(t.key);
            }}
            onKeyDown={(e) => {
              if (disabled) return;
              if (e.key === 'ArrowRight') move(i + 1);
              else if (e.key === 'ArrowLeft') move(i - 1);
              else if (e.key === 'Home') move(0);
              else if (e.key === 'End') move(tabs.length - 1);
              else if (e.key === 'Enter' || e.key === ' ') onSelect(t.key);
              else return;
              e.preventDefault();
            }}
            style={{
              position: 'relative',
              flex: '1 1 0',
              minWidth: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: embedded ? 0 : '0 14px',
              fontSize: embedded ? 'clamp(11px, 3.5vw, 13.5px)' : 13.5,
              fontWeight: on ? 600 : 500,
              color: on ? v('text') : v('muted'),
              cursor: 'pointer',
              userSelect: 'none',
              whiteSpace: 'nowrap',
            }}
          >
            <span
              className="gt-label"
              style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
            >
              {t.label}
            </span>
          </div>
        );
      })}
    </div>
  );
}
