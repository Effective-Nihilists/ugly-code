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
