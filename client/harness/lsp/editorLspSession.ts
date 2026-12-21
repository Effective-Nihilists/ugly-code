// The page's language server clients (loaded lazily with the editor, never in the
// session page chunk). One LSPClient per server key for the whole page, shared by the
// Code tab and the file popup; a key's client is replaced when its server stops or
// fails, and on Retry. Module state is page-local (one desktop page), not per-user
// server state.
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
import { EditorView, keymap } from '@codemirror/view';
import type { LspServerId, LspState } from '../../../shared/harness/lspSchemas';
import { fileUri, languageIdForPath } from './catalog';
import { renameCommand, type RenameDeps } from './crossFileRename';
import { HarnessWorkspace, type WorkspaceDeps } from './harnessWorkspace';
import {
  lspOpen,
  onLspStatus,
  resetLspTask,
  taskTransport,
} from './lspTaskClient';

/** What one editor (the Code tab's, the popup's) gives the shared clients. */
export interface EditorHost extends WorkspaceDeps {
  readonly rename: RenameDeps;
  /** The open file's diagnostics changed. */
  onCounts(errors: number, warnings: number): void;
  /** The user edited: a stopped server comes back. */
  onUse(): void;
}

export interface ServerStatus {
  state: LspState;
  detail?: string;
}

export interface Entry {
  readonly key: string;
  status: ServerStatus;
  client: LSPClient | null;
  /** Stopped, failed or replaced: its extensions must go. */
  dead: boolean;
  /** A status event arrived: the open reply no longer sets the state. */
  sawEvent: boolean;
  ready: Promise<void>;
}

/** A first request after a fresh start can take a while (project load). */
const REQUEST_TIMEOUT_MS = 15_000;

const entries = new Map<string, Entry>();
const watchers = new Map<string, Set<(s: ServerStatus) => void>>();
let statusUnlisten: (() => void) | null = null;
/** The editor that was used last: jumps and reads go through its tab. */
let active: EditorHost | null = null;

const routed: WorkspaceDeps = {
  get sessionRoot() {
    return active?.sessionRoot ?? '';
  },
  readFile: (p) => (active ? active.readFile(p) : Promise.resolve(null)),
  openPath: (p, o) => (active ? active.openPath(p, o) : Promise.resolve(null)),
};

const isDead = (s: LspState): boolean =>
  s === 'stopped' || s === 'error' || s === 'unavailable';

function notify(entry: Entry): void {
  if (entries.get(entry.key) !== entry) return;
  for (const cb of [...(watchers.get(entry.key) ?? [])]) cb(entry.status);
}

function setStatus(entry: Entry, state: LspState, detail?: string): void {
  entry.status = detail === undefined ? { state } : { state, detail };
  if (isDead(state) && !entry.dead) {
    entry.dead = true;
    entry.client?.disconnect();
  }
  notify(entry);
}

