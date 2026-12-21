// @vitest-environment happy-dom
// The Code tab's LSP workspace: references list files that are not open (read from
// disk), and jumps open the target through the Code tab, read-only outside the folder.
import { forEachDiagnostic } from '@codemirror/lint';
import { LSPClient, serverDiagnostics } from '@codemirror/lsp-client';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import {
  HarnessWorkspace,
  followUse,
  type WorkspaceDeps,
} from '../../../../client/harness/lsp/harnessWorkspace';
import { crossFileRename } from '../../../../client/harness/lsp/crossFileRename';
import { fakeServer, flush } from './fakeLsp';

function make(over: Partial<WorkspaceDeps> = {}) {
  const deps: WorkspaceDeps = {
    sessionRoot: '/s',
    readFile: vi.fn(() => Promise.resolve('const a = 1;\nexport { a };\n')),
    openPath: vi.fn(() => Promise.resolve(null)),
    ...over,
  };
  let ws: HarnessWorkspace | null = null;
  const client = new LSPClient({
    workspace: (c) => (ws = new HarnessWorkspace(c, deps)),
  });
  if (ws === null) throw new Error('no workspace');
  return { ws: ws as HarnessWorkspace, deps, client };
}

describe('HarnessWorkspace', () => {
  it('requestFile reads a file that is not open', async () => {
    const { ws, deps } = make();
    const f = await ws.requestFile('file:///s/src/my%20a.ts');
    expect(deps.readFile).toHaveBeenCalledWith('/s/src/my a.ts');
    expect(f?.uri).toBe('file:///s/src/my%20a.ts');
    expect(f?.doc.line(2).text).toBe('export { a };');
    expect(f?.getView()).toBeNull();
    expect(f?.languageId).toBe('typescript');
  });

  it('requestFile gives null when the file cannot be read', async () => {
    const { ws } = make({ readFile: () => Promise.resolve(null) });
    expect(await ws.requestFile('file:///s/gone.ts')).toBeNull();
  });

  it('a mapping made before the read can map positions in the read file', async () => {
    const { ws, client } = make();
    const mapping = client.workspaceMapping();
    await ws.requestFile('file:///s/b.ts');
    expect(
      mapping.mapPosition('file:///s/b.ts', { line: 1, character: 2 }),
    ).toBe(15);
    mapping.destroy();
  });

  it('displayFile opens the decoded path, editable inside the folder', async () => {
    const view = {} as EditorView;
    const openPath = vi.fn(() => Promise.resolve(view));
    const { ws } = make({ openPath });
    expect(await ws.displayFile('file:///s/src/my%20b.ts')).toBe(view);
    expect(openPath).toHaveBeenCalledWith('/s/src/my b.ts', {
      readOnly: false,
    });
  });

  it('definition outside the folder opens read-only', async () => {
    const openPath = vi.fn(() => Promise.resolve(null));
    const { ws } = make({ openPath });
    await ws.displayFile('file:///other/x.ts');
    expect(openPath).toHaveBeenCalledWith('/other/x.ts', { readOnly: true });
  });

  it('a file under node_modules opens read-only', async () => {
    const openPath = vi.fn(() => Promise.resolve(null));
    const { ws } = make({ openPath });
    await ws.displayFile('file:///s/node_modules/zod/index.d.ts');
    expect(openPath).toHaveBeenCalledWith('/s/node_modules/zod/index.d.ts', {
      readOnly: true,
    });
  });

  it('finds an open Windows file however the server spells its drive', () => {
    const { ws, client } = make({ sessionRoot: 'C:\\s' });
    const view = new EditorView({
      state: EditorState.create({
        doc: 'x',
        extensions: client.plugin('file:///C:/s/a.ts', 'typescript'),
      }),
    });
    expect(ws.getFile('file:///c%3A/s/a.ts')?.getView()).toBe(view);
    view.destroy();
  });

  it('a cancelled open gives null', async () => {
    const { ws } = make();
    expect(await ws.displayFile('file:///s/a.ts')).toBeNull();
  });

  it('two editors on one file open it once and close it with the last one', async () => {
    const server = fakeServer({ textDocumentSync: 1 });
    const { ws, client } = make();
    client.connect(server.transport);
    const uri = 'file:///s/a%20b.ts';
    const mk = () =>
      new EditorView({
        state: EditorState.create({
          doc: 'let x = 1;',
          extensions: client.plugin(uri, 'typescript'),
        }),
        parent: document.body,
      });
    const a = mk();
    const b = mk();
    await flush();
    const opens = () =>
      server.sent.filter((m) => m.method === 'textDocument/didOpen').length;
    const closes = () =>
      server.sent.filter((m) => m.method === 'textDocument/didClose').length;
    expect(opens()).toBe(1);
    // The server may escape the URI differently: the file is still found.
    expect(ws.getFile('file:///s/a b.ts')?.getView()).toBe(a);
    a.destroy();
    await flush();
    expect(closes()).toBe(0);
    expect(ws.getFile(uri)?.getView()).toBe(b);
    // The remaining editor is synced in full on the next sync.
    b.dispatch({ changes: { from: 0, insert: '// b\n' } });
    client.sync();
    await flush();
    const change = server.sent.find(
      (m) => m.method === 'textDocument/didChange',
    );
    expect(JSON.stringify(change?.params)).toContain('// b\\nlet x = 1;');
    b.destroy();
    await flush();
    expect(closes()).toBe(1);
  });
});

