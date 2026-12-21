import React from 'react';
import { Input, Modal, Pressable } from 'ugly-app/client';
import { nativePlatform } from 'ugly-app/native';
import { isDesktopShell } from '../../lib/homeView';
import { useRouter } from '../../router';
import { GlassTabs } from './GlassTabs';
import {
  choices,
  type Preference,
  savePreference,
  usePreference,
} from './preferences';
import { SANS, themeVars, useHarnessMode } from './theme';
import './AppSettings.css';

interface Row {
  id: Preference;
  name: string;
  description: string;
  keywords?: string;
}
const sections: { name: string; rows: Row[] }[] = [
  {
    name: 'Appearance',
    rows: [
      {
        id: 'theme',
        name: 'Theme',
        description: 'Auto follows Studio or your device.',
        keywords: 'color system mode',
      },
      {
        id: 'text',
        name: 'Message text size',
        description: 'Size of your messages and agent replies in pixels.',
        keywords: 'chat font',
      },
      {
        id: 'code',
        name: 'Code block size',
        description: 'Text size in code blocks in chat.',
        keywords: 'font snippet',
      },
    ],
  },
  {
    name: 'Sessions',
    rows: [
      {
        id: 'agent',
        name: 'Default agent',
        description:
          'Choose which agent is selected when you start a new session.',
      },
      {
        id: 'filter',
        name: 'Sessions filter',
        description:
          'Choose the initial view when you open Sessions on desktop.',
        keywords: 'home list sort',
      },
    ],
  },
  {
    name: 'Chat',
    rows: [
      {
        id: 'enter',
        name: 'Enter key',
        description:
          'When Enter sends, use Shift + Enter for a new line. Command or Ctrl + Enter always sends.',
        keywords: 'keyboard shortcut return',
      },
      {
        id: 'suggestions',
        name: 'Prompt suggestions',
        description:
          'Show suggestions from the agent when the message box is empty.',
        keywords: 'autocomplete tab',
      },
    ],
  },
];
function PreferenceRow({ row }: { row: Row }): React.ReactElement {
  const value = usePreference(row.id);
  const [error, setError] = React.useState(false);
  const options: readonly string[] =
    row.id === 'text'
      ? [...choices.text].sort((a, b) => Number(a) - Number(b))
      : choices[row.id];
  return (
    <div className="uc-setting">
      <div>
        <strong>{row.name}</strong>
        <p>{row.description}</p>
        {error && <p role="alert">Could not save on this device.</p>}
      </div>
      <div
        className="uc-options"
        style={{
          width: row.id === 'filter' ? 320 : options.length === 2 ? 150 : 230,
        }}
      >
        <GlassTabs
          tabs={options.map((key) => ({ key, label: key }))}
          selected={value}
          idPrefix={'preference-' + row.id + '-'}
          ariaLabel={row.name}
          embedded
          onSelect={(next) => {
            try {
              savePreference(row.id, next);
              setError(false);
            } catch {
              setError(true);
            }
          }}
        />
      </div>
    </div>
  );
}
function AppSettings({ onClose }: { onClose: () => void }): React.ReactElement {
  const mode = useHarnessMode();
  const [section, setSection] = React.useState('Appearance');
  const [query, setQuery] = React.useState('');
  const terms = query.toLowerCase().trim().split(/\s+/);
  const searching = !!query.trim();
  const desktop = isDesktopShell(nativePlatform());
  const matches = sections
    .map(({ name, rows }) => ({
      name,
      rows: rows.filter((row) => {
        if (row.id === 'filter' && !desktop) return false;
        if (!searching) return name === section;
        const content = [
          name,
          row.name,
          row.description,
          row.keywords,
          ...choices[row.id],
        ]
          .join(' ')
          .toLowerCase();
        return terms.every((term) => content.includes(term));
      }),
    }))
    .filter((group) => group.rows.length);
  const text = usePreference('text');
  const code = usePreference('code');
  const root = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (window.matchMedia('(pointer:fine)').matches)
      root.current?.querySelector('input')?.focus();
  }, []);
  return (
    <Modal
      onClose={onClose}
      data-id="app-settings"
      width="min(880px,92vw)"
      className="uc-settings-modal"
    >
      <div
        className="uc-settings"
        ref={root}
        style={{ ...themeVars(mode), fontFamily: SANS }}
        aria-label="App settings"
        role="region"
      >
        <nav aria-label="Settings sections">
          <div className="uc-search">
            <svg
              aria-hidden="true"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <circle cx="10" cy="10" r="7" />
              <path d="m15 15 6 6" />
            </svg>
            <Input
              data-id="settings-search"
              label="Search settings"
              placeholder="Search settings"
              value={query}
              onChange={setQuery}
            />
          </div>
          <div className="uc-sections">
            {sections.map((s) => (
              <Pressable
                as="button"
                key={s.name}
                data-id={'settings-section-' + s.name}
                aria-label={s.name}
                aria-current={
                  section === s.name && !searching ? 'page' : undefined
                }
                onPress={() => {
                  setSection(s.name);
                  setQuery('');
                }}
              >
                {s.name}
              </Pressable>
            ))}
          </div>
        </nav>
        <section>
          <header>
            <h2>{searching ? 'Search results' : section}</h2>
            <Pressable
              as="button"
              data-id="app-settings-close"
              aria-label="Close settings"
              onPress={onClose}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 20 20"
                stroke="currentColor"
                strokeWidth="1.6"
                aria-hidden="true"
              >
                <path d="m4 4 12 12M4 16 16 4" />
              </svg>
            </Pressable>
          </header>
          <div className="uc-settings-body" key={searching ? query : section}>
            {matches.length === 0 && (
              <p role="status">No matching settings. Try another search.</p>
            )}
            {matches.map((group) => (
              <div key={group.name}>
                {searching && <h3>{group.name}</h3>}
                {group.rows.map((row) => (
                  <PreferenceRow key={row.id} row={row} />
                ))}
              </div>
            ))}
            {!searching && section === 'Appearance' && (
              <div className="uc-preview" style={{ fontSize: Number(text) }}>
                <div>Here’s how a reply looks in chat.</div>
                <pre style={{ fontSize: Number(code) }}>
                  <span>const</span> message = <b>'Hello, world!'</b>;
                </pre>
              </div>
            )}
          </div>
          <footer>Settings are saved on this device.</footer>
        </section>
      </div>
    </Modal>
  );
}

