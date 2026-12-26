import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { codexHistory } from '../../../client/harness/index/codexHistory';

it('reads only conversation messages across rollout formats, honoring rollbacks and an incomplete tail', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'history-'));
  try {
    const path = join(dir, 'rollout.jsonl');
    const message = (type: string, text: string) => ({
      type: 'item_completed',
      item: { type, content: [{ text }] },
    });
    const events = [
      { type: 'user_message', message: 'question' },
      { type: 'agent_message', message: 'legacy' },
      message('UserMessage', 'removed'),
      message('AgentMessage', 'removed too'),
      { type: 'thread_rolled_back', num_turns: 1 },
      message('UserMessage', 'next'),
      message('Reasoning', 'hidden'),
      message('AgentMessage', 'reply'),
    ];
    await writeFile(
      path,
      events
        .map((payload) => JSON.stringify({ type: 'event_msg', payload }))
        .join('\n') +
        '\n{"type":"response_item","payload":{"role":"user","content":"injected"}}\n{',
    );
    const result = await codexHistory(path);
    expect(result.turn).toBe(2);
    expect(result.items).toMatchObject([
      { kind: 'user', text: 'question', turn: 1 },
      { kind: 'assistant', text: 'legacy', turn: 1 },
      { kind: 'user', text: 'next', turn: 2 },
      { kind: 'assistant', text: 'reply', turn: 2 },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('recovers generated images from extension events without the encoded data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'images-'));
  try {
    const path = join(dir, 'rollout.jsonl');
    const savedPath = '/codex/generated_images/test/exec-img.png';
    await writeFile(
      path,
      JSON.stringify({
        type: 'event_msg',
        payload: {
          type: 'item_completed',
          item: {
            type: 'Extension',
            kind: 'image_gen.generation',
            id: 'exec-img',
            status: 'completed',
            result: 'private',
            savedPath,
          },
        },
      }),
    );
    expect((await codexHistory(path)).items).toEqual([
      {
        id: 'exec-img',
        kind: 'assistant',
        text: 'Generated image',
        turn: 0,
        generatedImage: savedPath,
      },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('pairs tool calls on saved phone history and restores reviews and activity', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'history-'));
  try {
    const path = join(dir, 'rollout.jsonl');
    const completed = (item: unknown) => ({
      type: 'event_msg',
      payload: { type: 'item_completed', item },
    });
    const events = [
      {
        type: 'event_msg',
        payload: { type: 'user_message', message: 'check' },
      },
      {
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: 'exec_command',
          call_id: 'c',
          arguments: '{"cmd":"ls"}',
        },
      },
      {
        type: 'response_item',
        payload: {
          type: 'function_call_output',
          call_id: 'c',
          output: 'https://example.net/result',
        },
      },
      completed({
        type: 'SubAgentActivity',
        agent_thread_id: 'agent',
        agent_path: 'helper',
        kind: 'started',
      }),
      completed({
        type: 'SubAgentActivity',
        agent_thread_id: 'agent',
        agent_path: 'helper',
        kind: 'completed',
      }),
      completed({
        type: 'SubAgentActivity',
        agent_thread_id: 'restart',
        agent_path: 'worker',
        kind: 'interacted',
      }),
      {
        type: 'event_msg',
        payload: { type: 'turn_aborted', reason: 'interrupted' },
      },
      completed({ type: 'ExitedReviewMode', review: 'test.ts:10' }),
    ];
    await writeFile(path, events.map((e) => JSON.stringify(e)).join('\n'));
    expect((await codexHistory(path)).items).toMatchObject([
      { kind: 'user' },
      { kind: 'tool', name: 'Bash', links: ['https://example.net/result'] },
      { kind: 'subagent', status: 'done' },
      { kind: 'subagent', status: 'stopped' },
      { kind: 'assistant', text: expect.stringContaining('test.ts:10') },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('keeps attachment-only user turns in legacy and current Codex history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'history-'));
  try {
    const path = join(dir, 'rollout.jsonl');
    const rows = [
      {
        type: 'user_message',
        message: '',
        images: ['data:image/png;base64,private'],
      },
      {
        type: 'item_completed',
        item: {
          type: 'UserMessage',
          content: [
            { type: 'localImage', path: '/test.png' },
            { type: 'skill', name: 'lint' },
          ],
        },
      },
    ];
    await writeFile(
      path,
      rows
        .map((payload) => JSON.stringify({ type: 'event_msg', payload }))
        .join('\n'),
    );
    expect((await codexHistory(path)).items).toMatchObject([
      { kind: 'user', turn: 1, text: 'Image · Preview unavailable' },
      { kind: 'user', turn: 2, text: 'Image · /test.png\nSkill · lint' },
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
