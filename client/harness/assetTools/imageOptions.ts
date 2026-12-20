// Image options shared by generate_image and quote_asset (a leaf, so neither imports the other).
import type { ImageGenSize } from 'ugly-app/shared';

// ugly-app's imageGenSizes, spelled out so the task bundle does not pull ugly-app/shared
// in at runtime; `satisfies` keeps it in step with the type, a test with the values.
export const SIZES = [
  'square',
  'portrait_4_3',
  'portrait_16_9',
  'portrait_21_9',
  'landscape_4_3',
  'landscape_16_9',
  'landscape_21_9',
] as const satisfies readonly ImageGenSize[];

export const IMAGE_MODELS = [
  'seedream',
  'seedream_5',
  'flux_2_pro',
  'z_image_turbo',
  'nano_banana',
] as const;
