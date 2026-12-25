import React from 'react';
import { Pressable } from 'ugly-app/client';

export function SidebarAddButton({
  'data-id': id,
  label,
  onPress,
}: {
  'data-id': string;
  'label': string;
  'onPress': () => void;
}): React.ReactElement {
  return (
    <div className="h-pnew">
      <Pressable
        as="button"
        data-id={id}
        aria-label={label}
        onPress={onPress}
        activeOpacity={0.7}
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M12 5v14M5 12h14" />
        </svg>
      </Pressable>
    </div>
  );
}
