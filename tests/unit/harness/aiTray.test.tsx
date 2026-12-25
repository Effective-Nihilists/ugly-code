import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AiTray } from '../../../client/harness/ui/AiTray';
import type { AiCommentsApi } from '../../../client/harness/ui/aiCommentsApi';
import type {
  AiComment,
  AiScan,
} from '../../../shared/harness/aiCommentSchemas';

const never = (): Promise<never> => new Promise<never>(() => undefined);
const api: AiCommentsApi = {
  scan: never,
  insert: never,
  edit: never,
  remove: never,
  readFile: never,
};

function comment(over: Partial<AiComment>): AiComment {
  return {
    absPath: '/r/a.ts',
    repo: '/r',
    relPath: 'a.ts',
    line: 1,
    endLine: 1,
    opener: '//',
    body: 'b',
    rawLines: ['// @ai b'],
    origin: { kind: 'uncommitted' },
    byAgent: false,
    insertedHere: false,
    inSessionChange: false,
    ...over,
  };
}

function scan(over: Partial<AiScan>): AiScan {
  return {
    comments: [],
    truncated: false,
    timedOut: false,
    scannedAt: 0,
    errors: [],
    ...over,
  };
}

function render(s: AiScan | null, scanError: string | null = null): string {
  return renderToStaticMarkup(
    <AiTray
      scan={s}
      scanError={scanError}
      api={api}
      items={[]}
      cwd="/r"
      open
      onToggle={() => undefined}
      onOpenFile={() => undefined}
      onSend={() => undefined}
      onChanged={() => undefined}
    />,
  );
}

describe('AiTray', () => {
  it('hides Edit and Remove on rows ugly-code must not edit', () => {
    const html = render(
      scan({
        comments: [
          comment({ line: 1 }),
          comment({
            line: 2,
            rawLines: ['x(); // @ai b'],
            noEdit: true,
          }),
        ],
      }),
    );
    expect(html).toContain('data-id="ai-row-edit-a.ts:1"');
    expect(html).toContain('data-id="ai-row-remove-a.ts:1"');
    expect(html).toContain('data-id="ai-row-open-a.ts:2"');
    expect(html).not.toContain('data-id="ai-row-edit-a.ts:2"');
    expect(html).not.toContain('data-id="ai-row-remove-a.ts:2"');
  });

  it('says so when the scan stopped at 500 or ran out of time', () => {
    const one = [comment({})];
    expect(render(scan({ comments: one, truncated: true }))).toContain(
      'Showing the first 500 @ai comments',
    );
    expect(render(scan({ comments: one, timedOut: true }))).toContain(
      'The scan took too long; some comments may be missing',
    );
    const plain = render(scan({ comments: one }));
    expect(plain).not.toContain('data-id="ai-tray-note"');
  });

  it('reports scan errors inside the panel', () => {
    const html = render(scan({ errors: ['/r: fatal: bad object HEAD'] }));
    expect(html).toContain('ai-tray-error');
    expect(html).toContain('fatal: bad object HEAD');
    expect(html).not.toContain('data-id="ai-send"');
    const thrown = render(null, 'The index task is not running');
    expect(thrown).toContain('ai-tray-error');
    expect(thrown).toContain('The index task is not running');
  });

  it('distinguishes a pending scan from an empty result and allows closing both', () => {
    expect(render(scan({}))).toContain('No @ai comments found.');
    expect(render(null)).toContain('Looking for @ai comments');
    for (const html of [render(null), render(scan({}))]) {
      expect(html).toContain('ai-tray-close');
      expect(html).not.toContain('ai-send');
    }
  });
});