describe('one file in two editors', () => {
  const uri = 'file:///s/a.ts';
  async function two(docA = 'let x = 1;', docB = docA) {
    const server = fakeServer({ textDocumentSync: 1 });
    let ws!: HarnessWorkspace;
    const client = new LSPClient({
      workspace: (c) =>
        (ws = new HarnessWorkspace(c, {
          sessionRoot: '/s',
          readFile: () => Promise.resolve(null),
          openPath: () => Promise.resolve(null),
        })),
      extensions: [serverDiagnostics(), followUse],
    });
    client.connect(server.transport);
    const mk = (doc: string) =>
      new EditorView({
        state: EditorState.create({
          doc,
          extensions: client.plugin(uri, 'typescript'),
        }),
        parent: document.body,
      });
    const a = mk(docA);
    const b = mk(docB);
    await client.initializing;
    await flush();
    /** The text the server has now. */
    const serverText = (): string => {
      let text = docA;
      for (const m of server.sent)
        if (m.method === 'textDocument/didChange')
          text = (m.params as { contentChanges: { text: string }[] })
            .contentChanges[0]!.text;
      return text;
    };
    const publish = (message: string): void => {
      server.notify('textDocument/publishDiagnostics', {
        uri,
        diagnostics: [
          {
            message,
            severity: 1,
            range: {
              start: { line: 0, character: 4 },
              end: { line: 0, character: 5 },
            },
          },
        ],
      });
    };
    const shown = (v: EditorView): string[] => {
      const out: string[] = [];
      forEachDiagnostic(v.state, (d) => out.push(d.message));
      return out;
    };
    const type = (v: EditorView, insert: string): void => {
      v.dispatch({ changes: { from: 0, insert }, userEvent: 'input.type' });
    };
    return { server, client, ws, a, b, serverText, publish, shown, type };
  }

  it('typing in the second editor reaches the server', async () => {
    const t = await two();
    t.type(t.b, '/*b*/');
    t.client.sync();
    await flush();
    expect(t.ws.getFile(uri)?.getView()).toBe(t.b);
    expect(t.serverText()).toBe('/*b*/let x = 1;');
  });

  it('focus alone sends the whole text of the editor now in use', async () => {
    const t = await two('let x = 1;', 'let y = 2;');
    t.b.contentDOM.dispatchEvent(new FocusEvent('focus'));
    await flush();
    expect(t.serverText()).toBe('let y = 2;');
    t.a.contentDOM.dispatchEvent(new FocusEvent('focus'));
    await flush();
    expect(t.serverText()).toBe('let x = 1;');
  });

  it('a reload from disk in an unused editor does not take over', async () => {
    const t = await two();
    t.type(t.b, '/*b*/');
    t.a.dispatch({ changes: { from: 0, insert: '// disk\n' } });
    t.client.sync();
    await flush();
    expect(t.ws.getFile(uri)?.getView()).toBe(t.b);
    expect(t.serverText()).toBe('/*b*/let x = 1;');
  });

  it('positions of a request in flight survive a switch with unsynced edits', async () => {
    const t = await two();
    const mapping = t.client.workspaceMapping();
    t.type(t.a, '12');
    t.type(t.b, '3');
    expect(() =>
      mapping.mapPosition(uri, { line: 0, character: 4 }),
    ).not.toThrow();
    mapping.destroy();
  });

  it('diagnostics show in the editor in use, and follow a switch', async () => {
    const t = await two();
    t.publish('one');
    expect(t.shown(t.a)).toEqual(['one']);
    t.b.contentDOM.dispatchEvent(new FocusEvent('focus'));
    await flush();
    // Same text, so the server has no reason to publish again.
    expect(t.shown(t.b)).toEqual(['one']);
    t.publish('two');
    expect(t.shown(t.b)).toEqual(['two']);
  });

  it('an editor opened later shows the diagnostics the first one has', async () => {
    const t = await two();
    t.publish('one');
    const c = new EditorView({
      state: EditorState.create({
        doc: 'let x = 1;',
        extensions: t.client.plugin(uri, 'typescript'),
      }),
      parent: document.body,
    });
    await flush();
    expect(t.shown(c)).toEqual(['one']);
  });

  it('rename from the second editor uses its own text', async () => {
    const t = await two('let x = 1;', '\nlet x = 1;');
    t.server.answers['textDocument/rename'] = {
      changes: {
        [uri]: [
          {
            range: {
              start: { line: 1, character: 4 },
              end: { line: 1, character: 5 },
            },
            newText: 'z',
          },
        ],
      },
    };
    t.b.dispatch({ selection: { anchor: 5 } });
    await crossFileRename(t.b, 'z', {
      readFile: () => Promise.resolve({ kind: 'refused', why: 'is not here' }),
      writeFile: () => Promise.resolve(),
      confirm: () => Promise.resolve(true),
    });
    expect(t.serverText()).toBe('\nlet x = 1;');
    expect(t.b.state.doc.toString()).toBe('\nlet z = 1;');
    expect(t.a.state.doc.toString()).toBe('let x = 1;');
  });
});
