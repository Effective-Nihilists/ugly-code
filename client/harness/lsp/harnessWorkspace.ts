// The LSP workspace behind the Code tab's editors (page code, loaded with the editor).
// Unlike lsp-client's default it allows several editors on one file, reads files that
// are not open (so references in them list), opens jump targets through the Code tab
// (read-only outside the session folder, spec ruling 9) and matches URIs by path,
// because servers may escape them differently.
import {
  forEachDiagnostic,
  setDiagnostics,
  type Diagnostic,
} from '@codemirror/lint';
import {
  LSPPlugin,
  Workspace,
  type LSPClient,
  type WorkspaceFile,
} from '@codemirror/lsp-client';
import {
  ChangeSet,
  Text,
  Transaction,
  type Extension,
} from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { pathKey } from '../../../shared/harness/paths';
import { languageIdForPath, opensReadOnly, uriToPath } from './catalog';

export interface WorkspaceDeps {
  /** The session folder: files outside it (and under node_modules) open read-only. */
  readonly sessionRoot: string;
  /** The text of a file on disk, or null when it cannot be read. */
  readFile(path: string): Promise<string | null>;
  /** Show the file in the editor; resolves with its view once mounted, null when cancelled. */
  openPath(path: string, o: { readOnly: boolean }): Promise<EditorView | null>;
}

type FileUpdate = ReturnType<Workspace['syncFiles']>[number];

class HarnessFile implements WorkspaceFile {
  /** The first view is the one synced to the server: the editor used last. */
  views: EditorView[] = [];
  /** Set when another view became the synced one: the next sync sends its whole text. */
  resync = false;
  constructor(
    readonly uri: string,
    readonly languageId: string,
    public version: number,
    public doc: Text,
  ) {}

  getView(main?: EditorView): EditorView | null {
    if (main && this.views.includes(main)) return main;
    return this.views[0] ?? null;
  }
}

/** The text as a CodeMirror document, split the way LSP counts lines. */
export function docOf(text: string): Text {
  return Text.of(text.split(/\r\n|\r|\n/));
}

/**
 * Registers a file read after a mapping was made, so the reference panel can map
 * positions in it. lsp-client keeps these fields internal; when they are not there
 * (a future version) this does nothing.
 */
function addToActiveMappings(client: LSPClient, uri: string, doc: Text): void {
  const active: unknown = Reflect.get(client, 'activeMappings');
  if (!Array.isArray(active)) return;
  for (const m of active as unknown[]) {
    if (typeof m !== 'object' || m === null) continue;
    const mappings: unknown = Reflect.get(m, 'mappings');
    const starts: unknown = Reflect.get(m, 'startDocs');
    if (!(mappings instanceof Map) || !(starts instanceof Map)) continue;
    if (!starts.has(uri)) {
      starts.set(uri, doc);
      mappings.set(uri, ChangeSet.empty(doc.length));
    }
  }
}

export class HarnessWorkspace extends Workspace {
  files: HarnessFile[] = [];
  private versions = new Map<string, number>();

  constructor(
    client: LSPClient,
    private readonly deps: WorkspaceDeps,
  ) {
    super(client);
  }

  private nextVersion(path: string): number {
    const n = (this.versions.get(path) ?? -1) + 1;
    this.versions.set(path, n);
    return n;
  }

  override getFile(uri: string): HarnessFile | null {
    const key = pathKey(uriToPath(uri));
    return this.files.find((f) => pathKey(uriToPath(f.uri)) === key) ?? null;
  }

  syncFiles(): readonly FileUpdate[] {
    const out: FileUpdate[] = [];
    for (const file of this.files) {
      const view = file.getView();
      const plugin = view === null ? null : LSPPlugin.get(view);
      if (view === null || plugin === null) continue;
      let changes = plugin.unsyncedChanges;
      if (file.resync) {
        file.resync = false;
        if (view.state.doc.eq(file.doc)) {
          plugin.clear();
          continue;
        }
        changes = ChangeSet.of(
          { from: 0, to: file.doc.length, insert: view.state.doc },
          file.doc.length,
        );
      }
      if (changes.empty) continue;
      out.push({ file, prevDoc: file.doc, changes });
      file.doc = view.state.doc;
      file.version = this.nextVersion(uriToPath(file.uri));
      plugin.clear();
    }
    return out;
  }

