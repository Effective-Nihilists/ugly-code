import React from 'react';
import { Button } from 'ugly-app/client';
import type { UsageInfo } from '../../../shared/harness/types';
import { ActivitySpinner } from '../../ActivitySpinner';
import { v } from './theme';

export function ContextGauge({
  usage,
  busy,
  onCompact,
}: {
  usage: UsageInfo;
  busy: boolean;
  onCompact: () => void;
}) {
  const { contextPct, contextTokens, contextWindow } = usage;
  const percent = Math.min(100, Math.max(0, Math.round(contextPct ?? 0)));
  const color = v(percent >= 90 ? 'accent' : percent >= 70 ? 'warn' : 'muted');
  const tip = React.useId();
  const [visible, show] = React.useState(false);
  const hold = React.useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const held = React.useRef(false);
  const clear = () => {
    clearTimeout(hold.current);
  };
  React.useEffect(() => clear, []);
  React.useEffect(() => {
    if (!visible) return;
    const hide = () => {
      show(false);
    };
    document.addEventListener('pointerdown', hide);
    return () => {
      document.removeEventListener('pointerdown', hide);
    };
  }, [visible]);
  return (
    <span
      style={{
        position: 'relative',
        flexShrink: 0,
        display: 'flex',
        touchAction: 'manipulation',
        WebkitTouchCallout: 'none',
      }}
      onMouseEnter={() => {
        show(true);
      }}
      onMouseLeave={() => {
        show(false);
      }}
      onFocus={(e) => {
        if (e.target.matches(':focus-visible')) show(true);
      }}
      onBlur={() => {
        show(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') show(false);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
      }}
      onPointerDown={(e) => {
        clear();
        held.current = false;
        show(false);
        if (e.pointerType !== 'mouse')
          hold.current = setTimeout(() => {
            held.current = true;
            show(true);
          }, 450);
      }}
      onPointerUp={clear}
      onPointerLeave={clear}
      onPointerCancel={() => {
        clear();
        show(false);
      }}
    >
      <Button
        variant="ghost"
        data-id="compact-context"
        aria-label="Compact context"
        aria-describedby={tip}
        disabled={busy}
        onClick={() => {
          if (held.current) {
            held.current = false;
            return;
          }
          show(false);
          onCompact();
        }}
        style={{ width: 38, height: 38, padding: 0, color }}
      >
        {busy ? (
          <ActivitySpinner size={22} label="Compacting context" />
        ) : (
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <circle
              cx="12"
              cy="12"
              r="10"
              stroke={v('line')}
              strokeWidth="2.6"
            />
            <circle
              cx="12"
              cy="12"
              r="10"
              transform="rotate(-90 12 12)"
              stroke="currentColor"
              strokeWidth="2.6"
              strokeLinecap="round"
              pathLength="100"
              strokeDasharray="100"
              strokeDashoffset={100 - percent}
              opacity={percent ? 1 : 0}
              style={{
                transition: 'stroke-dashoffset 420ms ease, stroke 180ms ease',
              }}
            />
            <path
              d="M7 7l3.5 3.5M7 10.5h3.5V7M17 17l-3.5-3.5m3.5 0h-3.5V17"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </Button>
      <span
        role="tooltip"
        id={tip}
        hidden={!visible}
        style={{
          position: 'absolute',
          right: 0,
          bottom: 'calc(100% + 8px)',
          width: 'min(242px,68vw)',
          zIndex: 5,
          borderRadius: 10,
          boxShadow: 'var(--h-shadow)',
          border: '1px solid ' + v('line'),
          background: v('surface'),
          padding: '10px 12px',
          color: v('text'),
          fontSize: 13,
          lineHeight: 1.45,
          pointerEvents: 'none',
        }}
      >
        <strong>Compact context</strong>
        <br />
        {contextPct === undefined
          ? 'Usage unavailable'
          : String(percent) + '% used'}
        {contextTokens !== undefined &&
          contextWindow !== undefined &&
          ' · ' +
            contextTokens.toLocaleString() +
            ' of ' +
            contextWindow.toLocaleString() +
            ' tokens'}
        <span style={{ display: 'block', marginTop: 4, color: v('muted') }}>
          Summarize earlier messages to free up space.
        </span>
      </span>
    </span>
  );
}
