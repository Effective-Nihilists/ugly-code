// New-session popup: pick the agent (Claude or Codex) and a folder (a repo found
// on this computer, or any folder via the browser), then Home navigates to the
// session page, which opens the proxy (Home never calls openProxy itself).
// Listing and the repo scan run in the harness-index task; the last folder and
// agent used are kept in ~/.ugly-code/new-session.json (spec ruling 16).
import { readPreference } from './preferences';
import React from 'react';
import { Button, Input, Modal, Pressable, ScrollView } from 'ugly-app/client';
import type {
  FindReposReply,
  FoundRepo,
} from '../../../shared/harness/folderSchemas';
import type { HarnessKind } from '../../../shared/harness/types';
import { detectClaudeCli } from '../../studio/agent/claudeCliDetect';
import { detectCodexCli } from '../../studio/agent/codexCliDetect';
import type { FolderListing } from '../index/folderClient';
import {
  crumbs,
  expandTyped,
  filterRepos,
  harnessPickCopy,
  parentPath,
  tildify,
} from './folderPickerModel';
import { GlassTabs } from './GlassTabs';
import { localFolderSource, type FolderSource } from './sources';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

export interface NewSessionPopupProps {
  /** A known session folder, used only to help find the Claude binary. */
  root: string | null;
  /** Open on this folder and agent instead of the last ones used. */
  pickLabel?: string;
  initial?: { cwd: string; harness?: HarnessKind };
  /** `harness` absent: Claude. A new Codex session gets h=codex in its route. */
  onStart: (cwd: string, harness?: HarnessKind) => void;
  onClose: () => void;
  /** Where folders come from; defaults to this computer. */
  folders?: FolderSource;
}

const REFRESH_POLL_MS = 2500;

const FIELD_CSS = `
.nsp-field input {
  width: 100%; box-sizing: border-box; height: 36px; padding: 0 12px;
  border-radius: 10px; border: 1px solid var(--h-line); background: var(--h-bg);
  color: var(--h-text); font: inherit; font-size: 13.5px; outline: none;
}
.nsp-field input::placeholder { color: var(--h-muted); }
.nsp-field input:focus { border-color: var(--h-accent); box-shadow: 0 0 0 3px var(--h-accentSoft); }
.nsp-row:hover { background: var(--h-raised); }
`;

function FolderIcon({ repo }: { repo: boolean }): React.ReactElement {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      style={{ flex: 'none' }}
    >
      <path
        d="M1.5 4.5a1.5 1.5 0 0 1 1.5-1.5h3l1.5 1.5H13a1.5 1.5 0 0 1 1.5 1.5v5.5A1.5 1.5 0 0 1 13 13H3a1.5 1.5 0 0 1-1.5-1.5z"
        fill={repo ? v('accentSoft') : 'none'}
        stroke={repo ? v('accent') : v('muted')}
        strokeWidth="1.2"
      />
    </svg>
  );
}

function RepoBadge({ branch }: { branch?: string }): React.ReactElement {
  return (
    <span
      style={{
        flex: 'none',
        maxWidth: 160,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        fontFamily: MONO,
        fontSize: 11,
        lineHeight: '18px',
        padding: '0 7px',
        borderRadius: 9,
        background: v('accentSoft'),
        color: v('accent'),
      }}
    >
      {branch !== undefined ? `git · ${branch}` : 'git'}
    </span>
  );
}

function SectionTitle({
  children,
  aside,
}: {
  children: React.ReactNode;
  aside?: React.ReactNode;
}): React.ReactElement {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
      <h3 style={{ margin: 0, fontSize: 13, fontWeight: 600 }}>{children}</h3>
      {aside !== undefined && (
        <span style={{ fontSize: 12, color: v('muted') }}>{aside}</span>
      )}
    </div>
  );
}

const listBox: React.CSSProperties = {
  border: `1px solid ${v('line')}`,
  borderRadius: 12,
  background: v('surface'),
  overflow: 'hidden',
};

const rowStyle = (selected: boolean): React.CSSProperties => ({
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  padding: '7px 12px',
  minHeight: 34,
  boxSizing: 'border-box',
  fontSize: 13.5,
  background: selected ? v('accentSoft') : undefined,
});

const iconBtn: React.CSSProperties = {
  width: 32,
  height: 32,
  borderRadius: 9,
  border: `1px solid ${v('line')}`,
  background: v('surface'),
  color: v('text'),
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: 15,
};

