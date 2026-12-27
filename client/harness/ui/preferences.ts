import { useSyncExternalStore } from 'react';

// The first option is the existing behavior on a device without saved settings.
export const choices = {
  theme: ['Auto', 'Light', 'Dark'],
  text: ['15', '13', '17', '19'],
  code: ['12.5', '14', '16'],
  agent: ['Last used', 'Claude', 'Codex'],
  filter: ['All', 'Favorites', 'Running', 'Largest'],
  enter: ['New line', 'Send'],
  suggestions: ['On', 'Off'],
  runningAgents: ['Expanded', 'Collapsed'],
} as const;
export type Preference = keyof typeof choices;
const key = (id: Preference) => 'ugly-code:preference:' + id;
const changed = 'ugly-code:preference-changed';

export function readPreference<K extends Preference>(
  id: K,
): (typeof choices)[K][number] {
  try {
    const value = localStorage.getItem(key(id));
    const options: readonly string[] = choices[id];
    if (value && options.includes(value))
      return value as (typeof choices)[K][number];
  } catch {
    /* Storage may be unavailable in a private window. */
  }
  return choices[id][0];
}

export function savePreference(id: Preference, value: string): void {
  localStorage.setItem(key(id), value);
  window.dispatchEvent(new Event(changed));
}

function subscribe(update: () => void): () => void {
  window.addEventListener('storage', update);
  window.addEventListener(changed, update);
  return () => {
    window.removeEventListener('storage', update);
    window.removeEventListener(changed, update);
  };
}

export function usePreference<K extends Preference>(id: K) {
  const read = () => readPreference(id);
  return useSyncExternalStore(subscribe, read, read);
}
