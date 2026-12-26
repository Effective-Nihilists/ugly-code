// @vitest-environment jsdom
// The page hook: disabled views make no task calls, files without a server say so,
// editors on one server share its client through Retry and idle stops, and
// a page without the harness-lsp task fails quietly into a Retry state.
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The task's event channel, as the page subscribed to it.
let emit: (event: string, data: unknown) => void = () => undefined;

vi.mock('ugly-app/native', () => ({
  native: {
    task: {
      ensure: vi.fn(),
      enum: vi.fn(),
      call: vi.fn(),
      listen: vi.fn((_id: string, cb: (e: string, d: unknown) => void) => {
        emit = cb;
        return () => undefined;
      }),
    },
    fs: { readdir: vi.fn(() => Promise.resolve([])) },
  },
  taskEntryUrl: (name: string, buildId: string) =>
    `https://app/${buildId}/tasks/${name}.js`,
}));
vi.mock('../../../../shared/TaskBuilds.json', () => ({
  default: { 'harness-lsp': { id: 'b1' } },
}));

import { startCompletion } from '@codemirror/autocomplete';
import { showSignatureHelp } from '@codemirror/lsp-client';
import { EditorState } from '@codemirror/state';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { native } from 'ugly-app/native';
import { PAGE_CLIENT } from '../../../../client/harness/lsp/editorLspSession';
import { resetLspTask } from '../../../../client/harness/lsp/lspTaskClient';
import {
  useEditorLsp,
  type EditorLsp,
  type UseEditorLspOptions,
} from '../../../../client/harness/lsp/useEditorLsp';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no layout; CodeMirror asks for text positions.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();

const task = native.task as unknown as Record<
  'ensure' | 'enum' | 'call',
  ReturnType<typeof vi.fn>
>;

let latest: EditorLsp | null = null;
function Probe(p: UseEditorLspOptions): null {
  latest = useEditorLsp(p);
  return null;
}

const base: UseEditorLspOptions = {
  path: '/s/a.ts',
  sessionRoot: '/s',
  enabled: true,
  openPath: () => Promise.resolve(null),
  readFile: () => Promise.resolve(null),
  hasUnsaved: () => false,
  rename: {
    readFile: () =>
      Promise.resolve({ kind: 'refused', why: 'could not be read' }),
    writeFile: () => Promise.resolve(),
    confirm: () => Promise.resolve(false),
  },
};

async function render(p: Partial<UseEditorLspOptions>): Promise<() => void> {
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => {
    root.render(<Probe {...base} {...p} />);
    await new Promise((r) => setTimeout(r, 30));
  });
  return () => {
    act(() => {
      root.unmount();
    });
  };
}

const errors = vi.spyOn(console, 'error');
const warns = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

beforeEach(() => {
  latest = null;
  errors.mockClear();
  warns.mockClear();
  task.ensure.mockReset();
  task.enum.mockReset();
  task.call.mockReset();
  task.ensure.mockResolvedValue({ handle: {}, reused: true });
  task.enum.mockResolvedValue([{ id: 'harness-lsp', status: 'running' }]);
});
afterEach(() => {
  vi.clearAllTimers();
});

describe('useEditorLsp', () => {
  it('disabled: no task calls and no chip', async () => {
    const done = await render({ enabled: false });
    expect(task.ensure).not.toHaveBeenCalled();
    expect(task.call).not.toHaveBeenCalled();
    expect(latest?.status.state).toBe('none');
    expect(latest?.status.label).toBe('');
    expect(latest?.extensions).toEqual([]);
    done();
  });

  it('a file without a server says so and calls nothing', async () => {
    const done = await render({ path: '/s/model.rb' });
    expect(task.call).not.toHaveBeenCalled();
    expect(latest?.status).toMatchObject({
      state: 'none',
      label: 'No language server for .rb',
    });
    done();
  });

  it('no harness-lsp task: error with Retry, no console error', async () => {
    task.call.mockRejectedValue(new Error('unknown task method: open'));
    const done = await render({ path: '/s/b.ts' });
    for (let i = 0; i < 100 && latest?.status.state === 'starting'; i++)
      await act(() => new Promise((r) => setTimeout(r, 30)));
    expect(latest?.status).toMatchObject({
      state: 'error',
      label: 'TypeScript',
    });
    expect(errors).not.toHaveBeenCalled();
    done();
  });
});

