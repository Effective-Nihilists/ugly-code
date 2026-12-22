// Proof follows the host appearance unless the session UI has an explicit preference.
import { usePreference } from './preferences';
import React from 'react';

export type ColorToken =
  | 'bg'
  | 'surface'
  | 'raised'
  | 'line'
  | 'text'
  | 'muted'
  | 'accent'
  | 'accentText'
  | 'accentSoft'
  | 'warn'
  | 'warnSoft'
  | 'ok'
  | 'del';

export const harnessColors: {
  light: Record<ColorToken, string>;
  dark: Record<ColorToken, string>;
} = {
  light: {
    bg: '#fcf9f3',
    surface: '#fffdf9',
    raised: '#f3eee6',
    line: '#ded6ca',
    text: '#331b22',
    muted: '#735e61',
    accent: '#931d35',
    accentText: '#fff7e9',
    accentSoft: '#f4e3e2',
    warn: '#865013',
    warnSoft: '#fbefd7',
    ok: '#22652e',
    del: '#b32723',
  },
  dark: {
    bg: '#1c191a',
    surface: '#242122',
    raised: '#2e292a',
    line: '#453b3d',
    text: '#f7eade',
    muted: '#c5afae',
    accent: '#f2a3ad',
    accentText: '#30131a',
    accentSoft: '#462c32',
    warn: '#efc18c',
    warnSoft: '#382e24',
    ok: '#99d6a8',
    del: '#ff9586',
  },
};

export const DISPLAY = 'Georgia, Cambria, serif';
export const SANS =
  "'Helvetica Neue', Arial, system-ui, -apple-system, 'Segoe UI', sans-serif";
export const MONO = "'Geist Mono', ui-monospace, 'SF Mono', Menlo, monospace";

export const SHADOW = {
  light: '0 1px 2px rgba(20,20,30,.04), 0 10px 30px rgba(20,20,30,.06)',
  dark: '0 1px 2px rgba(0,0,0,.3), 0 10px 30px rgba(0,0,0,.35)',
};

export type HarnessMode = 'light' | 'dark';

function readMode(): HarnessMode {
  if (typeof document !== 'undefined') {
    const t = document.documentElement.dataset.theme;
    if (t === 'dark' || t === 'vim') return 'dark';
    if (t === 'light' || t === 'cosmic-latte') return 'light';
  }
  if (
    typeof window !== 'undefined' &&
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- non-browser runtimes can lack matchMedia
    window.matchMedia?.('(prefers-color-scheme: dark)').matches
  ) {
    return 'dark';
  }
  return 'light';
}

/** Current mode, live: tracks Studio's data-theme attribute. */
export function useHarnessMode(): HarnessMode {
  const preference = usePreference('theme');
  const [mode, setMode] = React.useState<HarnessMode>(readMode);
  React.useEffect(() => {
    const obs = new MutationObserver(() => {
      setMode(readMode());
    });
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => {
      obs.disconnect();
    };
  }, []);
  return preference === 'Auto'
    ? mode
    : preference === 'Dark'
      ? 'dark'
      : 'light';
}

/** CSS custom properties for a mode, to spread on a root element's style. */
export function themeVars(mode: HarnessMode): React.CSSProperties {
  const c = harnessColors[mode];
  const vars: Record<string, string> = {
    '--h-shadow': SHADOW[mode],
    '--h-tab-bg': mode === 'dark' ? '#a52e49' : harnessColors.light.accent,
    '--h-tab-text': harnessColors.light.accentText,
    '--accent': c.accent,
    '--on-accent': c.accentText,
    '--accent-dim': c.accentSoft,
    '--app-primary-20': c.accentSoft,
    // Framework buttons use white labels. Keep that fill dark in both modes.
    '--app-primary': harnessColors.light.accent,
    '--app-on-primary': harnessColors.light.accentText,
    '--app-primary-rgb': '147,29,53',
    '--app-background': c.surface,
    '--app-secondary': c.raised,
    '--app-border': c.line,
    '--app-error': harnessColors.light.del,
    '--app-font-body': SANS,
    '--font-heading': DISPLAY,
    '--text-primary': c.text,
    '--text-secondary': c.muted,
    '--bg-primary': c.surface,
    '--bg-secondary': c.raised,
    '--border': c.line,
    'colorScheme': mode,
    '--app-foreground': c.text,
  };
  for (const [k, v] of Object.entries(c)) vars[`--h-${k}`] = v;
  return vars;
}

export const v = (t: ColorToken): string => `var(--h-${t})`;
