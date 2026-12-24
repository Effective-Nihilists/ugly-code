import React from 'react';
import { Menu } from 'lucide-react';
import { Pressable } from 'ugly-app/client';
import { SessionFrameContext } from './sessionFrame';

export function NavigationMenuButton() {
  const frame = React.useContext(SessionFrameContext);
  if (!frame || frame.desktop) return null;
  return (
    <Pressable
      as="button"
      data-id="navigation-menu"
      aria-label="Sessions and Git"
      aria-haspopup="dialog"
      aria-expanded={frame.drawerOpen}
      onPress={frame.togglePanel}
      style={{
        display: 'grid',
        placeItems: 'center',
        width: 36,
        height: 36,
        flexShrink: 0,
        color: 'inherit',
      }}
    >
      <Menu size={20} aria-hidden />
    </Pressable>
  );
}
