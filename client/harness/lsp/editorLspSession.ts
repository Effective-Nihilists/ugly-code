// The page's language server clients (loaded lazily with the editor, never in the
// session page chunk). One LSPClient per server key for the whole page, shared by the
// Code tab and the file popup; when a key's client is replaced (its server stopped, or
// Retry), every editor on that key moves to the new one. Each page load has its own
// servers (PAGE_CLIENT): two tabs on one repo never share a session. Module state is
// page-local (one desktop page), not per-user server state.
import {
  LSPClient,
  findReferencesKeymap,
  formatKeymap,
  hoverTooltips,
  jumpToDefinition,
  jumpToDefinitionKeymap,
  serverCompletion,
  serverDiagnostics,
  signatureHelp,
  type LSPClientExtension,
} from '@codemirror/lsp-client';
import { forEachDiagnostic, lintGutter } from '@codemirror/lint';
import type { Extension } from '@codemirror/state';
import { EditorView, hoverTooltip, keymap } from '@codemirror/view';
import {
  lspKey,
  type LspServerId,
  type LspState,
} from '../../../shared/harness/lspSchemas';
import { fileUri, languageIdForPath } from './catalog';
import { renameCommand, type RenameDeps } from './crossFileRename';
import {
  followUse,
  HarnessWorkspace,
  type WorkspaceDeps,
} from './harnessWorkspace';
import {
  lspClose,
  lspOpen,
  onLspDown,
  onLspStatus,
  resetLspTask,
  taskTransport,
} from './lspTaskClient';
import { sanitizeDocs } from './sanitizeDocs';

/** What one editor (the Code tab's, the popup's) gives the shared clients. */
export interface EditorHost extends WorkspaceDeps {
  readonly rename: RenameDeps;
  /** This editor shows `path` with edits that are not saved. */
  hasUnsaved(path: string): boolean;
  /** The open file's diagnostics changed. */
  onCounts(errors: number, warnings: number): void;
}

export interface ServerStatus {
  state: LspState;
  detail?: string;
}

interface Entry {
  readonly key: string;
  readonly root: string;
  status: ServerStatus;
  client: LSPClient | null;
  /** Stopped or failed: its extensions must go; the next connect replaces it. */
  dead: boolean;
  /** A status event arrived: the open reply no longer sets the state. */
  sawEvent: boolean;
  /** The task answered the open: the server exists, or is being installed. */
  opened: boolean;
}

/** A first request after a fresh start can take a while (project load). */
const REQUEST_TIMEOUT_MS = 15_000;

/** This page load. A reload gets a new one, so it never meets an initialized server. */
export const PAGE_CLIENT = Array.from(
  crypto.getRandomValues(new Uint8Array(12)),
  (b) => b.toString(16).padStart(2, '0'),
).join('');

const entries = new Map<string, Entry>();
/** The editors on each key; told on every status change and when its client changes. */
const watchers = new Map<string, Set<(e: Entry) => void>>();
let listening = false;
/** Mounted editors, the one used last at the end: jumps and reads go through it. */
let hosts: EditorHost[] = [];

function used(host: EditorHost): void {
  if (hosts.includes(host)) hosts = [...hosts.filter((h) => h !== host), host];
}

const routed: WorkspaceDeps = {
  get sessionRoot() {
    return hosts.at(-1)?.sessionRoot ?? '';
  },
  readFile: (p) => hosts.at(-1)?.readFile(p) ?? Promise.resolve(null),
  openPath: (p, o) => hosts.at(-1)?.openPath(p, o) ?? Promise.resolve(null),
};

const isDead = (s: LspState): boolean =>
  s === 'stopped' || s === 'error' || s === 'unavailable';

function notify(entry: Entry): void {
  if (entries.get(entry.key) !== entry) return;
  for (const cb of [...(watchers.get(entry.key) ?? [])]) cb(entry);
}

function setStatus(entry: Entry, state: LspState, detail?: string): void {
  entry.status = detail === undefined ? { state } : { state, detail };
  if (isDead(state) && !entry.dead) {
    entry.dead = true;
    entry.client?.disconnect();
  }
  notify(entry);
}

function close(key: string): void {
  lspClose(key).catch((e: unknown) => {
    console.warn(`harness-lsp: could not close ${key}`, e);
  });
}

