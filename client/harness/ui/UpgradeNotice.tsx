import React from 'react';
import { Button } from 'ugly-app/client';
import { ActivitySpinner } from '../../ActivitySpinner';
import type { UpgradeWait } from '../proxy/upgradeWait';
import { v } from './theme';
export function UpgradeNotice({ state }: { state: UpgradeWait }) {
  const [confirm, setConfirm] = React.useState(false);
  return (
    <div
      data-id="session-upgrade"
      style={{
        maxWidth: 480,
        margin: 'auto',
        lineHeight: 1.5,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 12,
      }}
    >
      <div
        role="status"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          color: v('text'),
        }}
      >
        <ActivitySpinner />
        {state.stopping
          ? 'Stopping the previous task…'
          : 'Waiting for the previous task to finish…'}
      </div>
      <p>
        This session will reopen automatically.
        {state.unsupported ? ' Update Ugly Studio to enable force stop.' : ''}
      </p>
      {state.force &&
        (confirm ? (
          <>
            <p role="alert">
              Force stopping interrupts the current turn. Unsaved progress may
              be lost.
            </p>
            <Button
              data-id="upgrade-cancel"
              variant="ghost"
              onClick={() => {
                setConfirm(false);
              }}
            >
              Keep waiting
            </Button>
            <Button
              data-id="upgrade-confirm"
              variant="primary"
              onClick={state.force}
            >
              Force stop and reopen
            </Button>
          </>
        ) : (
          <Button
            data-id="upgrade-force"
            variant="primary"
            onClick={() => {
              setConfirm(true);
            }}
          >
            Force stop…
          </Button>
        ))}
    </div>
  );
}