export function NewSessionPopup({
  root,
  initial,
  pickLabel,
  onStart,
  onClose,
  folders = localFolderSource,
}: NewSessionPopupProps): React.ReactElement {
  const mode = useHarnessMode();
  // Another computer's folders: that computer looks for the agent's CLI when it starts.
  const local = !pickLabel && folders === localFolderSource;
  const preferred = readPreference('agent');
  const [harness, setHarness] = React.useState<HarnessKind>(
    initial?.harness ?? (preferred === 'Codex' ? 'codex' : 'claude'),
  );
  const picked = React.useRef(
    initial?.harness !== undefined || preferred !== 'Last used',
  );
  const initialCwd = initial?.cwd;
  // Per agent: its CLI path, null when missing, 'remote' for another computer, undefined while looking.
  const [clis, setClis] = React.useState<
    Partial<Record<HarnessKind, string | null>>
  >({});
  const cli = clis[harness];
  // The folder lists stay up while a switch looks for the other CLI.
  const ready = Object.keys(clis).length > 0;
  const copy = harnessPickCopy(harness);
  const [home, setHome] = React.useState('');
  const [dir, setDir] = React.useState<FolderListing | null>(null);
  const [dirError, setDirError] = React.useState<string | null>(null);
  const [typed, setTyped] = React.useState('');
  const [repos, setRepos] = React.useState<FindReposReply | null>(null);
  const [reposError, setReposError] = React.useState<string | null>(null);
  const [query, setQuery] = React.useState('');
  const alive = React.useRef(true);

  React.useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  React.useEffect(() => {
    const found = (p: string | null): void => {
      if (alive.current) setClis((c) => ({ ...c, [harness]: p }));
    };
    if (clis[harness] !== undefined) return;
    // Another computer's folders: that computer looks for its CLI when it starts the session.
    if (!local) {
      found('remote');
      return;
    }
    void (harness === 'codex' ? detectCodexCli() : detectClaudeCli(root))
      .then(found)
      .catch(() => {
        found(null);
      });
  }, [root, local, harness, clis]);

  const go = React.useCallback(
    async (path: string, homeDir: string): Promise<boolean> => {
      try {
        const listing = await folders.listDir(path);
        if (!alive.current) return true;
        setDir(listing);
        setDirError(null);
        setTyped(tildify(listing.path, homeDir));
        return true;
      } catch (e) {
        if (alive.current)
          setDirError(e instanceof Error ? e.message : String(e));
        return false;
      }
    },
    [folders],
  );

  // Open at the given folder, else the last one used, falling back to home.
  React.useEffect(() => {
    void (async () => {
      try {
        const s = await folders.pickerStart();
        if (!alive.current) return;
        setHome(s.home);
        if (!picked.current && s.harness !== undefined) setHarness(s.harness);
        if (initialCwd !== undefined && (await go(initialCwd, s.home))) return;
        if (!(await go(s.start, s.home)) && s.start !== s.home)
          await go(s.home, s.home);
      } catch (e) {
        if (alive.current)
          setDirError(e instanceof Error ? e.message : String(e));
      }
    })();
  }, [go, local, initialCwd]);

  // Repos: cached answer first, then follow a background rescan a few times.
  React.useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let polls = 0;
    const load = async (): Promise<void> => {
      try {
        const r = await folders.findRepos();
        if (!alive.current) return;
        setRepos(r);
        setReposError(null);
        if (r.refreshing && polls++ < 4) {
          timer = setTimeout(() => {
            void load();
          }, REFRESH_POLL_MS);
        }
      } catch (e) {
        if (alive.current)
          setReposError(e instanceof Error ? e.message : String(e));
      }
    };
    void load();
    return () => {
      clearTimeout(timer);
    };
  }, [folders]);

  const shown = React.useMemo(
    () => filterRepos(repos?.repos ?? [], query, home),
    [repos, query, home],
  );
  const chosen = dir?.path ?? null;

  const start = (): void => {
    if (chosen === null) return;
    if (!pickLabel)
      void folders
        .setLastFolder(chosen, local ? harness : undefined)
        .catch((e: unknown) => {
          console.warn('new session: could not remember the folder', e);
        });
    onStart(chosen, harness);
  };

  const pickRepo = (r: FoundRepo): void => {
    void go(r.path, home);
  };

  const submitTyped = (): void => {
    const p = expandTyped(typed, home, chosen ?? home);
    if (p !== null) void go(p, home);
  };

  return (
    <Modal
      title={pickLabel ?? 'New session'}
      onClose={onClose}
      width={640}
      className={pickLabel ? 'git-add-dialog' : ''}
      data-id="new-session-popup"
    >
      <style>{FIELD_CSS}</style>
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
        }}
      >
        {!pickLabel && (
          <div style={{ width: 220 }}>
            <GlassTabs
              data-id="new-session-harness"
              ariaLabel="Agent"
              idPrefix="new-session-harness-"
              height={36}
              tabs={[
                { key: 'claude', label: 'Claude', ariaLabel: 'Use Claude' },
                { key: 'codex', label: 'Codex', ariaLabel: 'Use Codex' },
              ]}
              selected={harness}
              onSelect={(k) => {
                picked.current = true;
                setHarness(k);
              }}
            />
          </div>
        )}
        {cli === undefined && (
          <span
            data-id="new-session-looking"
            style={{ color: v('muted'), fontSize: 13 }}
          >
            {copy.looking}
          </span>
        )}
        {cli === null && (
          <div
            data-id={`new-session-no-${harness}`}
            style={{ color: v('muted'), lineHeight: 1.45 }}
          >
            {copy.missing}
          </div>
        )}
        {ready && (
          <>
            <section
              aria-label="Repos on this computer"
              data-id="new-session-repos"
              style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              <SectionTitle
                aside={
                  repos === null
                    ? 'Looking...'
                    : repos.refreshing
                      ? `${repos.repos.length} found, still looking`
                      : `${repos.repos.length} found`
                }
              >
                Repos on this computer
              </SectionTitle>
              <div className="nsp-field">
                <Input
                  data-id="new-session-repo-search"
                  placeholder="Search repos"
                  value={query}
                  onChange={setQuery}
                />
              </div>
              <div style={{ ...listBox, height: 168 }}>
                <ScrollView data-id="new-session-repo-list">
                  {reposError !== null && (
                    <div style={{ padding: 12, fontSize: 13, color: v('del') }}>
                      Could not look for repos: {reposError}
                    </div>
                  )}
                  {repos !== null &&
                    shown.length === 0 &&
                    reposError === null && (
                      <div
                        data-id="new-session-repos-empty"
                        style={{ padding: 12, fontSize: 13, color: v('muted') }}
                      >
                        {query.trim() !== ''
                          ? 'No repos match.'
                          : 'No repos found. Browse to a folder below.'}
                      </div>
                    )}
                  {shown.map((r) => (
                    <Pressable
                      key={r.path}
                      data-id={`new-session-repo-${r.name}`}
                      aria-label={`Use ${r.name}`}
                      aria-pressed={chosen === r.path}
                      onPress={() => {
                        pickRepo(r);
                      }}
                      style={rowStyle(chosen === r.path)}
                    >
                      <FolderIcon repo />
                      <span style={{ flex: 'none', fontWeight: 500 }}>
                        {r.name}
                      </span>
                      <span
                        style={{
                          flex: 1,
                          minWidth: 0,
                          color: v('muted'),
                          fontSize: 12,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {tildify(parentPath(r.path), home)}
                      </span>
                      {r.lastUsed !== undefined && (
                        <span
                          style={{
                            flex: 'none',
                            fontSize: 11.5,
                            color: v('muted'),
                          }}
                        >
                          has sessions
                        </span>
                      )}
                      {r.branch !== undefined && (
                        <RepoBadge branch={r.branch} />
                      )}
                    </Pressable>
                  ))}
                </ScrollView>
              </div>
            </section>

            <section
              aria-label="Browse folders"
              data-id="new-session-browser"
              style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              <SectionTitle>Browse</SectionTitle>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <Pressable
                  data-id="new-session-up"
                  aria-label="Up one folder"
                  disabled={dir?.parent == null}
                  onPress={() => {
                    if (dir?.parent != null) void go(dir.parent, home);
                  }}
                  style={{ ...iconBtn, opacity: dir?.parent == null ? 0.4 : 1 }}
                >
                  ↑
                </Pressable>
                <Pressable
                  data-id="new-session-home"
                  aria-label="Home folder"
                  disabled={home === ''}
                  onPress={() => {
                    void go(home, home);
                  }}
                  style={iconBtn}
                >
                  ⌂
                </Pressable>
                <nav
                  aria-label="Current folder"
                  data-id="new-session-crumbs"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 2,
                    fontSize: 13.5,
                  }}
                >
                  {dir !== null &&
                    crumbs(dir.path, home).map((c, i, all) => (
                      <React.Fragment key={c.path}>
                        {i > 0 && (
                          <span
                            aria-hidden="true"
                            style={{ color: v('muted'), padding: '0 2px' }}
                          >
                            /
                          </span>
                        )}
                        <Pressable
                          data-id={`new-session-crumb-${i}`}
                          aria-label={`Go to ${c.path}`}
                          onPress={() => {
                            void go(c.path, home);
                          }}
                          style={{
                            padding: '3px 6px',
                            borderRadius: 7,
                            fontWeight: i === all.length - 1 ? 600 : 400,
                            color:
                              i === all.length - 1 ? v('text') : v('muted'),
                          }}
                        >
                          {c.label}
                        </Pressable>
                      </React.Fragment>
                    ))}
                </nav>
              </div>
              <form
                style={{ display: 'flex', gap: 6 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  submitTyped();
                }}
              >
                <div
                  className="nsp-field"
                  style={{ flex: 1, fontFamily: MONO }}
                >
                  <Input
                    data-id="new-session-path"
                    placeholder="Type or paste a folder path"
                    value={typed}
                    onChange={setTyped}
                  />
                </div>
                <Button
                  data-id="new-session-go"
                  variant="secondary"
                  type="submit"
                  aria-label="Open this path"
                  style={{ height: 36, borderRadius: 10 }}
                >
                  Go
                </Button>
              </form>
              {dirError !== null && (
                <div
                  data-id="new-session-dir-error"
                  style={{ fontSize: 12.5, color: v('del') }}
                >
                  {dirError}
                </div>
              )}
              <div style={{ ...listBox, height: 180 }}>
                <ScrollView data-id="new-session-folders">
                  {dir === null && dirError === null && (
                    <div
                      style={{ padding: 12, fontSize: 13, color: v('muted') }}
                    >
                      Opening...
                    </div>
                  )}
                  {dir !== null && dir.entries.length === 0 && (
                    <div
                      data-id="new-session-folders-empty"
                      style={{ padding: 12, fontSize: 13, color: v('muted') }}
                    >
                      No folders in here.
                    </div>
                  )}
                  {dir?.entries.map((e) => (
                    <Pressable
                      key={e.name}
                      data-id={`new-session-folder-${e.name}`}
                      aria-label={`Open folder ${e.name}`}
                      onPress={() => {
                        void go(
                          `${dir.path === '/' ? '' : dir.path}/${e.name}`,
                          home,
                        );
                      }}
                      style={rowStyle(false)}
                    >
                      <FolderIcon repo={e.isRepo} />
                      <span
                        style={{
                          flex: 1,
                          minWidth: 0,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {e.name}
                      </span>
                      {e.isRepo && (
                        <RepoBadge
                          {...(e.branch !== undefined
                            ? { branch: e.branch }
                            : {})}
                        />
                      )}
                      <span aria-hidden="true" style={{ color: v('muted') }}>
                        ›
                      </span>
                    </Pressable>
                  ))}
                </ScrollView>
              </div>
            </section>

            <div
              data-id="new-session-chosen"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                padding: '10px 12px',
                borderRadius: 12,
                background: v('raised'),
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  minWidth: 0,
                }}
              >
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontFamily: MONO,
                    fontSize: 12.5,
                    wordBreak: 'break-all',
                  }}
                >
                  {chosen !== null ? tildify(chosen, home) : 'No folder yet'}
                </span>
                {dir?.isRepo === true && (
                  <RepoBadge
                    {...(dir.branch !== undefined
                      ? { branch: dir.branch }
                      : {})}
                  />
                )}
              </div>
              {!pickLabel && dir !== null && !dir.isRepo && (
                <span
                  data-id="new-session-not-repo"
                  style={{ fontSize: 12.5, color: v('muted') }}
                >
                  {copy.notRepo}
                </span>
              )}
            </div>

            <div
              style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}
            >
              <Button
                data-id="new-session-cancel"
                variant="ghost"
                onClick={onClose}
              >
                Cancel
              </Button>
              <Button
                data-id="new-session-start"
                variant="primary"
                style={{ background: v('accent'), color: v('accentText') }}
                disabled={chosen === null}
                onClick={start}
              >
                {pickLabel ?? 'Choose this folder'}
              </Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
