// @vitest-environment happy-dom
// The Code tab's LSP workspace: references list files that are not open (read from
// disk), and jumps open the target through the Code tab, read-only outside the folder.
import { LSPClient } from '@codemirror/lsp-client';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import {
  HarnessWorkspace,
  type WorkspaceDeps,
} from '../../../../client/harness/lsp/harnessWorkspace';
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
