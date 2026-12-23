import React from 'react';
import { ActivitySpinner } from '../../ActivitySpinner';

export function SessionLoading({ overlay = false }: { overlay?: boolean }) {
  return (
    <div
      data-id="session-loading"
      role="status"
      style={{
        flex: 1,
        display: 'grid',
        placeItems: 'center',
        ...(overlay ? { position: 'absolute', inset: 0 } : {}),
      }}
    >
      <ActivitySpinner size={24} label="Opening session" />
    </div>
  );
}
