// The language server chip in the editor header (spec ruling 17): which server serves
// this file, its setup and failure states with Retry, and the file's problem count.
// Muted colours only: nothing here needs the user.
import React from 'react';
import { Button } from 'ugly-app/client';
import type { LspState } from '../../../shared/harness/lspSchemas';
import { v } from './theme';

export interface EditorLspStatus {
  /** The server's display name ("TypeScript"), or the whole text when `state` is none. */
  label: string;
  state: LspState | 'none';
  detail?: string;
  errors: number;
  warnings: number;
}

export function chipView(s: EditorLspStatus): { text: string; retry: boolean } {
  switch (s.state) {
    case 'none':
      return { text: s.label, retry: false };
    case 'installing':
      return { text: `Setting up ${s.label}...`, retry: false };
    case 'starting':
      return { text: `Starting ${s.label}...`, retry: false };
    case 'ready':
      return { text: s.label, retry: false };
    case 'unavailable':
      return {
        text: s.detail ?? `No ${s.label} language server`,
        retry: false,
      };
    case 'stopped':
    case 'error':
      return { text: `${s.label} stopped`, retry: true };
  }
}

/** "No language server for .rb", or the file name when it has no extension. */
export function noServerLabel(path: string): string {
  const name = path.slice(
    Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1,
  );
  const dot = name.lastIndexOf('.');
  return `No language server for ${dot > 0 ? name.slice(dot) : name}`;
}

export function problemsText(errors: number, warnings: number): string {
  const part = (n: number, one: string): string =>
    n === 0 ? '' : `${n} ${one}${n === 1 ? '' : 's'}`;
  return [part(errors, 'error'), part(warnings, 'warning')]
    .filter((x) => x !== '')
    .join(', ');
}

export function LspStatusChip({
  status,
  onRetry,
}: {
  status: EditorLspStatus;
  onRetry: () => void;
}): React.ReactElement | null {
  const { text, retry } = chipView(status);
  if (text === '') return null;
  const problems =
    status.state === 'ready'
      ? problemsText(status.errors, status.warnings)
      : '';
  return (
    <span
      data-id="code-lsp-status"
      data-state={status.state}
      title={status.detail ?? text}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        flexShrink: 0,
        maxWidth: 320,
        color: v('muted'),
        fontSize: 12,
        whiteSpace: 'nowrap',
      }}
    >
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
        {text}
      </span>
      {problems !== '' && <span data-id="code-lsp-problems">{problems}</span>}
      {retry && (
        <Button
          data-id="code-lsp-retry"
          aria-label={`Start ${status.label} again`}
          variant="ghost"
          onClick={onRetry}
        >
          Retry
        </Button>
      )}
    </span>
  );
}