describe('editors sharing a server', () => {
  interface Call {
    method: string;
    params: { key: string; message: string; fresh?: boolean; client?: string };
  }
  const calls = (method: string): Call['params'][] =>
    task.call.mock.calls
      .map((c) => ({ method: c[1] as string, params: c[2] as Call['params'] }))
      .filter((c) => c.method === method)
      .map((c) => c.params);
  const messages = (method: string) =>
    calls('send')
      .map(
        (c) => JSON.parse(c.message) as { method?: string; params?: unknown },
      )
      .filter((m) => m.method === method);

  // A harness-lsp task whose servers answer initialize; definition jumps to other.ts.
  function serve(answers: Record<string, unknown> = {}): void {
    task.call.mockImplementation((_id: string, method: string, p: unknown) => {
      const req = p as Record<string, string>;
      if (method === 'open')
        return Promise.resolve({
          key: `${req.serverId}:${req.root}#${req.client}`,
          state: 'starting',
        });
      if (method === 'send') {
        const m = JSON.parse(req.message!) as { id?: number; method?: string };
        const result =
          m.method === 'initialize'
            ? {
                capabilities: {
                  definitionProvider: true,
                  textDocumentSync: 1,
                  hoverProvider: true,
                  completionProvider: {},
                  signatureHelpProvider: {},
                },
              }
            : m.method === 'textDocument/definition'
              ? {
                  uri: 'file:///s/other.ts',
                  range: {
                    start: { line: 0, character: 0 },
                    end: { line: 0, character: 1 },
                  },
                }
              : (answers[m.method ?? ''] ?? null);
        if (m.id !== undefined && m.method !== undefined)
          queueMicrotask(() => {
            emit('lsp', {
              key: req.key,
              message: JSON.stringify({ jsonrpc: '2.0', id: m.id, result }),
            });
          });
      }
      return Promise.resolve({ ok: true });
    });
  }

  const settle = (): Promise<void> =>
    act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

  /** Two editors on one server: the Code tab's a.ts and a popup's b.ts. */
  async function pair(sessionRoot: string) {
    const seen: Record<string, EditorLsp> = {};
    const opened: string[] = [];
    const mount = (name: string) => {
      const Editor = (): null => {
        seen[name] = useEditorLsp({
          ...base,
          path: `${sessionRoot}/${name}.ts`,
          sessionRoot,
          openPath: () => {
            opened.push(name);
            return Promise.resolve(null);
          },
        });
        return null;
      };
      const root = createRoot(document.createElement('div'));
      act(() => {
        root.render(<Editor />);
      });
      return () => {
        act(() => {
          root.unmount();
        });
      };
    };
    const offA = mount('a');
    const offB = mount('b');
    await settle();
    const views: EditorView[] = [];
    const view = (name: string): EditorView => {
      const v = new EditorView({
        state: EditorState.create({
          doc: 'const x = 1;\n',
          extensions: seen[name]!.extensions,
        }),
        parent: document.body,
      });
      views.push(v);
      return v;
    };
    return {
      key: `typescript:${sessionRoot}#${PAGE_CLIENT}`,
      seen,
      opened,
      view,
      states: () => [seen.a!.status.state, seen.b!.status.state],
      offB,
      done: () => {
        for (const v of views) v.destroy();
        offA();
        offB();
      },
    };
  }
  const stop = (key: string, state: string, detail?: string): void => {
    act(() => {
      emit('status', {
        key,
        serverId: 'typescript',
        state,
        ...(detail ? { detail } : {}),
      });
    });
  };
  /** The file each live editor opens on the server proves which client it has. */
  const didOpens = (): unknown[] =>
    messages('textDocument/didOpen').map(
      (m) => (m.params as { textDocument: { uri: string } }).textDocument.uri,
    );
  const press = (v: EditorView, key: string): boolean => {
    let handled = false;
    act(() => {
      handled = runScopeHandlers(
        v,
        new KeyboardEvent('keydown', { key }),
        'editor',
      );
    });
    return handled;
  };

  it('opens one server with the page id, and not fresh', async () => {
    serve();
    const p = await pair('/one');
    expect(p.states()).toEqual(['ready', 'ready']);
    expect(PAGE_CLIENT).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(calls('open')).toEqual([
      { serverId: 'typescript', root: '/one', client: PAGE_CLIENT },
    ]);
    p.done();
  });

  it('Retry in one editor moves both to the new client and clears the error', async () => {
    serve();
    const p = await pair('/retry');
    const old = { a: p.seen.a!.extensions, b: p.seen.b!.extensions };
    stop(p.key, 'error', 'The server exited (code 3)');
    expect(p.seen.b!.status.detail).toBe('The server exited (code 3)');
    act(() => {
      p.seen.a!.retry();
    });
    await settle();
    expect(calls('open').at(-1)?.fresh).toBe(true);
    expect(calls('open')).toHaveLength(2);
    expect(p.states()).toEqual(['ready', 'ready']);
    expect(p.seen.a!.status).not.toHaveProperty('detail');
    expect(p.seen.b!.status).not.toHaveProperty('detail');
    expect(p.seen.a!.extensions).not.toBe(old.a);
    expect(p.seen.b!.extensions).not.toBe(old.b);
    // The editor that did not press Retry talks to the live server.
    p.view('b');
    await settle();
    expect(didOpens()).toEqual(['file:///retry/b.ts']);
    p.done();
  });

  it('typing in one editor after an idle stop revives both', async () => {
    serve();
    const p = await pair('/idle');
    stop(p.key, 'stopped');
    expect(p.states()).toEqual(['stopped', 'stopped']);
    const a = p.view('a');
    act(() => {
      a.dispatch({ changes: { from: 0, insert: '/' } });
    });
    await settle();
    expect(p.states()).toEqual(['ready', 'ready']);
    expect(calls('open')).toHaveLength(2);
    expect(calls('open').at(-1)).not.toHaveProperty('fresh');
    p.view('b');
    await settle();
    expect(didOpens()).toContain('file:///idle/b.ts');
    p.done();
  });

  it('F12 and F2 revive a stopped server; an error waits for Retry', async () => {
    serve();
    const p = await pair('/keys');
    for (const key of ['F12', 'F2']) {
      stop(p.key, 'stopped');
      expect(press(p.view('a'), key)).toBe(true);
      await settle();
      expect(p.states()).toEqual(['ready', 'ready']);
    }
    stop(p.key, 'error', 'boom');
    expect(press(p.view('a'), 'F12')).toBe(false);
    await settle();
    expect(calls('open')).toHaveLength(3);
    p.done();
  });

  it('after the popup closes, F12 goes to the Code tab again', async () => {
    serve();
    const p = await pair('/jump');
    const a = p.view('a');
    const b = p.view('b');
    b.contentDOM.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }),
    );
    press(b, 'F12');
    await settle();
    expect(p.opened).toEqual(['b']);
    b.destroy();
    p.offB();
    press(a, 'F12');
    await settle();
    expect(p.opened).toEqual(['b', 'a']);
    p.done();
  });

  it('pagehide closes this page servers', async () => {
    serve();
    const p = await pair('/hide');
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    await settle();
    expect(calls('close').map((c) => c.key)).toContain(p.key);
    expect(p.states()).toEqual(['stopped', 'stopped']);
    p.done();
  });

  // Servers quote comments of the open repo unescaped.
  const HOSTILE =
    'Docs <img src=x onerror="alert(1)"><script>alert(1)</script>' +
    '<svg onload="alert(1)"></svg> [go](javascript:alert(1)) end';
  const expectInert = (el: Element | null): void => {
    expect(el?.textContent).toContain('Docs');
    expect(el!.querySelector('img,script,svg,[href]')).toBeNull();
    for (const e of el!.querySelectorAll('*'))
      for (const name of e.getAttributeNames()) expect(name).not.toMatch(/^on/);
  };
  const markdown = { kind: 'markdown', value: HOSTILE };

  it.each([
    ['markdown', markdown],
    ['a plain string', HOSTILE],
    ['plain text', { kind: 'plaintext', value: HOSTILE }],
    ['a code value', { language: 'none', value: HOSTILE }],
    ['a list', [{ language: 'none', value: HOSTILE }, HOSTILE]],
  ])('hover: a hostile comment as %s stays inert', async (name, contents) => {
    serve({ 'textDocument/hover': { contents } });
    const p = await pair(`/hover-${name.replaceAll(' ', '-')}`);
    const v = p.view('a');
    // No layout here: say where the mouse is.
    vi.spyOn(v, 'posAtCoords').mockReturnValue(3);
    vi.spyOn(v, 'coordsAtPos').mockReturnValue({
      left: 0,
      right: 10,
      top: 0,
      bottom: 10,
    });
    v.contentDOM
      .querySelector('.cm-line')!
      .dispatchEvent(
        new MouseEvent('mousemove', { bubbles: true, clientX: 5, clientY: 5 }),
      );
    await vi.waitFor(() => {
      expect(document.querySelector('.cm-lsp-hover-tooltip')).not.toBeNull();
    }, 3000);
    expectInert(document.querySelector('.cm-lsp-hover-tooltip'));
    p.done();
  });

  it('signature help and completion docs: a hostile comment stays inert', async () => {
    serve({
      'textDocument/signatureHelp': {
        signatures: [{ label: 'f(a)', documentation: markdown }],
        activeSignature: 0,
      },
      'textDocument/completion': {
        isIncomplete: false,
        items: [{ label: 'constant', documentation: markdown }],
      },
    });
    const p = await pair('/docs');
    const v = p.view('a');
    showSignatureHelp(v);
    await vi.waitFor(() => {
      expect(
        document.querySelector('.cm-lsp-signature-documentation'),
      ).not.toBeNull();
    }, 3000);
    expectInert(document.querySelector('.cm-lsp-signature-documentation'));
    v.focus();
    v.dispatch({ selection: { anchor: 5 } });
    startCompletion(v);
    await vi.waitFor(() => {
      expect(
        document.querySelector('.cm-lsp-completion-documentation'),
      ).not.toBeNull();
    }, 3000);
    expectInert(document.querySelector('.cm-lsp-completion-documentation'));
    p.done();
  });

  it('a slow first install keeps the chip on installing, then becomes ready', async () => {
    serve();
    const served = task.call.getMockImplementation()!;
    task.call.mockImplementation((id: string, method: string, p: unknown) =>
      method === 'open'
        ? Promise.resolve({
            key: `typescript:/slow#${PAGE_CLIENT}`,
            state: 'installing',
          })
        : served(id, method, p),
    );
    const p = await pair('/slow');
    expect(p.states()).toEqual(['installing', 'installing']);
    vi.useFakeTimers();
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(p.states()).toEqual(['installing', 'installing']);
    // The clock of `initialize` starts with the server, not with the download.
    expect(messages('initialize')).toHaveLength(0);
    stop(p.key, 'starting');
    await settle();
    expect(messages('initialize')).toHaveLength(1);
    expect(p.states()).toEqual(['ready', 'ready']);
    p.done();
  });

  it('the task exiting stops both editors; Retry or the next use brings them back', async () => {
    serve();
    const p = await pair('/exit');
    for (const back of ['retry', 'key']) {
      act(() => {
        emit('exit', { code: null, signal: null, intentional: true });
      });
      expect(p.states()).toEqual(['stopped', 'stopped']);
      if (back === 'retry')
        act(() => {
          p.seen.a!.retry();
        });
      else expect(press(p.view('a'), 'F12')).toBe(true);
      await settle();
      expect(p.states()).toEqual(['ready', 'ready']);
    }
    p.done();
  });

  it('replacing an older build of the task does not stop the editor that opens', async () => {
    serve();
    resetLspTask();
    task.ensure.mockImplementation(() => {
      emit('exit', { code: null, signal: null, intentional: true });
      return Promise.resolve({ handle: {}, reused: false });
    });
    const p = await pair('/replace');
    expect(p.states()).toEqual(['ready', 'ready']);
    p.done();
  });
});
