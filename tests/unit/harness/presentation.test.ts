import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  claudeFileTools,
  codexFileArgs,
} from '../../../client/harness/proxy/fileTools';
import {
  attachView,
  splitView,
} from '../../../client/harness/ui/presentationContext';
import { groupToolRuns } from '../../../client/harness/ui/toolText';
import {
  presentationOf,
  safeLocation,
} from '../../../shared/harness/presentation';
import type { ChatItem } from '../../../shared/harness/types';

const file = { file: 'src/view.ts', startLine: 3, endLine: 7 };
const show: Extract<ChatItem, { kind: 'tool' }> = {
  kind: 'tool',
  name: 'mcp__ugly_files__file_show',
  id: 'show',
  input: file,
  status: 'done',
  turn: 1,
  paths: [],
};
const tour = {
  ...show,
  id: 'tour',
  name: 'mcp__ugly_files__file_explain',
  input: {
    title: 'Page',
    steps: [
      {
        title: 'Source',
        explanation: 'Entry',
        locations: [file, { file: 'demo.html' }],
      },
    ],
  },
};

describe('file presentations', () => {
  it('keeps complete presentations out of collapsed tool groups', () => {
    expect(
      groupToolRuns([{ ...show, name: 'Read' }, show, tour]).map(
        (row) => row.kind,
      ),
    ).toEqual(['tools', 'item', 'item']);
    expect(presentationOf(tour)?.steps[0].locations).toHaveLength(2);
    expect(presentationOf(show)?.tour).toBe(false);
    for (const update of [
      { status: 'running' as const },
      { status: 'error' as const },
      { stopped: true },
      { name: 'mcp__other__file_show' },
      { input: { file: 'a', startLine: 0 } },
      { input: {} },
    ])
      expect(presentationOf({ ...show, ...update })).toBeNull();
  });
  it('rejects invalid references before reading a file', () => {
    for (const path of [
      '../foo',
      'a/../b',
      '/work2/a',
      'https://example.org/file',
      'file:/etc',
      'a\0b',
      'a\\..\\b',
    ])
      expect(safeLocation({ file: path }, '/work')).toBe(false);
    expect(safeLocation({ ...file, endLine: 1 }, '/work')).toBe(false);
    expect(safeLocation(file, '/work')).toBe(true);
  });
  it('freezes a question at send and preserves slash commands and malformed text', () => {
    const v = {
      file: file.file,
      type: 'source',
      lines: [3, 7] as [number, number],
      excerpt: 'const a=3',
    };
    const sent = attachView('Why?', v);
    v.lines[0] = 6;
    expect(splitView(sent)).toEqual({
      text: 'Why?',
      view: { file: file.file, type: 'source', lines: [3, 7] },
    });
    expect(splitView(sent + '!').text).toBe(sent + '!');
    expect(attachView('/compact', v)).toBe('/compact');
    expect(attachView('Why?', null)).toBe('Why?');
  });
  it('exposes matching tools to Claude and a local Codex stdio client', () => {
    const args = codexFileArgs(process.execPath);
    const entry = args.find((s) =>
      s.startsWith('mcp_servers.ugly_files.args='),
    )!;
    const scriptArgs = JSON.parse(
      entry.slice(entry.indexOf('=') + 1),
    ) as string[];
    const input = [
      { method: 'tools/list' },
      {
        method: 'tools/call',
        params: {
          name: 'feedback',
          arguments: {
            type: 'bug',
            title: 'Broken copy button',
            description: 'Disappears on scroll',
          },
        },
      },
      {
        method: 'tools/call',
        params: {
          name: 'feedback',
          arguments: {
            type: 'feature',
            requestedCli: 'fd',
            title: 'Add fd',
            description: 'Find files',
          },
        },
      },
      {
        method: 'tools/call',
        params: {
          name: 'feedback',
          arguments: {
            type: 'feature',
            requestedCli: 'fd; ls',
            title: 'Bad',
            description: 'Test',
          },
        },
      },
      { method: 'tools/call', params: { name: 'file_show', arguments: file } },
      {
        method: 'tools/call',
        params: { name: 'file_explain', arguments: tour.input },
      },
      {
        method: 'tools/call',
        params: { name: 'file_show', arguments: { file: '../bad' } },
      },
    ]
      .map((body, id) => JSON.stringify({ jsonrpc: '2.0', id, ...body }))
      .join('\n');
    const result = spawnSync(process.execPath, scriptArgs, {
      input,
      encoding: 'utf8',
      timeout: 5000,
    });
    expect(result.status).toBe(0);
    const replies = result.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line).result);
    expect(
      replies[0].tools.map(
        (t: { name: string }) => 'mcp__ugly_files__' + t.name,
      ),
    ).toEqual(claudeFileTools('/work').names);
    expect(replies[0].tools[0]).toMatchObject({
      name: 'feedback',
      annotations: { readOnlyHint: true },
    });
    expect(replies[1].content[0].text).toContain('Draft');
    expect(replies[2].content[0].text).toContain('Draft');
    expect(replies[3].isError).toBe(true);
    expect(replies.slice(4).map((r) => r.isError)).toEqual([
      false,
      false,
      true,
    ]);
  });
});
