import { UserPart, userPartText } from '../../../shared/harness/chatFiles';
// Read conversation events and the paired tool records only. Never replay
// developer context, reasoning or raw response_item messages.
import { CallSchema, OutputSchema, codexToolItem } from './codexRolloutItems';
import { cleanInput, scrub } from '../../../shared/harness/richOutput';
import { toolOutput } from '../toolOutput';
const response = z.object({
  type: z.literal('response_item'),
  payload: z.union([CallSchema, OutputSchema]),
});
const activity = z.object({
  type: z.literal('event_msg'),
  payload: z.object({
    type: z.literal('item_completed'),
    item: z.discriminatedUnion('type', [
      z.object({
        type: z.literal('SubAgentActivity'),
        agent_thread_id: z.string(),
        agent_path: z.string(),
        kind: z.string(),
        model: z.string().nullish(),
      }),
      z.object({
        type: z.enum(['EnteredReviewMode', 'ExitedReviewMode']),
        review: z.string(),
      }),
      z.object({ type: z.literal('Plan'), text: z.string() }),
      z.object({ type: z.literal('ImageView'), path: z.string() }),
      z.object({ type: z.literal('Sleep'), duration_ms: z.number() }),
    ]),
  }),
});
import { generatedImage } from '../codex/generatedImage';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { z } from 'zod';
import type { ChatItem } from '../../../shared/harness/types';

const event = z.object({
  type: z.literal('event_msg'),
  payload: z.discriminatedUnion('type', [
    z.object({ type: z.literal('turn_aborted') }),
    z.object({
      type: z.literal('item_completed'),
      item: z.union([
        z.object({
          type: z.literal('Extension'),
          kind: z.literal('image_gen.generation'),
          id: z.string(),
          status: z.string().optional(),
          savedPath: z.string().nullish(),
          result: z.string().nullish(),
        }),
        z.object({
          type: z.enum(['UserMessage', 'AgentMessage']),
          content: z.array(UserPart),
        }),
      ]),
    }),
    z.object({
      type: z.enum(['user_message', 'agent_message']),
      message: z.string(),
      images: z.array(z.string()).nullish(),
      local_images: z.array(z.string()).nullish(),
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
  const index = new Map<string, number>();
  let turn = 0;
  try {
    for await (const line of lines) {
      if (!line.includes('"event_msg"') && !line.includes('"response_item"'))
        continue;
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      if (line.includes('"response_item"')) {
        const r = response.safeParse(record);
        if (!r.success) continue;
        const call = r.data.payload;
        if ('output' in call) {
          const i = index.get(call.call_id),
            prev = i !== undefined ? items[i] : undefined;
          if (
            i !== undefined &&
            prev?.kind === 'tool' &&
            prev.id === call.call_id
          )
            items[i] = { ...prev, status: 'done', ...toolOutput(call.output) };
        } else {
          const item = codexToolItem(call, turn);
          index.set(item.id, items.length);
          items.push({ ...item, input: cleanInput(item.input) });
        }
        continue;
      }
      const extra = activity.safeParse(record);
      if (extra.success) {
        const it = extra.data.payload.item;
        const id = 'history-' + String(items.length);
        if (it.type === 'SubAgentActivity') {
          const key = 'agent:' + it.agent_thread_id;
          const status =
            it.kind === 'completed'
              ? 'done'
              : it.kind === 'interrupted'
                ? 'stopped'
                : 'running';
          const i = index.get(key),
            card = i !== undefined ? items[i] : undefined;
          if (i !== undefined && card?.kind === 'subagent' && card.id === key)
            items[i] = { ...card, status };
          else {
            index.set(key, items.length);
            items.push({
              kind: 'subagent',
              id: key,
              turn,
              agentId: it.agent_thread_id,
              background: true,
              description: it.agent_path,
              prompt: '',
              toolUses: 0,
              status,
              ...(it.model ? { model: it.model } : {}),
            });
          }
        } else if (it.type === 'ImageView' || it.type === 'Sleep') {
          items.push({
            kind: 'tool',
            turn,
            id,
            name: it.type === 'ImageView' ? 'Read' : 'Wait',
            input:
              it.type === 'ImageView'
                ? { file_path: it.path }
                : { durationMs: it.duration_ms },
            status: 'done',
            paths: [],
          });
        } else
          items.push({
            kind: 'assistant',
            id,
            turn,
            text:
              it.type === 'Plan'
                ? it.text
                : (it.type === 'EnteredReviewMode'
                    ? '**Review started**'
                    : '**Review findings**') +
                  '\n\n' +
                  scrub(it.review),
          });
        continue;
      }
      const parsed = event.safeParse(record);
      if (!parsed.success) continue;
      const p = parsed.data.payload;
      if (p.type === 'turn_aborted') {
        for (const card of items)
          if (card.kind === 'subagent' && card.status === 'running')
            card.status = 'stopped';
        continue;
      }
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
            ? user
              ? userPartText(p.item.content, '')
              : p.item.content.map((c) => c.text ?? '').join('')
            : ''
          : user
            ? userPartText([
                { text: p.message },
                ...(p.images ?? []).map((url) => ({ type: 'image', url })),
                ...(p.local_images ?? []).map((path) => ({
                  type: 'localImage',
                  path,
                })),
              ])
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
