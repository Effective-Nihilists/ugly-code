// @vitest-environment happy-dom
// The Code tab and the file popup never lose what the user typed: not while a save is
// under way, and not on a Reload that finds the file gone.
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  disk: { text: 'one', mtime: 1, gone: false },
  /** Set to hold a write until it is called. */
  hold: null as Promise<void> | null,
  /** Runs once, as the next read of the file ends. */
  onRead: null as (() => void) | null,
  editor: null as {
    value: string;
    onChange: (t: string) => void;
    onSave: () => void;
  } | null,
  dismiss: vi.fn(() => false),
}));
vi.mock('ugly-app/native', () => {
  const need = (): void => {
    if (h.disk.gone) throw new Error('ENOENT');
  };
  return {
    native: {
      fs: {
        realpath: (p: string) => Promise.resolve(p),
        stat: async () => {
          await Promise.resolve();
          need();
          return { isFile: true, size: 3, mtimeMs: h.disk.mtime };
        },
        readFileBytes: async () => {
          await Promise.resolve();
          need();
          h.onRead?.();
          h.onRead = null;
          return new TextEncoder().encode(h.disk.text);
        },
        writeFile: async (_p: string, text: string) => {
          await h.hold;
          h.disk.text = text;
          h.disk.mtime++;
        },
        readdir: () => Promise.resolve([]),
      },
    },
  };
});
vi.mock('../../../client/router', () => ({
  useRouter: () => ({ openPopup: () => ({ hide: () => undefined }) }),
}));
vi.mock('../../../client/harness/lsp/useEditorLsp', () => ({
  useEditorLsp: () => ({
    extensions: [],
    status: { label: '', state: 'none', errors: 0, warnings: 0 },
    retry: () => undefined,
    didSave: () => undefined,
  }),
}));
vi.mock('../../../client/harness/ui/LazyFileEditor', async () => {
  const R = await import('react');
  return {
    LazyFileEditor: R.forwardRef(function Fake(
      p: NonNullable<typeof h.editor>,
      ref: React.Ref<unknown>,
    ) {
      h.editor = p;
      R.useImperativeHandle(
        ref,
        () => ({
          view: () => null,
          dismissPopups: h.dismiss,
        }),
        [],
      );
      return null;
    }),
  };
});

import { CodeView } from '../../../client/harness/ui/CodeView';
import { FileEditorPopup } from '../../../client/harness/ui/FileEditorPopup';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });
const id = (x: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-id="${x}"]`);

let root: Root;
const onClose = vi.fn();
beforeEach(() => {
  h.disk = { text: 'one', mtime: 1, gone: false };
  h.hold = null;
  h.onRead = null;
  h.editor = null;
  h.dismiss.mockReset().mockReturnValue(false);
  onClose.mockReset();
  const el = document.createElement('div');
  document.body.append(el);
  root = createRoot(el);
});
afterEach(() => {
  act(() => {
    root.unmount();
  });
  document.body.innerHTML = '';
});

async function openCode(): Promise<void> {
  act(() => {
    root.render(
      <CodeView
        cwd="/s"
        assets={[
          {
            path: '/s/a.ts',
            change: 'edited',
          } as unknown as React.ComponentProps<
            typeof CodeView
          >['assets'][number],
        ]}
        compact={false}
        active
        onAsk={() => undefined}
      />,
    );
  });
  act(() => {
    id('code-file-/s/a.ts')!.click();
  });
  await settle();
}
async function openPopupFile(): Promise<void> {
  act(() => {
    root.render(
      <FileEditorPopup
        abs="/s/a.ts"
        cwd="/s"
        outside={false}
        local
        onClose={onClose}
      />,
    );
  });
  await settle();
}
const type = (text: string): void => {
  act(() => {
    h.editor!.onChange(text);
  });
};

describe.each([
  {
    name: 'Code tab',
    open: openCode,
    dirty: 'code-dirty',
    reload: 'code-disk-reload',
    error: 'code-save-error',
  },
  {
    name: 'file popup',
    open: openPopupFile,
    dirty: 'file-editor-dirty',
    reload: 'file-editor-disk-reload',
    error: 'file-editor-save-error',
  },
])('$name', (t) => {
  it('keeps what is typed while a save is under way', async () => {
    await t.open();
    type('two');
    let release!: () => void;
    h.hold = new Promise((r) => {
      release = r;
    });
    act(() => {
      h.editor!.onSave();
    });
    await settle();
    type('two and more');
    release();
    await settle();
    expect(h.disk.text).toBe('two');
    expect(h.editor!.value).toBe('two and more');
    expect(id(t.dirty)).not.toBeNull();
    // And the rest saves without a conflict question.
    act(() => {
      h.editor!.onSave();
    });
    await settle();
    expect(h.disk.text).toBe('two and more');
    expect(id(t.dirty)).toBeNull();
  });

  it('keeps a key pressed in the moment a disk change loads', async () => {
    await t.open();
    h.disk = { text: 'agent', mtime: 9, gone: false };
    // Before React rendered the keystroke, the read is back.
    h.onRead = () => {
      h.editor!.onChange('one!');
    };
    await vi.waitFor(async () => {
      await settle();
      expect(id(t.reload)).not.toBeNull();
    }, 4000);
    expect(h.editor!.value).toBe('one!');
    expect(id(t.dirty)).not.toBeNull();
  });

  it('Reload of a file that is gone keeps the edits and says so', async () => {
    await t.open();
    type('mine');
    h.disk.mtime = 9;
    // The two-second disk check finds the change.
    await vi.waitFor(async () => {
      await settle();
      expect(id(t.reload)).not.toBeNull();
    }, 4000);
    h.disk.gone = true;
    act(() => {
      id(t.reload)!.click();
    });
    await settle();
    expect(h.editor!.value).toBe('mine');
    expect(id(t.dirty)).not.toBeNull();
    expect(id(t.error)?.textContent).toBe(
      'It could not be read from disk. Your changes are still here.',
    );
  });
});

describe('Escape in the file popup', () => {
  const escape = (): void => {
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
  };
  it('goes to the editor first, and closes the popup when it has nothing open', async () => {
    await openPopupFile();
    h.dismiss.mockReturnValueOnce(true);
    escape();
    expect(onClose).not.toHaveBeenCalled();
    escape();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it('the close button closes whatever the editor has open', async () => {
    await openPopupFile();
    h.dismiss.mockReturnValue(true);
    act(() => {
      id('modal-close')!.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
