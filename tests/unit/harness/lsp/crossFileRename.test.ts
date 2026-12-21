// @vitest-environment happy-dom
// Rename across files: the open file changes in its buffer, every other file is
// edited bottom-up and written, after a confirm when more than one file changes.
import { LSPClient, LSPPlugin } from '@codemirror/lsp-client';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it, vi } from 'vitest';
import {
  applyTextEdits,
  crossFileRename,
  type RenameHost,
} from '../../../../client/harness/lsp/crossFileRename';
import { HarnessWorkspace } from '../../../../client/harness/lsp/harnessWorkspace';
import {
  renameRead,
  type RenameRead,
} from '../../../../client/harness/lsp/renameRead';
import { fakeServer, flush } from './fakeLsp';

const A = 'file:///s/a.ts';
const B = 'file:///s/b.ts';
const C = 'file:///s/c%20d.ts';

async function setup(doc: string, rename: unknown) {
  const server = fakeServer({ renameProvider: true, textDocumentSync: 1 });
  server.answers['textDocument/rename'] = rename;
  const client = new LSPClient({
    workspace: (c) =>
      new HarnessWorkspace(c, {
        sessionRoot: '/s',
        readFile: () => Promise.resolve(null),
        openPath: () => Promise.resolve(null),
      }),
  });
  client.connect(server.transport);
  const view = new EditorView({
    state: EditorState.create({
      doc,
      selection: { anchor: doc.indexOf('foo') + 1 },
      extensions: client.plugin(A, 'typescript'),
    }),
    parent: document.body,
  });
  await client.initializing;
  await flush();
  return { server, view };
}

function deps(files: Record<string, string>, confirm = true) {
  const written: Record<string, string> = {};
  const d: RenameHost = {
    readFile: vi.fn((p: string) =>
      Promise.resolve<RenameRead>(
        files[p] === undefined
          ? { kind: 'refused', why: 'could not be read' }
          : { kind: 'text', text: files[p] },
      ),
    ),
    writeFile: vi.fn((p: string, t: string) => {
      written[p] = t;
      return Promise.resolve();
    }),
    confirm: vi.fn(() => Promise.resolve(confirm)),
    hasUnsaved: vi.fn(() => false),
  };
  return { d, written };
}

const edit = (
  line: number,
  start: number,
  end: number,
  newText: string,
): {
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
  newText: string;
} => ({
  range: {
    start: { line, character: start },
    end: { line, character: end },
  },
  newText,
});

describe('applyTextEdits', () => {
  it('applies edits bottom-up so earlier offsets stay right', () => {
    const text = 'foo();\nconst x = foo;\nfoo';
    expect(
      applyTextEdits(text, [
        edit(0, 0, 3, 'barbaz'),
        edit(1, 10, 13, 'barbaz'),
        edit(2, 0, 3, 'barbaz'),
      ]),
    ).toBe('barbaz();\nconst x = barbaz;\nbarbaz');
  });

  it('keeps CRLF line endings', () => {
    expect(applyTextEdits('a\r\nfoo\r\n', [edit(1, 0, 3, 'b')])).toBe(
      'a\r\nb\r\n',
    );
  });
});

