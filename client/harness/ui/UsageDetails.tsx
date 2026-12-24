// Details popover behind the header usage badge.
import React from 'react';
import { Modal, Pressable } from 'ugly-app/client';
import { resolveInCwd } from '../../../shared/harness/paths';
import type { HarnessKind, UsageInfo } from '../../../shared/harness/types';
import {
  assetDetailRows,
  assetSummaryRows,
  runningLine,
} from './assetSpendModel';
import { useOpenFile } from './FileLink';
import type { ValueStore } from './RunningAgents';
import { SANS, themeVars, useHarnessMode, v } from './theme';
import { UsageAccountLink } from './UsageAccountLink';
import { usageDetailRows } from './usageModel';

const ROW: React.CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  gap: 16,
  fontSize: 14,
};

/** What the popover shows; a store, because the popup renders outside the page's tree. */
export interface UsageView {
  usage: UsageInfo;
  diskBytes?: number;
}

export function UsageDetails({
  source,
  harness,
  cwd,
  onClose,
}: {
  /** Read live, so a job that ends while the popover is open shows its spend. */
  source: ValueStore<UsageView>;
  harness: HarnessKind;
  cwd: string;
  onClose: () => void;
}): React.ReactElement {
  const { usage, diskBytes } = React.useSyncExternalStore(
    source.subscribe,
    source.get,
  );
  const mode = useHarnessMode();
  const open = useOpenFile(cwd);
  const rows = usageDetailRows(usage, diskBytes);
  const assets = usage.assets;
  const summary = assets ? assetSummaryRows(assets) : [];
  const calls = assets ? assetDetailRows(assets) : [];
  const running = runningLine(assets);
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
          <div key={r.label} style={ROW}>
            <span style={{ color: v('muted') }}>{r.label}</span>
            <span
              data-id={`usage-${r.label.toLowerCase().replace(/\s+/g, '-')}`}
            >
              {r.value}
            </span>
          </div>
        ))}
        <UsageAccountLink harness={harness} />
        {assets !== undefined && (
          <div
            data-id="usage-assets"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
              ...(rows.length > 0
                ? {
                    borderTop: `1px solid ${v('line')}`,
                    paddingTop: 12,
                    marginTop: 2,
                  }
                : {}),
            }}
          >
            <div style={{ fontSize: 12.5, fontWeight: 600, color: v('muted') }}>
              Generated assets
            </div>
            {summary.map((r) => (
              <div key={r.label} style={ROW}>
                <span style={{ color: v('muted') }}>{r.label}</span>
                <span data-id={`usage-assets-${r.label.toLowerCase()}`}>
                  {r.value}
                </span>
              </div>
            ))}
            {running !== null && (
              <div
                data-id="usage-assets-running"
                style={{ fontSize: 13, color: v('muted') }}
              >
                {running}
              </div>
            )}
            {calls.map((r, i) => {
              const path = r.path;
              const label = (
                <span
                  style={{
                    minWidth: 0,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {r.label}
                </span>
              );
              const value = (
                <span style={{ flexShrink: 0, color: v('muted') }}>
                  {r.value}
                </span>
              );
              return path !== undefined ? (
                <Pressable
                  key={`${String(i)}-${path}`}
                  data-id={`usage-asset-${path}`}
                  aria-label={`Open ${path}`}
                  onPress={() => {
                    open(resolveInCwd(path, cwd), false);
                  }}
                  style={{ ...ROW, textAlign: 'left', minWidth: 0 }}
                >
                  {label}
                  {value}
                </Pressable>
              ) : (
                <div
                  key={`${String(i)}-nofile`}
                  data-id="usage-asset-failed"
                  style={{ ...ROW, minWidth: 0 }}
                >
                  {label}
                  {value}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
