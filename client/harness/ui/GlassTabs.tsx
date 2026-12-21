// Shared tabs keep the selected view underlined and arrow-key navigation local.
import React from 'react';
import { v, type HarnessMode } from './theme';

const STYLE = `
.gt-tab:focus-visible{outline:2px solid var(--h-accent);outline-offset:-3px}
.gt-tab[aria-disabled=false]:hover{color:var(--h-accent)!important}
`;

export function glassBand(mode: HarnessMode): React.CSSProperties {
  return {
    background: v('surface'),
    border: '1px solid ' + v('line'),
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
  const at = Math.max(
    0,
    tabs.findIndex((t) => t.key === selected),
  );
  const refs = React.useRef<(HTMLDivElement | null)[]>([]);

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
        boxSizing: 'border-box',
      }}
    >
      <style>{STYLE}</style>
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
              color: on ? v('accent') : v('muted'),
              boxShadow: on ? 'inset 0 -2px ' + v('accent') : undefined,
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
