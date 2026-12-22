import { toolOutput } from '../toolOutput';
import type { ChatItem } from '../../../shared/harness/types';

// Never copy the multi-megabyte base64 result or revised prompt into a
// session snapshot. Codex stores the original separately on this computer.
export function generatedImage(
  item: {
    id: string;
    result?: string | null | undefined;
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
  if (
    item.result &&
    /^[A-Za-z0-9+/]+=*$/.test(item.result) &&
    item.result.startsWith('iVBOR')
  ) {
    const { blocks } = toolOutput([
      { type: 'image', mimeType: 'image/png', data: item.result },
    ]);
    if (blocks) return { ...base, text: 'Generated image', blocks };
  }
  return { ...base, text: 'Codex did not provide a saved image.' };
}
