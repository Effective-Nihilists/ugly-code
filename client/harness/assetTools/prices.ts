import type { PaidAssetKind } from '../../../shared/harness/types';

/** Conservative per-kind price (USD, what the user pays) used when an endpoint gives no quote. */
export const FIXED_PRICE_USD: Record<PaidAssetKind, number> = {
  image: 0.4,
  model3d: 1.2,
  sound: 0.5,
  music: 1.0,
};

export const ASSET_NOUN: Record<PaidAssetKind, string> = {
  image: 'picture',
  model3d: '3D model',
  sound: 'sound effect',
  music: 'music track',
};

/** 5 -> "$5", 4.6 -> "$4.60", 0.004 -> "$0.01" (rounded up to the cent), 0 -> "$0". */
export function formatUsd(n: number): string {
  const cents = Math.ceil(n * 100 - 1e-9);
  if (cents <= 0) return '$0';
  if (cents % 100 === 0) return `$${String(cents / 100)}`;
  return `$${(cents / 100).toFixed(2)}`;
}
