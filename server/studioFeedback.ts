import { z } from 'zod';
import {
  FeedbackDraft,
  feedbackMessage,
} from '../shared/harness/feedbackDraft';

// Only the explicit review action posts here. Forward the reviewed fields
// through Studio's public feedback endpoint without cookies or chat context.
export async function studioFeedback(input: unknown, post = fetch) {
  const draft = FeedbackDraft.parse(input);
  const response = await post(
    'https://studio.ugly.bot/api/feedbackReportCreateNoAuth',
    {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: { type: draft.type, description: feedbackMessage(draft) },
      }),
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!response.ok) return { ok: false };
  const reply = z
    .object({ result: z.object({ ok: z.literal(true) }) })
    .safeParse(await response.json());
  return { ok: reply.success };
}
