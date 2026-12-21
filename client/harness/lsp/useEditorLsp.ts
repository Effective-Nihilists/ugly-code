// Connects an editor to its language server (page side). This file holds no CodeMirror
// or lsp-client code: the clients live in editorLspSession, a chunk loaded on demand
// the first time a file with a server opens, so the session page chunk stays small.
// Disabled (phone, remote files, read-only views): no task calls at all.
import type { Extension } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import React from 'react';
import { native } from 'ugly-app/native';
import type { LspState } from '../../../shared/harness/lspSchemas';
import { noServerLabel, type EditorLspStatus } from '../ui/LspStatusChip';
import { SERVER_LABEL, findRoot, serverForPath } from './catalog';
import type { RenameDeps } from './crossFileRename';
import type { EditorHost } from './editorLspSession';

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

const dead = (s: LspState): boolean =>
  s === 'stopped' || s === 'error' || s === 'unavailable';

export function useEditorLsp(o: UseEditorLspOptions): EditorLsp {
  const opts = React.useRef(o);
  opts.current = o;
  const [extensions, setExtensions] = React.useState<Extension[]>(NONE);
  const [status, setStatus] = React.useState<EditorLspStatus>(OFF);
  const statusRef = React.useRef(status);
  statusRef.current = status;
  const [epoch, setEpoch] = React.useState(0);
  const current = React.useRef<{ key: string; mod: Session } | null>(null);

  const restart = React.useCallback((renewTask: boolean) => {
    const c = current.current;
    if (c) c.mod.drop(c.key, renewTask);
    setEpoch((n) => n + 1);
  }, []);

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
      onCounts: (errors, warnings) => {
        setStatus((s) =>
          s.errors === errors && s.warnings === warnings
            ? s
            : { ...s, errors, warnings },
        );
      },
      onUse: () => {
        // A server stopped for idling comes back when the user types.
        if (statusRef.current.state === 'stopped') restart(false);
      },
    }),
    [restart],
  );

  const { enabled, path, sessionRoot } = o;
  React.useEffect(() => {
    setExtensions(NONE);
    current.current = null;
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
    let unwatch = (): void => undefined;
    void (async () => {
      try {
        const mod = await loadSession();
        const root = await findRoot(rootIo, path, sessionRoot, serverId);
        if (!live()) return;
        const key = `${serverId}:${root}`;
        current.current = { key, mod };
        unwatch = mod.watch(key, (st) => {
          if (!live()) return;
          setStatus((s) => ({
            ...s,
            label,
            state: st.state,
            ...(st.detail !== undefined ? { detail: st.detail } : {}),
            ...(st.state === 'ready' ? {} : { errors: 0, warnings: 0 }),
          }));
          if (dead(st.state)) setExtensions(mod.typingListener(host));
        });
        const entry = await mod.connect(key, serverId, root);
        if (!live()) return;
        const ext = mod.extensionsFor(entry, path, host);
        if (ext.length > 0) setExtensions(ext);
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
      unwatch();
    };
  }, [enabled, path, sessionRoot, epoch, host]);

  const retry = React.useCallback(() => {
    restart(true);
  }, [restart]);

  const didSave = React.useCallback(
    (text: string) => {
      const c = current.current;
      if (c) c.mod.didSave(c.key, path, text);
    },
    [path],
  );

  return { extensions, status, retry, didSave };
}
