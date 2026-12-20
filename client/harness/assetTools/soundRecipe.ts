// The SoundAssetRecipe for a sound effect or a music track. Kept apart from the tool so
// quote.ts can build one without importing the tool (which imports quote.ts).
import type { SoundAssetRecipe } from 'ugly-app/shared';

export function soundRecipe(
  kind: 'sound' | 'music',
  a: { prompt: string; durationSeconds: number; loop: boolean },
): SoundAssetRecipe {
  if (kind === 'sound')
    return {
      provider: 'wiro',
      kind: 'sfx',
      model: 'stabilityai/stable-audio-3-small-sfx',
      prompt: a.prompt,
      durationSeconds: a.durationSeconds,
      loop: false,
    };
  // The music model rejects native loop, so a loop is asked for in the prompt instead.
  return {
    provider: 'fal',
    kind: 'music',
    model: 'fal-ai/stable-audio-3/small/music/text-to-audio',
    prompt: a.loop ? `${a.prompt}, seamless loop` : a.prompt,
    durationSeconds: a.durationSeconds,
    loop: false,
  };
}
