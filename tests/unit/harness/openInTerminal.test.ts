// "Open in terminal" types the resume command with Claude Code's full path,
// never a bare `claude` for the terminal's shell to look up on PATH.
import { afterEach, describe, expect, it, vi } from 'vitest';

const written: string[] = [];
const stopped: string[] = [];

vi.mock('ugly-app/native', () => ({
  native: {
    terminal: {
      open: async () => ({ id: 't1' }),
      write: async (_id: string, data: string) => {
        written.push(data);
      },
    },
    task: {
      stop: async (id: string) => {
        stopped.push(id);
      },
    },
  },
}));

const { openInTerminal, resumeCommand } = await import(
  '../../../client/harness/ui/openInTerminal'
);

afterEach(() => {
  written.length = 0;
  stopped.length = 0;
});

describe('openInTerminal', () => {
  it('types the detected full path, quoted', async () => {
    const r = await openInTerminal('sid', '/w', async () => '/Users/a b/.local/bin/claude');
    expect(r).toEqual({ ok: true });
    expect(written).toEqual(["'/Users/a b/.local/bin/claude' --resume sid\r"]);
  });

  it('runs nothing when only a bare name, or nothing, is found', async () => {
    for (const found of ['claude', null]) {
      const r = await openInTerminal('sid', '/w', async () => found);
      expect(r.ok).toBe(false);
      expect(written).toEqual([]);
      expect(stopped).toEqual([]);
    }
  });

  it('quotes for PowerShell on Windows', () => {
    expect(resumeCommand('sid', "C:\\Users\\o'b\\.local\\bin\\claude.exe")).toBe(
      "& 'C:\\Users\\o''b\\.local\\bin\\claude.exe' --resume sid",
    );
    expect(resumeCommand('sid', "/x/it's/claude")).toBe(
      "'/x/it'\\''s/claude' --resume sid",
    );
  });
});