export function openAppSettings(router: ReturnType<typeof useRouter>): void {
  const popup = router.openPopup(
    <AppSettings
      onClose={() => {
        popup.hide();
      }}
    />,
    { mode: 'transient' },
  );
}
export function SettingsButton({
  id,
  onClose,
  label = false,
}: {
  id: string;
  onClose?: () => void;
  label?: boolean;
}): React.ReactElement {
  const router = useRouter();
  return (
    <div className={'uc-settings-button' + (label ? ' labeled' : '')}>
      <Pressable
        as="button"
        data-id={id}
        aria-label="App settings"
        onPress={() => {
          onClose?.();
          openAppSettings(router);
        }}
      >
        <svg
          width="18"
          height="18"
          aria-hidden="true"
          viewBox="0 0 24 24"
          stroke="currentColor"
          fill="none"
          strokeWidth="1.8"
          strokeLinejoin="round"
        >
          <path d="m10 2-.6 2.4-2 .99L5 4.7 2.8 8.4l1.8 1.8v3.6l-1.8 1.8L5 19.3l2.4-.7 2 1L10 22h4l.6-2.4 2-1 2.4.7 2.2-3.7-1.8-1.8v-3.6l1.8-1.8L19 4.7l-2.4.7-2-1L14 2Z" />
          <circle cx="12" cy="12" r="3.5" />
        </svg>
        {label && 'App settings'}
      </Pressable>
    </div>
  );
}
