// "Open in terminal" types the resume command with Claude Code's full path,
// never a bare `claude` for the terminal's shell to look up on PATH.
import { afterEach, describe, expect, it, vi } from 'vitest';

const written: string[] = [];
const stopped: string[] = [];
const titles: string[] = [];
const cwds: string[] = [];

vi.mock('ugly-app/native', () => ({
  native: {
    terminal: {
      open: async (o: { cwd: string; title: string }) => {
        titles.push(o.title);
        cwds.push(o.cwd);
        return { id: 't1' };
      },
      write: async (_id: string, data: string) => {
        written.push(data);
      },
    },
    task: {
      enum: async () => [],
      stop: async (id: string) => {
        stopped.push(id);
      },
    },
  },
}));

const { openInTerminal, resumeCommand } =
  await import('../../../client/harness/ui/openInTerminal');

afterEach(() => {
  written.length = 0;
  stopped.length = 0;
  titles.length = 0;
  cwds.length = 0;
});

describe('openInTerminal', () => {
  it('types the detected full path, quoted', async () => {
    const r = await openInTerminal(
      'sid',
      '/w',
      'claude',
      async () => '/Users/a b/.local/bin/claude',
    );
    expect(r).toEqual({ ok: true });
    expect(written).toEqual(["'/Users/a b/.local/bin/claude' --resume sid\r"]);
    expect(stopped).toEqual(['harness:claude:sid']);
    expect(titles).toEqual(['claude']);
  });

  it('stops the Codex proxy and runs `<codex path> resume <id>` in the session folder', async () => {
    const r = await openInTerminal(
      'thr-1',
      '/w/app',
      'codex',
      async () => '/Users/a/.local/bin/codex',
    );
    expect(r).toEqual({ ok: true });
    expect(stopped).toEqual(['harness:codex:thr-1']);
    expect(written).toEqual(["'/Users/a/.local/bin/codex' resume thr-1\r"]);
    expect(titles).toEqual(['codex']);
    expect(cwds).toEqual(['/w/app']);
  });

  it('never runs a bare codex, and names Codex when it is missing', async () => {
    for (const found of ['codex', null]) {
      const r = await openInTerminal('thr-1', '/w', 'codex', async () => found);
      expect(r).toEqual({
        ok: false,
        stopped: false,
        command: 'codex resume thr-1',
        reason:
          'Codex was not found on this computer. Once it is installed, run:',
      });
      expect(written).toEqual([]);
      expect(stopped).toEqual([]);
    }
  });

  it('runs nothing when only a bare name, or nothing, is found', async () => {
    for (const found of ['claude', null]) {
      const r = await openInTerminal('sid', '/w', 'claude', async () => found);
      expect(r.ok).toBe(false);
      expect(written).toEqual([]);
      expect(stopped).toEqual([]);
    }
  });

  it('quotes for PowerShell on Windows', () => {
    expect(
      resumeCommand('sid', "C:\\Users\\o'b\\.local\\bin\\claude.exe"),
    ).toBe("& 'C:\\Users\\o''b\\.local\\bin\\claude.exe' --resume sid");
    expect(resumeCommand('sid', "/x/it's/claude")).toBe(
      "'/x/it'\\''s/claude' --resume sid",
    );
  });
});