describe('crossFileRename', () => {
  it('applies documentChanges across two files and confirms with 2', async () => {
    const { view } = await setup('export const foo = 1;\nfoo;\n', {
      documentChanges: [
        {
          textDocument: { uri: A, version: 0 },
          edits: [edit(0, 13, 16, 'bar'), edit(1, 0, 3, 'bar')],
        },
        {
          textDocument: { uri: C, version: null },
          edits: [edit(0, 9, 12, 'bar'), edit(1, 0, 3, 'bar')],
        },
      ],
    });
    const { d, written } = deps({
      '/s/c d.ts': "import { foo } from './a';\nfoo();\n",
    });
    const r = await crossFileRename(view, 'bar', d);
    expect(r).toEqual({ files: 2, written: ['/s/c d.ts'] });
    expect(d.confirm).toHaveBeenCalledWith(2);
    expect(view.state.doc.toString()).toBe('export const bar = 1;\nbar;\n');
    expect(written['/s/c d.ts']).toBe("import { bar } from './a';\nbar();\n");
  });

  it('accepts a plain changes map', async () => {
    const { view } = await setup('const foo = 1;\n', {
      changes: {
        [A]: [edit(0, 6, 9, 'bar')],
        [B]: [edit(0, 0, 3, 'bar')],
      },
    });
    const { d, written } = deps({ '/s/b.ts': 'foo;\n' });
    await crossFileRename(view, 'bar', d);
    expect(view.state.doc.toString()).toBe('const bar = 1;\n');
    expect(written['/s/b.ts']).toBe('bar;\n');
  });

  it('a rename only in the open file does not confirm and writes nothing', async () => {
    const { view } = await setup('let foo = 1;\nfoo++;\n', {
      changes: { [A]: [edit(0, 4, 7, 'n'), edit(1, 0, 3, 'n')] },
    });
    const { d } = deps({});
    const r = await crossFileRename(view, 'n', d);
    expect(r).toEqual({ files: 1, written: [] });
    expect(d.confirm).not.toHaveBeenCalled();
    expect(d.writeFile).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe('let n = 1;\nn++;\n');
  });

  it('a cancelled confirm changes nothing', async () => {
    const { view } = await setup('const foo = 1;\n', {
      changes: { [A]: [edit(0, 6, 9, 'bar')], [B]: [edit(0, 0, 3, 'bar')] },
    });
    const { d } = deps({ '/s/b.ts': 'foo;\n' }, false);
    const r = await crossFileRename(view, 'bar', d);
    expect(r).toBeNull();
    expect(d.writeFile).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe('const foo = 1;\n');
  });

  it('a file that cannot be read stops the rename before any change', async () => {
    const { view } = await setup('const foo = 1;\n', {
      changes: { [A]: [edit(0, 6, 9, 'bar')], [B]: [edit(0, 0, 3, 'bar')] },
    });
    const { d } = deps({});
    await expect(crossFileRename(view, 'bar', d)).rejects.toThrow(
      'b.ts could not be read. Nothing was renamed.',
    );
    expect(d.confirm).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe('const foo = 1;\n');
  });

  it('a CRLF or BOM file stops the rename and says why', async () => {
    const text = (t: string) =>
      renameRead({ kind: 'text', text: t, mtime: 1, editable: false });
    for (const [read, why] of [
      [text('foo;\r\n'), 'has line endings this editor cannot keep'],
      [text('foo;\n'), 'has an encoding this editor cannot keep'],
    ] as const) {
      const { view } = await setup('const foo = 1;\n', {
        changes: { [A]: [edit(0, 6, 9, 'bar')], [B]: [edit(0, 0, 3, 'bar')] },
      });
      const { d } = deps({});
      d.readFile = () => Promise.resolve(read);
      await expect(crossFileRename(view, 'bar', d)).rejects.toThrow(
        `b.ts ${why}. Nothing was renamed.`,
      );
      expect(view.state.doc.toString()).toBe('const foo = 1;\n');
    }
  });

  // Another editor of the same client holds b.ts (the hidden Code tab).
  const openOther = async (view: EditorView, doc: string) => {
    const client = LSPPlugin.get(view)!.client;
    const other = new EditorView({
      state: EditorState.create({
        doc,
        extensions: client.plugin(B, 'typescript'),
      }),
      parent: document.body,
    });
    await flush();
    return other;
  };
  const twoFiles = {
    changes: { [A]: [edit(0, 6, 9, 'bar')], [B]: [edit(0, 0, 3, 'bar')] },
  };

  it.each([
    [true, 'b.ts has unsaved changes. Nothing was renamed.'],
    [false, 'b.ts changed on disk. Nothing was renamed.'],
  ])(
    'a target open elsewhere with other text than the disk stops the rename (unsaved: %s)',
    async (unsaved, message) => {
      const { view } = await setup('const foo = 1;\n', twoFiles);
      const other = await openOther(view, '// other\nfoo;\n');
      const { d, written } = deps({ '/s/b.ts': 'foo;\n' });
      d.hasUnsaved = (p) => p === '/s/b.ts' && unsaved;
      await expect(crossFileRename(view, 'bar', d)).rejects.toThrow(message);
      expect(d.confirm).not.toHaveBeenCalled();
      expect(written).toEqual({});
      expect(view.state.doc.toString()).toBe('const foo = 1;\n');
      other.destroy();
    },
  );

  it('a target open elsewhere with the text on disk is renamed', async () => {
    const { view } = await setup('const foo = 1;\n', twoFiles);
    const other = await openOther(view, 'foo;\n');
    const { d, written } = deps({ '/s/b.ts': 'foo;\n' });
    await crossFileRename(view, 'bar', d);
    expect(written).toEqual({ '/s/b.ts': 'bar;\n' });
    other.destroy();
  });

  it('a target that changed during the confirm stops the rename before any edit', async () => {
    const { view } = await setup('const foo = 1;\n', {
      changes: {
        ...twoFiles.changes,
        [C]: [edit(0, 0, 3, 'bar')],
      },
    });
    const files = { '/s/b.ts': 'foo;\n', '/s/c d.ts': 'foo;\n' };
    const { d, written } = deps(files);
    d.confirm = () => {
      files['/s/c d.ts'] = '// the agent was here\nfoo;\n';
      return Promise.resolve(true);
    };
    await expect(crossFileRename(view, 'bar', d)).rejects.toThrow(
      'c d.ts changed on disk. Nothing was renamed.',
    );
    expect(written).toEqual({});
    expect(view.state.doc.toString()).toBe('const foo = 1;\n');
  });

  const OWN_CHANGED =
    'a.ts changed while you were deciding. Nothing was renamed.';

  it('its own buffer replaced during the confirm stops the rename', async () => {
    const { view } = await setup('const foo = 1;\n', twoFiles);
    const { d, written } = deps({
      '/s/a.ts': 'const foo = 1;\n',
      '/s/b.ts': 'foo;\n',
    });
    const next = '// agent\nconst foo = 1;\n';
    d.confirm = () => {
      // The disk check loads the file again: the whole text goes.
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: next },
      });
      return Promise.resolve(true);
    };
    await expect(crossFileRename(view, 'bar', d)).rejects.toThrow(OWN_CHANGED);
    expect(d.writeFile).not.toHaveBeenCalled();
    expect(written).toEqual({});
    expect(view.state.doc.toString()).toBe(next);
  });

  it('its own buffer replaced while the files are read again stops the rename', async () => {
    const { view } = await setup('const foo = 1;\n', twoFiles);
    const { d } = deps({ '/s/b.ts': 'foo;\n' });
    const read = d.readFile;
    let asked = false;
    d.confirm = () => {
      asked = true;
      return Promise.resolve(true);
    };
    d.readFile = async (p) => {
      const r = await read(p);
      if (asked && view.state.doc.lines === 2)
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: 'x\n\nfoo' },
        });
      return r;
    };
    await expect(crossFileRename(view, 'bar', d)).rejects.toThrow(OWN_CHANGED);
    expect(d.writeFile).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toBe('x\n\nfoo');
  });

  it('its own file changed on disk during the confirm stops the rename', async () => {
    const { view } = await setup('const foo = 1;\n', twoFiles);
    const files = { '/s/a.ts': 'const foo = 1;\n', '/s/b.ts': 'foo;\n' };
    const { d, written } = deps(files);
    d.confirm = () => {
      files['/s/a.ts'] = '// agent\nconst foo = 1;\n';
      return Promise.resolve(true);
    };
    await expect(crossFileRename(view, 'bar', d)).rejects.toThrow(OWN_CHANGED);
    expect(d.writeFile).not.toHaveBeenCalled();
    expect(written).toEqual({});
    expect(view.state.doc.toString()).toBe('const foo = 1;\n');
  });

  it('unsaved text in its own buffer from before the request is no change', async () => {
    const { view } = await setup('const foo = 1;\n', twoFiles);
    const { d, written } = deps({
      '/s/a.ts': '// as saved\n',
      '/s/b.ts': 'foo;\n',
    });
    await crossFileRename(view, 'bar', d);
    expect(written).toEqual({ '/s/b.ts': 'bar;\n' });
    expect(view.state.doc.toString()).toBe('const bar = 1;\n');
  });

  const OWN_CLOSED =
    'a.ts was closed or switched before the rename. Nothing was renamed.';

  it('its editor destroyed during the confirm stops the rename', async () => {
    const { view } = await setup('const foo = 1;\n', twoFiles);
    const { d } = deps({ '/s/a.ts': 'const foo = 1;\n', '/s/b.ts': 'foo;\n' });
    d.confirm = () => {
      view.destroy();
      return Promise.resolve(true);
    };
    await expect(crossFileRename(view, 'bar', d)).rejects.toThrow(OWN_CLOSED);
    expect(d.writeFile).not.toHaveBeenCalled();
  });

  it('another editor in its place during the request stops the rename', async () => {
    const { view } = await setup('const foo = 1;\n', twoFiles);
    const client = LSPPlugin.get(view)!.client;
    const { d } = deps({ '/s/a.ts': 'const foo = 1;\n', '/s/b.ts': 'foo;\n' });
    const renaming = crossFileRename(view, 'bar', d);
    view.destroy();
    const next = new EditorView({
      state: EditorState.create({
        doc: 'const foo = 1;\n',
        extensions: client.plugin(A, 'typescript'),
      }),
      parent: document.body,
    });
    await expect(renaming).rejects.toThrow(OWN_CLOSED);
    expect(d.writeFile).not.toHaveBeenCalled();
    expect(next.state.doc.toString()).toBe('const foo = 1;\n');
    next.destroy();
  });

  describe('a write that fails midway', () => {
    const fail = async (uris: string[], bad: string, own = true) => {
      const { view } = await setup('const foo = 1;\n', {
        changes: Object.fromEntries([
          ...(own ? [[A, [edit(0, 6, 9, 'bar')]]] : []),
          ...uris.map((u) => [u, [edit(0, 0, 3, 'bar')]]),
        ]),
      });
      const { d, written } = deps(
        Object.fromEntries(
          uris.map((u) => [u.slice('file://'.length), 'foo;\n']),
        ),
      );
      const write = d.writeFile;
      d.writeFile = (p, t) =>
        p === bad
          ? Promise.reject(new Error('The disk is full.'))
          : write(p, t);
      const message = await crossFileRename(view, 'bar', d).then(
        () => 'no error',
        (e: unknown) => (e instanceof Error ? e.message : String(e)),
      );
      return { message, written };
    };

    it('names what was renamed, what failed, what was left and the open file', async () => {
      const { message, written } = await fail(
        [B, 'file:///s/c.ts', 'file:///s/d.ts', 'file:///s/e.ts'],
        '/s/c.ts',
      );
      expect(message).toBe(
        'c.ts was not saved: The disk is full. Renamed: b.ts. Not tried: d.ts, e.ts. a.ts has the new name but is not saved.',
      );
      expect(Object.keys(written)).toEqual(['/s/b.ts']);
    });

    it('leaves out what there is none of', async () => {
      const { message } = await fail([B], '/s/b.ts', false);
      expect(message).toBe('b.ts was not saved: The disk is full.');
    });

    it('gives the path of files that share a name', async () => {
      const { message } = await fail(
        ['file:///s/x/i.ts', 'file:///s/y/i.ts'],
        '/s/y/i.ts',
      );
      expect(message).toBe(
        '/s/y/i.ts was not saved: The disk is full. Renamed: /s/x/i.ts. a.ts has the new name but is not saved.',
      );
    });
  });

  it.each(['create', 'rename', 'delete'])(
    'a %s file operation refuses the whole rename',
    async (kind) => {
      const { view } = await setup('const foo = 1;\n', {
        documentChanges: [
          {
            textDocument: { uri: A, version: 1 },
            edits: [edit(0, 6, 9, 'bar')],
          },
          { kind, uri: B, oldUri: B, newUri: C },
        ],
      });
      const { d } = deps({});
      await expect(crossFileRename(view, 'bar', d)).rejects.toThrow(
        'This rename also creates, moves or deletes files, which this editor cannot do. Nothing was renamed.',
      );
      expect(view.state.doc.toString()).toBe('const foo = 1;\n');
    },
  );
});
