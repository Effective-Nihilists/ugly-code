// Visual tokens for the harness UI (from the canvas). Light by default; follows
// Studio's resolved theme (the `data-theme` attribute Studio writes on <html>,
// falling back to the OS scheme). No network font: Geist is used when the host
// has it installed, otherwise the system sans.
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
    bg: '#F6F6F3',
    surface: '#FFFFFF',
    raised: '#F0F0EC',
    line: '#E8E7E2',
    text: '#1A1A1E',
    muted: '#64646C',
    accent: '#4F46E5',
    accentText: '#FFFFFF',
    accentSoft: '#EEEDFD',
    warn: '#A14A06',
    warnSoft: '#FDF3E1',
    ok: '#157A3A',
    del: '#B42318',
  },
  dark: {
    bg: '#111113',
    surface: '#19191C',
    raised: '#232327',
    line: '#2B2B30',
    text: '#EDEDEF',
    muted: '#A3A3AB',
    accent: '#8B85FF',
    accentText: '#0E0D1A',
    accentSoft: '#25234A',
    warn: '#F5B454',
    warnSoft: '#2A2113',
    ok: '#6BD68E',
    del: '#FF8F86',
  },
};

export const SANS =
  "Geist, Inter, system-ui, -apple-system, 'Segoe UI', sans-serif";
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
    '--app-primary': c.accent,
    '--app-foreground': c.text,
  };
  for (const [k, v] of Object.entries(c)) vars[`--h-${k}`] = v;
  return vars;
}

export const v = (t: ColorToken): string => `var(--h-${t})`;
