import React from 'react';
import { Button } from 'ugly-app/client';
import type { ChatItem } from '../../../shared/harness/types';
export const FullMessageContext = React.createContext<
  null | ((item: ChatItem) => Promise<void>)
>(null);
export function FullMessage({ item }: { item: ChatItem }) {
  const load = React.useContext(FullMessageContext);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState(false);
  if (!('clipped' in item && item.clipped)) return null;
  if (!load)
    return <div>Preview only. Open the live session for full text.</div>;
  return (
    <Button
      variant="ghost"
      data-id="load-full-message"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        load(item)
          .catch(() => {
            setError(true);
          })
          .finally(() => {
            setBusy(false);
          });
      }}
    >
      {busy
        ? 'Loading…'
        : error
          ? 'Retry loading full message'
          : 'Show full message'}
    </Button>
  );
}
