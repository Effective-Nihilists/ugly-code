// Read only conversation messages from the primary rollout. Reasoning, tool
// payloads and injected context in response_item records stay on the computer.
import { generatedImage } from '../codex/generatedImage';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import type { ChatItem } from '../../../shared/harness/types';

const event = z.object({
  type: z.literal('event_msg'),
  payload: z.discriminatedUnion('type', [
    z.object({
      type: z.literal('item_completed'),
      item: z.union([
        z.object({
          type: z.literal('Extension'),
          kind: z.literal('image_gen.generation'),
          id: z.string(),
          status: z.string().optional(),
          savedPath: z.string().nullish(),
        }),
        z.object({
          type: z.enum(['UserMessage', 'AgentMessage']),
          content: z.array(z.object({ text: z.string().optional() })),
        }),
      ]),
    }),
    z.object({
      type: z.enum(['user_message', 'agent_message']),
      message: z.string(),
    }),
    z.object({
      type: z.literal('thread_rolled_back'),
      num_turns: z.number().int().positive(),
    }),
  ]),
});

export async function codexHistory(path: string) {
  const input = createReadStream(path, { encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  const items: ChatItem[] = [];
  let turn = 0;
  try {
    for await (const line of lines) {
      if (
        !line.includes('"event_msg"') ||
        !/(UserMessage|AgentMessage|user_message|agent_message|thread_rolled_back|image_gen\.generation)/.test(
          line,
        )
      )
        continue;
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      const parsed = event.safeParse(record);
      if (!parsed.success) continue;
      const p = parsed.data.payload;
      if (p.type === 'thread_rolled_back') {
        turn = Math.max(0, turn - p.num_turns);
        while (items.length && items[items.length - 1].turn > turn) items.pop();
        continue;
      }
      if (p.type === 'item_completed' && p.item.type === 'Extension') {
        items.push(generatedImage(p.item, turn));
        continue;
      }
      const user =
        p.type === 'item_completed'
          ? p.item.type === 'UserMessage'
          : p.type === 'user_message';
      const text =
        p.type === 'item_completed'
          ? 'content' in p.item
            ? p.item.content.map((c) => c.text ?? '').join('')
            : ''
          : p.message;
      if (user) turn++;
      if (!text.trim()) continue;
      items.push({
        kind: user ? 'user' : 'assistant',
        id: 'history-' + String(items.length),
        turn,
        text,
      });
    }
  } finally {
    lines.close();
    input.destroy();
  }
  return { items, turn };
}
