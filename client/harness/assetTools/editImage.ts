// edit_image: change an existing project picture by instruction. The source goes to
// seedream as a reference image (uploaded first, so a failed upload spends nothing),
// then the same quote / reserve / write / settle path as generate_image.
import { z } from 'zod';
import { precheckImage, renderImage } from './generateImage';
import { SIZES } from './imageOptions';
import type { AssetToolContext, ToolOutcome } from './outcome';
import { uploadReferences } from './references';

export const EditArgs = {
  path: z
    .string()
    .min(1)
    .describe(
      'Where to save the edited picture, relative to the project folder. Use a new name to keep the original.',
    ),
  source: z
    .string()
    .min(1)
    .describe(
      'The project picture to edit (PNG, JPEG or WebP), relative to the project folder.',
    ),
  instruction: z
    .string()
    .min(1)
    .max(4000)
    .describe('What to change, e.g. "make the sky a sunset".'),
  aspectRatio: z
    .enum(SIZES)
    .default('square')
    .describe("The result's shape; pass the source's shape to keep it."),
  overwrite: z
    .boolean()
    .default(false)
    .describe(
      'Replace the file if this session generated it before. Any other existing file is never replaced; a new name is used.',
    ),
};
export type EditArgsT = z.infer<z.ZodObject<typeof EditArgs>>;

export async function editImage(
  ctx: AssetToolContext,
  a: EditArgsT,
  signal: AbortSignal,
): Promise<ToolOutcome> {
  const pre = precheckImage(ctx, a.path, true);
  if (!pre.ok) return pre;
  const up = await uploadReferences(ctx, [a.source], signal);
  if (!up.ok) return up;
  return renderImage(
    ctx,
    {
      path: a.path,
      prompt: a.instruction,
      model: 'seedream',
      aspectRatio: a.aspectRatio,
      overwrite: a.overwrite,
      images: up.urls,
      label: a.instruction,
    },
    signal,
  );
}
