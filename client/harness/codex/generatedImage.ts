import type { ChatItem } from '../../../shared/harness/types';

// Never copy the multi-megabyte base64 result or revised prompt into a
// session snapshot. Codex stores the original separately on this computer.
export function generatedImage(
  item: {
    id: string;
    savedPath?: string | null | undefined;
    status?: string | undefined;
  },
  turn: number,
): ChatItem {
  const path = item.savedPath;
  const base = { kind: 'assistant' as const, id: item.id, turn };
  if (item.status === 'failed')
    return { ...base, text: 'Image generation failed.' };
  if (
    path &&
    /[/\\]generated_images[/\\][\w-]+[/\\][\w-]+\.png$/i.test(path) &&
    !path.includes('\0')
  ) {
    return { ...base, text: 'Generated image', generatedImage: path };
  }
  return { ...base, text: 'Codex did not provide a saved image.' };
}
