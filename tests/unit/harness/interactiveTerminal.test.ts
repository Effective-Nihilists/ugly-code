import { it, expect, vi } from 'vitest';
import { runInteractiveTerminal } from '../../../client/harness/ui/interactiveTerminal';
const terminal = vi.hoisted(() => ({ run: vi.fn(), close: vi.fn() }));
vi.mock('ugly-app/native', () => ({ native: { terminal } }));
it.each([null, 1])(
  'keeps a failed or cancelled terminal available for inspection (%s)',
  async (exitCode) => {
    terminal.run.mockResolvedValue({ exitCode, id: 'dialog' });
    await expect(
      runInteractiveTerminal('Login', 'gh', ['auth', 'login']),
    ).rejects.toThrow();
    expect(terminal.close).not.toHaveBeenCalled();
  },
);
