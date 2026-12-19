// Details popover behind the header usage badge.
import React from 'react';
import { Modal } from 'ugly-app/client';
import type { UsageInfo } from '../../../shared/harness/types';
import { SANS, themeVars, useHarnessMode, v } from './theme';
import { usageDetailRows } from './usageModel';

export function UsageDetails({
  usage,
  diskBytes,
  onClose,
}: {
  usage: UsageInfo;
  diskBytes?: number;
  onClose: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const rows = usageDetailRows(usage, diskBytes);
  return (
    <Modal title="Usage" onClose={onClose} width={340} data-id="usage-details">
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        {rows.map((r) => (
          <div
            key={r.label}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              gap: 16,
              fontSize: 14,
            }}
          >
            <span style={{ color: v('muted') }}>{r.label}</span>
            <span
              data-id={`usage-${r.label.toLowerCase().replace(/\s+/g, '-')}`}
            >
              {r.value}
            </span>
          </div>
        ))}
      </div>
    </Modal>
  );
}
