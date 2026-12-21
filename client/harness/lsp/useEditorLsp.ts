// Connects an editor to its language server (page side). This file holds no CodeMirror
// or lsp-client code: the clients live in editorLspSession, a chunk loaded on demand
// the first time a file with a server opens, so the session page chunk stays small.
// Disabled (phone, remote files, read-only views): no task calls at all.
import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import React from 'react';
import { native } from 'ugly-app/native';
import { samePath } from '../../../shared/harness/paths';
import { noServerLabel, type EditorLspStatus } from '../ui/LspStatusChip';
import { SERVER_LABEL, findRoot, serverForPath } from './catalog';
import type { RenameDeps } from './crossFileRename';
import type { Attachment, EditorHost } from './editorLspSession';

export interface UseEditorLspOptions {
  /** The open file; '' for none. */
  path: string;
  sessionRoot: string;
  enabled: boolean;
  /** Show `path` in this editor (go to definition, references); null when cancelled. */
  openPath(path: string, o: { readOnly: boolean }): Promise<EditorView | null>;
  /** Text of a file that is not open, for the references list. */
  readFile(path: string): Promise<string | null>;
  rename: RenameDeps;
  /** The open file has edits that are not saved. Asked when needed, so read it live. */
  hasUnsaved(): boolean;
}

export interface EditorLsp {
  /** For the editor's `extraExtensions`: stable until the file or server changes. */
  extensions: Extension[];
  status: EditorLspStatus;
  retry: () => void;
  /** Call after a successful save with the saved text. */
  didSave: (text: string) => void;
}

type Session = typeof import('./editorLspSession');

let session: Promise<Session> | null = null;
function loadSession(): Promise<Session> {
  session ??= import('./editorLspSession').catch((e: unknown) => {
    session = null;
    throw e;
  });
  return session;
}

const NONE: Extension[] = [];
const OFF: EditorLspStatus = {
  label: '',
  state: 'none',
  errors: 0,
  warnings: 0,
};

const rootIo = {
  readdir: async (p: string): Promise<string[]> =>
    (await native.fs.readdir(p)).map((e) => e.name),
};

export function useEditorLsp(o: UseEditorLspOptions): EditorLsp {
  const opts = React.useRef(o);
  opts.current = o;
  const [extensions, setExtensions] = React.useState<Extension[]>(NONE);
  const [status, setStatus] = React.useState<EditorLspStatus>(OFF);
  const [epoch, setEpoch] = React.useState(0);
  const attached = React.useRef<Attachment | null>(null);

  const host = React.useMemo<EditorHost>(
    () => ({
      get sessionRoot() {
        return opts.current.sessionRoot;
      },
      readFile: (p) => opts.current.readFile(p),
      openPath: (p, x) => opts.current.openPath(p, x),
      get rename() {
        return opts.current.rename;
      },
      hasUnsaved: (p) =>
        samePath(p, opts.current.path) && opts.current.hasUnsaved(),
      onCounts: (errors, warnings) => {
        setStatus((s) =>
          s.errors === errors && s.warnings === warnings
            ? s
            : { ...s, errors, warnings },
        );
      },
    }),
    [],
  );

  const { enabled, path, sessionRoot } = o;
  React.useEffect(() => {
    setExtensions(NONE);
    if (!enabled || path === '') {
      setStatus(OFF);
      return;
    }
    const serverId = serverForPath(path);
    if (serverId === null) {
      setStatus({ ...OFF, label: noServerLabel(path) });
      return;
    }
    const label = SERVER_LABEL[serverId];
    setStatus({ ...OFF, label, state: 'starting' });
    let alive = true;
    const live = (): boolean => alive;
    let mine: Attachment | null = null;
    void (async () => {
      try {
        const mod = await loadSession();
        const root = await findRoot(rootIo, path, sessionRoot, serverId);
        if (!live()) return;
        mine = mod.attach({
          serverId,
          root,
          path,
          host,
          onChange: (st, ext) => {
            if (!live()) return;
            // Built from scratch, so an old error's detail never outlives it.
            setStatus((s) => ({
              label,
              ...st,
              errors: st.state === 'ready' ? s.errors : 0,
              warnings: st.state === 'ready' ? s.warnings : 0,
            }));
            if (ext !== null) setExtensions(ext);
          },
        });
        attached.current = mine;
      } catch (e) {
        // The editor chunk failed to load or the folder could not be read.
        console.warn('Could not connect the language server', e);
        if (live())
          setStatus({
            ...OFF,
            label,
            state: 'error',
            detail: 'The language server could not be loaded.',
          });
      }
    })();
    return () => {
      alive = false;
      mine?.detach();
      attached.current = null;
    };
  }, [enabled, path, sessionRoot, epoch, host]);

  const retry = React.useCallback(() => {
    if (attached.current) attached.current.retry();
    // The session chunk never loaded: run the whole thing again.
    else setEpoch((n) => n + 1);
  }, []);

  const didSave = React.useCallback((text: string) => {
    attached.current?.didSave(text);
  }, []);

  return { extensions, status, retry, didSave };
}
