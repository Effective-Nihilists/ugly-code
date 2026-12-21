import { describe, expect, it } from 'vitest';
import {
  approvalTitle,
  groupToolRuns,
} from '../../../client/harness/ui/toolText';
import type { ChatItem } from '../../../shared/harness/types';
import { assetToolName } from '../../../shared/harness/assets';

describe('approvalTitle', () => {
  it('names blender_run in words, not by its wire name', () => {
    expect(approvalTitle(assetToolName('blender_run'))).toBe(
      'Run this Blender script?',
    );
  });

  it('any other asset tool gets its human title', () => {
    expect(approvalTitle(assetToolName('generate_image'))).toBe(
      'Generate image?',
    );
  });

  it('keeps the existing titles', () => {
    expect(approvalTitle('Bash')).toBe('Run this command?');
    expect(approvalTitle('Edit')).toBe('Edit this file?');
    expect(approvalTitle('WebFetch')).toBe('Allow WebFetch?');
  });
});

describe('groupToolRuns with messaged agents', () => {
  it('a SendMessage to a known agent is its own agent row, splitting the run', () => {
    const t = (id: string, name: string): ChatItem => ({
      kind: 'tool',
      id,
      turn: 1,
      name,
      input: {},
      status: 'done',
      paths: [],
    });
    const card: ChatItem = {
      kind: 'subagent',
      id: 'T1',
      turn: 0,
      description: 'Fix it',
      prompt: 'p',
      background: true,
      status: 'running',
      toolUses: 0,
    };
    const rows = groupToolRuns(
      [t('a', 'Read'), t('S1', 'SendMessage'), t('b', 'Bash')],
      new Map([['S1', card]]),
    );
    expect(rows.map((r) => r.kind)).toEqual(['tools', 'agent', 'tools']);
    expect(rows[1]).toMatchObject({ kind: 'agent', id: 'S1', card });
  });
});