function listenOnce(): void {
  if (listening) return;
  listening = true;
  onLspStatus((ev) => {
    const entry = entries.get(ev.key);
    if (!entry || entry.dead) return;
    entry.sawEvent = true;
    setStatus(entry, ev.state, ev.detail);
    startWhenUp(entry);
  });
  // The task went and took the servers with it, and none of them said so.
  onLspDown((d) => {
    for (const entry of [...entries.values()]) {
      if (entry.dead || (d.key !== undefined && d.key !== entry.key)) continue;
      if (d.replacing && !entry.opened) continue;
      setStatus(entry, 'stopped');
    }
  });
  // A reload or a closed tab frees its servers now, not after the idle limit. A page
  // that comes back from the back/forward cache finds them stopped and restarts them.
  window.addEventListener('pagehide', () => {
    for (const entry of [...entries.values()]) {
      if (entry.dead) continue;
      close(entry.key);
      setStatus(entry, 'stopped');
    }
  });
}

function clientExtensions(): (Extension | LSPClientExtension)[] {
  return [
    serverCompletion(),
    hoverTooltips(),
    // lsp-client's own F2 rename is left out: crossFileRename replaces it.
    keymap.of([
      ...formatKeymap,
      ...jumpToDefinitionKeymap,
      ...findReferencesKeymap,
    ]),
    signatureHelp(),
    serverDiagnostics(),
    followUse,
    lintGutter(),
  ];
}

/**
 * Starts the client once the server is there. Not while it installs: `initialize` would
 * wait in the task's queue with its timeout running, and a slow download would fail it.
 */
function startWhenUp(entry: Entry): void {
  if (entry.opened && !entry.dead && entry.client === null)
    if (entry.status.state !== 'installing') startClient(entry);
}

function startClient(entry: Entry): void {
  const client = new LSPClient({
    rootUri: fileUri(entry.root),
    workspace: (c) => new HarnessWorkspace(c, routed),
    extensions: clientExtensions(),
    timeout: REQUEST_TIMEOUT_MS,
    sanitizeHTML: sanitizeDocs,
  });
  client.connect(taskTransport(entry.key));
  // A failed initialize would reject every queued notification unhandled: park them
  // instead. The entry turns `error` and its client is replaced on Retry.
  const init = client.initializing;
  client.initializing = init.catch(() => new Promise<null>(() => undefined));
  entry.client = client;
  notify(entry);
  init.then(
    () => {
      if (!entry.dead && entry.status.state !== 'ready')
        setStatus(entry, 'ready');
    },
    (e: unknown) => {
      console.warn(`harness-lsp: ${entry.key} did not initialize`, e);
      if (entry.dead) return;
      setStatus(entry, 'error', 'The language server did not answer.');
      // It may still have this client's half-done session: the next open starts clean.
      close(entry.key);
    },
  );
}

/** Starts `key`'s client unless a live one exists. `fresh` restarts the server (Retry). */
function connect(serverId: LspServerId, root: string, fresh: boolean): void {
  listenOnce();
  const key = lspKey({ serverId, root, client: PAGE_CLIENT });
  const known = entries.get(key);
  if (known && !known.dead) return;
  const entry: Entry = {
    key,
    root,
    status: { state: 'starting' },
    client: null,
    dead: false,
    sawEvent: false,
    opened: false,
  };
  entries.set(key, entry);
  notify(entry);
  lspOpen({
    serverId,
    root,
    client: PAGE_CLIENT,
    ...(fresh ? { fresh } : {}),
  }).then(
    (reply) => {
      if (entry.dead) return;
      entry.opened = true;
      if (isDead(reply.state) || !entry.sawEvent)
        setStatus(entry, reply.state, reply.detail);
      startWhenUp(entry);
    },
    (e: unknown) => {
      // No harness-lsp task (an older Studio, a test page): the editor still edits.
      console.warn('harness-lsp: language servers are not available', e);
      if (!entry.dead)
        setStatus(entry, 'error', 'Language servers could not start here.');
    },
  );
}

const isMac =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.userAgent);

const isJumpClick = (e: MouseEvent): boolean =>
  e.button === 0 && (isMac ? e.metaKey : e.ctrlKey);

