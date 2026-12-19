// The "..." menu: model, interrupt, open in terminal.
import React from 'react';
import { Button, Modal } from 'ugly-app/client';
import type { ProxyHandle } from '../proxy/proxyClient';
import type { TerminalResult } from './openInTerminal';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

export const MODELS: { id: string; label: string }[] = [
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' },
];

export function SessionMenu({
  handle,
  model,
  running,
  onClose,
  onOpenTerminal,
}: {
  handle: ProxyHandle;
  model: string;
  running: boolean;
  onClose: () => void;
  onOpenTerminal: () => Promise<TerminalResult>;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [note, setNote] = React.useState<string | null>(null);
  const [fallback, setFallback] = React.useState<string | null>(null);
  const [confirming, setConfirming] = React.useState(false);
  const run = (p: Promise<unknown>): void => {
    p.then(onClose).catch((e: unknown) => {
      setNote(e instanceof Error ? e.message : String(e));
    });
  };
  // A failure after our proxy was stopped is handed to the page (onOpenTerminal
  // switches it to the hand-off view with the copyable command), so the menu closes.
  const openTerminal = async (): Promise<void> => {
    setConfirming(false);
    const r = await onOpenTerminal();
    if (r.ok || r.stopped) onClose();
    else {
      setNote(r.reason);
      setFallback(r.command);
    }
  };
  return (
    <Modal title="Session" onClose={onClose} width={340} data-id="session-menu">
      <div style={{ ...themeVars(mode), fontFamily: SANS, color: v('text'), display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span style={{ fontSize: 12.5, color: v('muted') }}>Model</span>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {MODELS.map((m) => (
            <Button
              key={m.id}
              data-id={`model-${m.id}`}
              variant={model.toLowerCase().includes(m.id) ? 'primary' : 'ghost'}
              onClick={() => {
                run(handle.setModel(m.id));
              }}
            >
              {m.label}
            </Button>
          ))}
        </div>
        <Button
          data-id="menu-interrupt"
          variant="ghost"
          disabled={!running}
          onClick={() => {
            run(handle.interrupt());
          }}
        >
          Interrupt
        </Button>
        {confirming ? (
          <div data-id="terminal-confirm" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={{ fontSize: 13.5, lineHeight: 1.45 }}>
              Claude is still working. Stop this turn and continue in a terminal?
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <Button
                data-id="terminal-confirm-yes"
                variant="primary"
                onClick={() => {
                  void openTerminal();
                }}
              >
                Stop and open
              </Button>
              <Button
                data-id="terminal-confirm-cancel"
                variant="ghost"
                onClick={() => {
                  setConfirming(false);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <Button
            data-id="menu-open-terminal"
            variant="ghost"
            onClick={() => {
              if (running) setConfirming(true);
              else void openTerminal();
            }}
          >
            Open in terminal
          </Button>
        )}
        {note !== null && (
          <div data-id="menu-note" style={{ fontSize: 13, color: v('muted'), lineHeight: 1.4 }}>
            {note}
          </div>
        )}
        {fallback !== null && (
          <div data-id="menu-command" style={{ fontFamily: MONO, fontSize: 12.5, background: v('raised'), borderRadius: 10, padding: '10px 12px', userSelect: 'all', wordBreak: 'break-all' }}>
            {fallback}
          </div>
        )}
      </div>
    </Modal>
  );
}
