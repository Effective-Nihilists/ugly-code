import React from 'react';
import { Pressable } from 'ugly-app/client';
import { savePreference } from './preferences';
import { DISPLAY, useHarnessMode, v } from './theme';

export function ProofBrand(): React.ReactElement {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 12,
        fontFamily: DISPLAY,
        fontSize: 24,
        letterSpacing: '-.045em',
        fontWeight: 700,
      }}
    >
      <svg
        width="32"
        height="30"
        viewBox="0 0 32 30"
        aria-hidden="true"
        fill={v('accent')}
      >
        <path d="M1 5h8v11c0 4 5 4 5 0V7h-2V5h8v16h-6v-2C11 24 3 22 3 16V7H1Z" />
        <path d="M30 15h-3c-1-5-5-3-5 3 0 6 4 7 7 3l2 1c-4 8-15 5-15-4 0-7 8-10 14-7Z" />
      </svg>
      Ugly Code
    </span>
  );
}

export function ProofRibbon(): React.ReactElement {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 -22 300 172"
      fill="none"
      style={{
        width: 'clamp(76px,14vw,180px)',
        maxHeight: '1.35em',
        color: v('accent'),
        flexShrink: 0,
      }}
    >
      <g transform="rotate(-10 150 64)">
        {Array.from({ length: 16 }, (_, i) => {
          const y = i - 7.5;
          return (
            <path
              key={i}
              stroke="currentColor"
              strokeWidth=".9"
              d={`M150 ${64 + y} C230 ${-20 + y * 1.7} 284 ${21 + y * 2} 282 ${58 + y * 2} C280 ${111 + y * 1.8} 210 ${110 + y * 1.5} 150 ${64 - y} C90 ${18 - y * 1.5} 20 ${17 - y * 1.8} 18 ${70 - y * 2} C16 ${107 - y * 2} 70 ${148 - y * 1.7} 150 ${64 + y}Z`}
            />
          );
        })}
      </g>
    </svg>
  );
}

export function ThemeToggle(): React.ReactElement {
  const dark = useHarnessMode() === 'dark';
  const next = dark ? 'Light' : 'Dark';
  return (
    <Pressable
      data-id="proof-theme"
      aria-label={`Switch to ${next.toLowerCase()} mode`}
      onPress={() => {
        savePreference('theme', next);
      }}
      style={{
        width: 44,
        height: 44,
        display: 'grid',
        placeItems: 'center',
        background: 'transparent',
        color: v('text'),
        border: 0,
      }}
    >
      <svg
        aria-hidden="true"
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      >
        {dark ? (
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
          </>
        ) : (
          <path d="M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z" />
        )}
      </svg>
    </Pressable>
  );
}