/** The editor extensions for `path` on a live client. */
function liveExtensions(
  client: LSPClient,
  path: string,
  host: EditorHost,
): Extension[] {
  let counts = '';
  return [
    client.plugin(fileUri(path), languageIdForPath(path) || undefined),
    keymap.of([
      {
        key: 'F2',
        run: renameCommand(() => ({
          ...host.rename,
          hasUnsaved: (p) => hosts.some((h) => h.hasUnsaved(p)),
        })),
        preventDefault: true,
      },
    ]),
    // Observers run even when a key binding handles the event.
    EditorView.domEventObservers({
      focus: () => {
        used(host);
      },
      mousedown: () => {
        used(host);
      },
      keydown: () => {
        used(host);
      },
    }),
    EditorView.domEventHandlers({
      mousedown: (e, view) => {
        // Cmd-click (Ctrl-click off the Mac) jumps to the definition.
        if (!isJumpClick(e)) return false;
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos === null) return false;
        view.dispatch({ selection: { anchor: pos } });
        jumpToDefinition(view);
        e.preventDefault();
        return true;
      },
    }),
    EditorView.updateListener.of((u) => {
      if (!u.docChanged && !u.transactions.some((t) => t.effects.length > 0))
        return;
      let errors = 0;
      let warnings = 0;
      forEachDiagnostic(u.state, (d) => {
        if (d.severity === 'error') errors++;
        else if (d.severity === 'warning') warnings++;
      });
      const next = `${errors}:${warnings}`;
      if (next === counts) return;
      counts = next;
      host.onCounts(errors, warnings);
    }),
  ];
}

/**
 * The extensions while there is no live client. `revive` starts a stopped server and
 * returns whether it did: typing, hovering and every language key count as use.
 */
function idleExtensions(revive: () => boolean): Extension[] {
  const keys = [
    'F12',
    'Shift-F12',
    'F2',
    'Shift-Alt-f',
    'Ctrl-Space',
    'Mod-Shift-Space',
  ];
  return [
    keymap.of(keys.map((key) => ({ key, run: revive }))),
    EditorView.domEventHandlers({
      mousedown: (e) => isJumpClick(e) && revive(),
    }),
    hoverTooltip(() => {
      revive();
      return null;
    }),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) revive();
    }),
  ];
}

export interface Attachment {
  /** Retry: restarts a stopped or failed server, for every editor on it. */
  retry(): void;
  /** After a save: the server learns the file on disk changed (spec ruling 11). */
  didSave(text: string): void;
  detach(): void;
}

/**
 * Puts one editor on the server for `serverId` and `root`, starting it when needed.
 * `onChange` gets the server's status, and new extensions whenever the client behind
 * them changed, whichever editor caused that.
 */
export function attach(o: {
  serverId: LspServerId;
  root: string;
  path: string;
  host: EditorHost;
  onChange(status: ServerStatus, extensions: Extension[] | null): void;
}): Attachment {
  const { serverId, root, path, host } = o;
  const key = lspKey({ serverId, root, client: PAGE_CLIENT });
  const revive = (): boolean => {
    if (entries.get(key)?.status.state !== 'stopped') return false;
    connect(serverId, root, false);
    return true;
  };
  const idle = idleExtensions(revive);
  // undefined: nothing sent yet; null: the idle extensions.
  let mine: LSPClient | null | undefined;
  const onEntry = (entry: Entry): void => {
    const client = entry.dead ? null : entry.client;
    if (client === mine) {
      o.onChange(entry.status, null);
      return;
    }
    mine = client;
    o.onChange(
      entry.status,
      client === null ? idle : liveExtensions(client, path, host),
    );
  };
  // Mounted but not used yet: behind the others until it is.
  if (!hosts.includes(host)) hosts = [host, ...hosts];
  const set = watchers.get(key) ?? new Set();
  set.add(onEntry);
  watchers.set(key, set);
  const known = entries.get(key);
  if (known && !known.dead) onEntry(known);
  else connect(serverId, root, false);
  return {
    retry() {
      const entry = entries.get(key);
      if (entry && !entry.dead) return;
      resetLspTask();
      connect(serverId, root, true);
    },
    didSave(text) {
      const entry = entries.get(key);
      if (!entry?.client || entry.dead) return;
      entry.client.sync();
      entry.client.notification('textDocument/didSave', {
        textDocument: { uri: fileUri(path) },
        text,
      });
    },
    detach() {
      set.delete(onEntry);
      if (set.size === 0 && watchers.get(key) === set) watchers.delete(key);
      hosts = hosts.filter((h) => h !== host);
    },
  };
}
