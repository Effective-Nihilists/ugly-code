// The editor header's language server chip (spec ruling 17).
import { describe, expect, it } from 'vitest';
import {
  chipView,
  noServerLabel,
  problemsText,
} from '../../../../client/harness/ui/LspStatusChip';

const s = (
  state: Parameters<typeof chipView>[0]['state'],
  detail?: string,
  label = 'TypeScript',
) => ({ label, state, errors: 0, warnings: 0, ...(detail ? { detail } : {}) });

describe('chipView', () => {
  it('installing reads "Setting up TypeScript..."', () => {
    expect(chipView(s('installing'))).toEqual({
      text: 'Setting up TypeScript...',
      retry: false,
    });
  });

  it('ready shows the server name', () => {
    expect(chipView(s('ready')).text).toBe('TypeScript');
  });

  it('starting says so', () => {
    expect(chipView(s('starting')).text).toBe('Starting TypeScript...');
  });

  it('unavailable shows the detail', () => {
    expect(
      chipView(s('unavailable', 'Install gopls to get Go features.', 'Go')),
    ).toEqual({ text: 'Install gopls to get Go features.', retry: false });
  });

  it('unavailable without a detail still says what is missing', () => {
    expect(chipView(s('unavailable', undefined, 'Go')).text).toBe(
      'No Go language server',
    );
  });

  it('error shows Retry', () => {
    expect(chipView(s('error', 'The server exited (code 1)'))).toEqual({
      text: 'TypeScript stopped',
      retry: true,
    });
  });

  it('stopped shows Retry', () => {
    expect(chipView(s('stopped')).retry).toBe(true);
  });

  it('none shows the label as is', () => {
    expect(
      chipView(s('none', undefined, 'No language server for .rb')),
    ).toEqual({ text: 'No language server for .rb', retry: false });
  });
});

describe('noServerLabel', () => {
  it('names the extension, or the file when it has none', () => {
    expect(noServerLabel('/p/app/model.rb')).toBe('No language server for .rb');
    expect(noServerLabel('/p/Dockerfile')).toBe(
      'No language server for Dockerfile',
    );
  });
});

describe('problemsText', () => {
  it('counts errors and warnings', () => {
    expect(problemsText(0, 0)).toBe('');
    expect(problemsText(1, 0)).toBe('1 error');
    expect(problemsText(2, 1)).toBe('2 errors, 1 warning');
    expect(problemsText(0, 3)).toBe('3 warnings');
  });
});
