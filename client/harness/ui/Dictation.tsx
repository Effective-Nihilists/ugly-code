import React from 'react';
import { Mic } from 'lucide-react';
import { Button, useSTT, type UglyBotSocket } from 'ugly-app/client';
import { v } from './theme';

type Press = number | ' ' | 'Enter';
export type DictationStatus =
  'Listening… Release to transcribe' | 'Transcribing…' | null;

export function Dictation({
  socket,
  onText,
  onStatus,
  onError,
}: {
  socket: UglyBotSocket;
  onText: (text: string) => void;
  onStatus: (status: DictationStatus) => void;
  onError: (text: string | null) => void;
}) {
  const { start, finish, stop, listening, finalizing, error } = useSTT(socket, {
    mode: 'batch',
  });
  // A release belongs to the pointer or key that started this recording.
  // Invalidate pending transcripts on cancellation and session changes.
  const active = React.useRef<{ press: Press | null } | null>(null);
  const cancel = React.useCallback(() => {
    if (!active.current) return;
    active.current = null;
    stop();
    onStatus(null);
  }, [stop, onStatus]);
  React.useEffect(() => {
    const hide = () => {
      if (document.hidden) cancel();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && active.current) {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }
    };
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', hide);
      active.current = null;
      onStatus(null);
    };
  }, [cancel, onStatus]);
  React.useEffect(() => {
    if (error && active.current) {
      onError(error);
      cancel();
    }
  }, [error, cancel, onError]);
  function begin(press: Press) {
    if (active.current) return;
    const token = { press };
    active.current = token;
    onError(null);
    onStatus('Listening… Release to transcribe');
    void start().catch((e: unknown) => {
      if (active.current !== token) return;
      onError(e instanceof Error ? e.message : 'Could not start microphone.');
      cancel();
    });
  }
  function end(press: Press) {
    const token = active.current;
    if (token?.press !== press) return;
    token.press = null;
    onStatus('Transcribing…');
    void finish()
      .then((result) => {
        if (active.current !== token) return;
        const text = result.trim();
        if (text) onText(text);
        else onError('No speech detected. Hold the microphone and try again.');
      })
      .catch((e: unknown) => {
        if (active.current === token)
          onError(e instanceof Error ? e.message : 'Transcription failed.');
      })
      .finally(() => {
        if (active.current === token) {
          active.current = null;
          onStatus(null);
        }
      });
  }
  return (
    <span
      style={{
        display: 'flex',
        flexShrink: 0,
        touchAction: 'none',
        userSelect: 'none',
        WebkitTouchCallout: 'none',
      }}
      title="Hold to dictate, release to add text"
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0 || active.current) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        begin(e.pointerId);
      }}
      onPointerUp={(e) => {
        end(e.pointerId);
      }}
      onLostPointerCapture={(e) => {
        if (active.current?.press === e.pointerId) cancel();
      }}
      onPointerCancel={(e) => {
        if (active.current?.press === e.pointerId) cancel();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
      }}
      onBlur={() => {
        if (typeof active.current?.press === 'string') cancel();
      }}
      onKeyDown={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          if (!e.repeat) begin(e.key);
        }
      }}
      onKeyUp={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          end(e.key);
        }
      }}
    >
      <Button
        data-id="composer-dictate"
        variant="ghost"
        aria-label="Hold to dictate"
        disabled={finalizing}
        style={{
          width: 36,
          height: 40,
          padding: 0,
          color: listening ? v('del') : v('muted'),
          touchAction: 'none',
        }}
      >
        <Mic size={18} aria-hidden="true" />
      </Button>
    </span>
  );
}