  openFile(uri: string, languageId: string, view: EditorView): void {
    const known = this.getFile(uri);
    if (known) {
      // Another editor on the same file: it takes over once it is used (followUse).
      if (!known.views.includes(view)) known.views.push(view);
      this.copyDiagnostics(known, view);
      return;
    }
    const file = new HarnessFile(
      uri,
      languageId,
      this.nextVersion(uriToPath(uri)),
      view.state.doc,
    );
    file.views.push(view);
    this.files.push(file);
    this.client.didOpen(file);
  }

  /**
   * `view` is the editor in use: the server gets its text, and requests and diagnostics
   * go by it. Two editors on one file can hold different unsaved text.
   */
  use(view: EditorView): void {
    const file = this.files.find((f) => f.views.includes(view));
    if (!file || file.views[0] === view) return;
    const from = file.views[0];
    file.views = [view, ...file.views.filter((v) => v !== view)];
    file.resync = true;
    this.copyDiagnostics(file, view, from);
    // At once: until then, positions of requests in flight cannot be mapped.
    this.client.sync();
  }

  /** The server does not publish again for a text it knows, so take the other editor's. */
  private copyDiagnostics(
    file: HarnessFile,
    to: EditorView,
    from = file.views[0],
  ): void {
    if (!from.state.doc.eq(to.state.doc)) return;
    const found: Diagnostic[] = [];
    forEachDiagnostic(from.state, (d, a, b) => {
      found.push({ ...d, from: a, to: b });
    });
    const doc = to.state.doc;
    // The view may be in the middle of an update (it is just being built).
    queueMicrotask(() => {
      if (file.views.includes(to) && to.state.doc.eq(doc))
        to.dispatch(setDiagnostics(to.state, found));
    });
  }

  closeFile(uri: string, view: EditorView): void {
    const file = this.getFile(uri);
    if (!file) return;
    const wasMain = file.views[0] === view;
    file.views = file.views.filter((v) => v !== view);
    if (file.views.length > 0) {
      if (wasMain) {
        file.resync = true;
        this.client.sync();
      }
      return;
    }
    this.files = this.files.filter((f) => f !== file);
    this.client.didClose(file.uri);
  }

  override async requestFile(uri: string): Promise<WorkspaceFile | null> {
    const open = this.getFile(uri);
    if (open) return open;
    const path = uriToPath(uri);
    const text = await this.deps.readFile(path);
    if (text === null) return null;
    const doc = docOf(text);
    addToActiveMappings(this.client, uri, doc);
    return {
      uri,
      languageId: languageIdForPath(path),
      version: 0,
      doc,
      getView: () => null,
    };
  }

  override displayFile(uri: string): Promise<EditorView | null> {
    const path = uriToPath(uri);
    return this.deps.openPath(path, {
      readOnly: opensReadOnly(path, this.deps.sessionRoot),
    });
  }
}

function markUsed(view: EditorView): void {
  const workspace = LSPPlugin.get(view)?.client.workspace;
  if (workspace instanceof HarnessWorkspace) workspace.use(view);
}

/**
 * Makes an editor the synced one when the user turns to it: focus, a press, the mouse
 * over it (hover asks by position), a key or an edit of theirs. A reload from disk is
 * no use, so a second editor that only follows the file never takes over.
 */
export const followUse: Extension = [
  EditorView.domEventObservers({
    focus: (_e, view) => {
      markUsed(view);
    },
    mousedown: (_e, view) => {
      markUsed(view);
    },
    mousemove: (_e, view) => {
      markUsed(view);
    },
    keydown: (_e, view) => {
      markUsed(view);
    },
  }),
  EditorView.updateListener.of((u) => {
    if (
      u.docChanged &&
      u.transactions.some(
        (t) =>
          t.docChanged && t.annotation(Transaction.userEvent) !== undefined,
      )
    )
      markUsed(u.view);
  }),
];
