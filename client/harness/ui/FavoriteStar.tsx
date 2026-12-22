// The favorite toggle: an outlined star, filled in the accent colour when on.
// (Amber is reserved for "needs you", so it is never used here.)
import React from 'react';
import { Pressable } from 'ugly-app/client';
import { v } from './theme';

const STAR =
  'M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 17l-5.4 2.9 1.1-6.1-4.5-4.2 6.1-.8z';

export function FavoriteStar({
  sessionId,
  on,
  onToggle,
  size = 32,
  status,
  idPrefix = 'favorite',
}: {
  sessionId: string;
  on: boolean;
  onToggle: () => void;
  size?: number;
  status?: React.ReactNode;
  idPrefix?: string;
}): React.ReactElement {
  return (
    <Pressable
      data-id={`${idPrefix}-${sessionId}`}
      aria-label={on ? 'Remove from favorites' : 'Add to favorites'}
      aria-pressed={on}
      onPress={onToggle}
      style={{
        position: 'relative',
        width: size,
        height: size,
        borderRadius: size / 2,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        color: on ? v('accent') : v('muted'),
      }}
    >
      {status}
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill={on ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={STAR} />
      </svg>
    </Pressable>
  );
}

/** Row stars show on hover, on focus, when on, and always on touch screens. */
export const FAVORITE_ROW_CSS = `
.h-fav{opacity:0;transition:opacity .15s}
.h-row:hover .h-fav,.h-fav:focus-within,.h-fav[data-on="1"]{opacity:1}
@media (hover: none){.h-fav{opacity:1}}
`;
