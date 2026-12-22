import React from 'react';
import { Modal, Pressable } from 'ugly-app/client';
import { useRouter } from '../../router';
import { choices, usePreference, savePreference } from './preferences';
import { DISPLAY, harnessColors, themeVars, useHarnessMode, v } from './theme';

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
      <img
        src="/icon.png"
        alt=""
        width={32}
        height={32}
        style={{ borderRadius: 7 }}
      />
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
  const mode = useHarnessMode();
  const dark = mode === 'dark';
  const colors = harnessColors[mode];
  const router = useRouter();
  const preference = usePreference('theme');
  return (
    <Pressable
      data-id="proof-theme"
      aria-label={`Choose theme, ${preference}`}
      onPress={() => {
        const popup = router.openPopup(
          <Modal
            title="Theme"
            data-id="theme-picker"
            className="proof-theme-dialog"
            width={340}
            onClose={() => {
              popup.hide();
            }}
          >
            {/* The portal is outside the page's theme scope. Paint the entire
                dialog, including the title and close button, with the same palette. */}
            <style>{`.proof-theme-dialog {
              background: ${colors.surface};
              color: ${colors.text};
              --app-border: ${colors.line};
              color-scheme: ${mode};
            }`}</style>
            <div
              style={{
                ...themeVars(mode),
                display: 'grid',
                gap: 4,
              }}
            >
              {choices.theme.map((value) => (
                <Pressable
                  as="button"
                  data-id={'theme-' + value}
                  key={value}
                  aria-pressed={value === preference}
                  onPress={() => {
                    savePreference('theme', value);
                    popup.hide();
                  }}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    padding: '12px 14px',
                    borderRadius: 10,
                    border: 0,
                    boxShadow: 'none',
                    color: v('text'),
                    background:
                      value === preference ? v('accentSoft') : 'transparent',
                  }}
                >
                  {value}
                  {value === preference && <span aria-hidden="true">✓</span>}
                </Pressable>
              ))}
            </div>
          </Modal>,
          { mode: 'transient' },
        );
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
