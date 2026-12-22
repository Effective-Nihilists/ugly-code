// Shared tabs slide a rounded background behind the selected tab.
import React from 'react';
import { v, type HarnessMode } from './theme';

const TAB_RADIUS = 8;
const STYLE = `
.gt-pill{position:absolute;inset:0 auto 0 0;pointer-events:none;transition:transform .5s cubic-bezier(.3,1.5,.45,1)}
.gt-pill>span{display:block;height:100%;border-radius:${TAB_RADIUS}px;background:var(--h-tab-bg)}
.gt-track{
  background:var(--h-raised);
  isolation:isolate;
  border-radius:${TAB_RADIUS}px;
  box-shadow:inset 0 1px 3px light-dark(#34192326,#0008),inset 0 0 0 1px light-dark(#3419230a,#0002);
}
.gt-track>.gt-pill>span{
  margin:2px 3px 4px;
  height:calc(100% - 6px);
  box-shadow:
    inset 0 1px 0 #ffffff38,
    inset 0 -1px 0 #45051866,
    0 1px 2px light-dark(#350c19a6,#000c),
    0 3px 6px light-dark(#350c1961,#000a);
}
.gt-tab{transition:color .25s}
@keyframes gt-flow{from{scale:1 1}25%{scale:1.18 .86}55%{scale:.96 1.05}78%{scale:1.02 .98}to{scale:1 1}}
@media (prefers-reduced-motion: no-preference){.gt-pill .gt-moving{animation:gt-flow .55s ease-out}}
@media (prefers-reduced-motion: reduce){.gt-pill,.gt-tab{transition:none}}
.gt-tab:focus-visible{outline:2px solid currentColor;outline-offset:-4px;border-radius:${TAB_RADIUS}px}
.gt-tab[aria-selected=false][aria-disabled=false]:hover{color:var(--h-accent)!important}
`;

export function glassBand(mode: HarnessMode): React.CSSProperties {
  return {
    background: 'color-mix(in srgb, var(--h-surface) 82%, transparent)',
    backdropFilter: 'blur(14px)',
    WebkitBackdropFilter: 'blur(14px)',
    boxShadow: mode === 'dark' ? 'none' : 'var(--h-shadow)',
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
  showTrack = false,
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
  'showTrack'?: boolean;
  'disabled'?: boolean;
  'data-id'?: string;
}): React.ReactElement {
  const at = Math.max(
    0,
    tabs.findIndex((t) => t.key === selected),
  );
  const refs = React.useRef<(HTMLDivElement | null)[]>([]);

  // Keep the track mounted for translation. Restart the stretch only on selection.
  const indicator = React.useRef<HTMLSpanElement>(null);
  const previous = React.useRef(at);
  React.useLayoutEffect(() => {
    if (previous.current !== at) {
      previous.current = at;
      indicator.current?.classList.add('gt-moving');
    }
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
      className={showTrack ? 'gt-track' : undefined}
      aria-label={ariaLabel}
      {...(dataId !== undefined ? { 'data-id': dataId } : {})}
      style={{
        position: 'relative',
        display: 'flex',
        height,
        overflow: 'clip',
        boxSizing: 'border-box',
      }}
    >
      <style>{STYLE}</style>
      <div
        aria-hidden="true"
        className="gt-pill"
        style={{
          width: `calc(100% / ${tabs.length})`,
          transform: `translateX(${at * 100}%)`,
        }}
      >
        <span key={at} ref={indicator} />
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
              padding: embedded ? 0 : '0 6px',
              fontSize: embedded ? 'clamp(11px, 3.5vw, 13.5px)' : 13.5,
              fontWeight: on ? 600 : 500,
              color: on ? 'var(--h-tab-text)' : v('muted'),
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