function listenStatus(): void {
  if (statusUnlisten) return;
  statusUnlisten = onLspStatus((ev) => {
    const entry = entries.get(ev.key);
    if (!entry || entry.dead) return;
    entry.sawEvent = true;
    setStatus(entry, ev.state, ev.detail);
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
    lintGutter(),
  ];
}

function startClient(entry: Entry, root: string): void {
  const client = new LSPClient({
    rootUri: fileUri(root),
    workspace: (c) => new HarnessWorkspace(c, routed),
    extensions: clientExtensions(),
    timeout: REQUEST_TIMEOUT_MS,
  });
  client.connect(taskTransport(entry.key));
  // A failed initialize would reject every queued notification unhandled: park them
  // instead. The entry turns `error` and its client is replaced on Retry.
  const init = client.initializing;
  client.initializing = init.catch(() => new Promise<null>(() => undefined));
  entry.client = client;
  init.then(
    () => {
      if (!entry.dead && entry.status.state !== 'ready')
        setStatus(entry, 'ready');
    },
    (e: unknown) => {
      console.warn(`harness-lsp: ${entry.key} did not initialize`, e);
      if (!entry.dead)
        setStatus(entry, 'error', 'The language server did not answer.');
    },
  );
}

/**
 * The live client for `key`, starting one when there is none (or it died). The first
 * start on a page opens the server fresh, so a reloaded page never re-initializes a
 * server the previous page already set up.
 */
export function connect(
  key: string,
  serverId: LspServerId,
  root: string,
): Promise<Entry> {
  listenStatus();
  const known = entries.get(key);
  if (known && !known.dead) return known.ready.then(() => known);
  const entry: Entry = {
    key,
    status: { state: 'starting' },
    client: null,
    dead: false,
    sawEvent: false,
    ready: Promise.resolve(),
  };
  entries.set(key, entry);
  notify(entry);
  entry.ready = (async () => {
    try {
      const reply = await lspOpen({ serverId, root, fresh: true });
      if (entry.dead) return;
      if (isDead(reply.state)) {
        setStatus(entry, reply.state, reply.detail);
        return;
      }
      if (!entry.sawEvent) setStatus(entry, reply.state, reply.detail);
      startClient(entry, root);
    } catch (e) {
      // No harness-lsp task (an older Studio, a test page): the editor still edits.
      console.warn('harness-lsp: language servers are not available', e);
      if (!entry.dead)
        setStatus(entry, 'error', 'Language servers could not start here.');
    }
  })();
  return entry.ready.then(() => entry);
}

/** Watch `key`'s status, including entries that replace the current one. */
export function watch(key: string, cb: (s: ServerStatus) => void): () => void {
  const set = watchers.get(key) ?? new Set();
  set.add(cb);
  watchers.set(key, set);
  const now = entries.get(key);
  if (now) cb(now.status);
  return () => {
    set.delete(cb);
    if (set.size === 0) watchers.delete(key);
  };
}

/** Forget `key`'s client; the next connect starts a fresh one. Retry also renews the task. */
export function drop(key: string, renewTask: boolean): void {
  if (renewTask) resetLspTask();
  const entry = entries.get(key);
  if (!entry) return;
  entry.dead = true;
  entry.client?.disconnect();
  entries.delete(key);
}

const isMac =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.userAgent);

/** The editor extensions for `path` on a live entry; none for a dead one. */
export function extensionsFor(
  entry: Entry,
  path: string,
  host: EditorHost,
): Extension[] {
  const client = entry.client;
  if (!client || entry.dead) return [];
  active ??= host;
  let counts = '';
  return [
    client.plugin(fileUri(path), languageIdForPath(path) || undefined),
    keymap.of([
      {
        key: 'F2',
        run: renameCommand(() => host.rename),
        preventDefault: true,
      },
    ]),
    EditorView.domEventHandlers({
      focus: () => {
        active = host;
      },
      mousedown: (e, view) => {
        active = host;
        // Cmd-click (Ctrl-click off the Mac) jumps to the definition.
        if (e.button !== 0 || !(isMac ? e.metaKey : e.ctrlKey)) return false;
        const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
        if (pos === null) return false;
        view.dispatch({ selection: { anchor: pos } });
        jumpToDefinition(view);
        e.preventDefault();
        return true;
      },
    }),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) host.onUse();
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

/** After a save: the server learns the file on disk changed (spec ruling 11). */
export function didSave(key: string, path: string, text: string): void {
  const entry = entries.get(key);
  const client = entry?.client;
  if (!entry || !client || entry.dead) return;
  client.sync();
  client.notification('textDocument/didSave', {
    textDocument: { uri: fileUri(path) },
    text,
  });
}

const typingListeners = new WeakMap<EditorHost, Extension[]>();

/** While the server is down: only notice typing, so a stopped server comes back. */
export function typingListener(host: EditorHost): Extension[] {
  let ext = typingListeners.get(host);
  if (!ext) {
    ext = [
      EditorView.updateListener.of((u) => {
        if (u.docChanged) host.onUse();
      }),
    ];
    typingListeners.set(host, ext);
  }
  return ext;
}
