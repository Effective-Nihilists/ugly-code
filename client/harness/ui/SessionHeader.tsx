// Header: back, title, Chat / Code / Changes, usage badge and the "..." menu.
import React from 'react';
import { Pressable } from 'ugly-app/client';
import type {
  ProxySnapshot,
  SubagentItem,
} from '../../../shared/harness/types';
import {
  createValueStore,
  RunningAgents,
  runningAgentsLabel,
} from './RunningAgents';
import type { ProxyHandle } from '../proxy/proxyClient';
import { forkBlockedReason } from '../../../shared/harness/forks';
import { LocalFilesContext } from './localFiles';
import { useRouter } from '../../router';
import type { TerminalResult } from './openInTerminal';
import { FavoriteStar } from './FavoriteStar';
import { ForksPill } from './ForksPill';
import { GlassTabs } from './GlassTabs';
import { SessionFrameContext } from './sessionFrame';
import { PanelToggleIcon } from './SessionPanel';
import { SessionMenu } from './SessionMenu';
import type { Restored } from './undoFlow';
import { openAnchoredMenu } from './AnchoredMenu';
import { UsageDetails, type UsageView } from './UsageDetails';
import { usageBadgeText } from './usageModel';
import { v } from './theme';

export type SessionTab = 'chat' | 'code' | 'changes';

const round = {
  width: 36,
  height: 36,
  borderRadius: 18,
  border: `1px solid ${v('line')}`,
  background: v('surface'),
  color: v('text'),
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
} as const;

export function SessionHeader({
  sessionId,
  favorite,
  onToggleFavorite,
  title,
  subtitle,
  tab,
  onTab,
  changesCount,
  diskBytes,
  snap,
  handle,
  onBack,
  onOpenTerminal,
  onStopped,
  onRestored,
  onRename,
  runningAgents = [],
  onOpenAgent,
  forks,
  onForkLast,
}: {
  sessionId: string;
  favorite: boolean;
  onToggleFavorite: () => void;
  title: string;
  subtitle: string;
  tab: SessionTab;
  onTab: (t: SessionTab) => void;
  changesCount: number;
  diskBytes?: number;
  snap: ProxySnapshot | null;
  handle: ProxyHandle | null;
  onBack: () => void;
  onOpenTerminal: () => Promise<TerminalResult>;
  onStopped: () => void;
  onRestored: (r: Restored) => void;
  onRename: () => void;
  /** Sub-agents of this session that are running now. */
  runningAgents?: SubagentItem[];
  onOpenAgent?: (toolUseId: string) => void;
  /** The session family's forks for the pill; absent when this harness cannot fork. */
  forks?: React.ComponentProps<typeof ForksPill>;
  /** The menu's "Fork from the last turn", with that turn; absent when this harness cannot fork. */
  onForkLast?: (turn: number) => void;
}): React.ReactElement {
  const router = useRouter();
  const frame = React.useContext(SessionFrameContext);
  const usage = snap ? usageBadgeText(snap.usage, diskBytes) : null;
  const week = snap?.usage.weekPct;

  // The usage popover, like the agents popup, keeps showing live spend after it opens.
  const usageInfo = snap?.usage;
  const usageView = React.useMemo<UsageView | null>(
    () =>
      usageInfo === undefined
        ? null
        : {
            usage: usageInfo,
            ...(diskBytes !== undefined ? { diskBytes } : {}),
          },
    [usageInfo, diskBytes],
  );
  const [usageStore] = React.useState(() =>
    createValueStore<UsageView>(usageView ?? { usage: {} }),
  );
  React.useEffect(() => {
    if (usageView !== null) usageStore.set(usageView);
  }, [usageStore, usageView]);

  const local = React.useContext(LocalFilesContext);
  const openUsage = (): void => {
    if (snap === null) return;
    const pop = router.openPopup(
      <LocalFilesContext.Provider value={local}>
        <UsageDetails
          source={usageStore}
          cwd={snap.cwd}
          onClose={() => {
            pop.hide();
          }}
        />
      </LocalFilesContext.Provider>,
      { mode: 'transient' },
    );
  };

  // The popup keeps showing the live list after it opens.
  const [agentsStore] = React.useState(() =>
    createValueStore<SubagentItem[]>(runningAgents),
  );
  React.useEffect(() => {
    agentsStore.set(runningAgents);
  }, [agentsStore, runningAgents]);

  const openAgents = (): void => {
    if (onOpenAgent === undefined) return;
    const pop = router.openPopup(
      <RunningAgents
        source={agentsStore}
        onOpen={onOpenAgent}
        onClose={() => {
          pop.hide();
        }}
      />,
      { mode: 'transient' },
    );
  };

  const menuAnchor = React.useRef<HTMLSpanElement>(null);
  const openMenu = (): void => {
    if (handle === null || snap === null) return;
    const lastEnded = snap.items.reduce(
      (n, i) => (i.kind === 'turnEnd' ? Math.max(n, i.turn) : n),
      0,
    );
    // A Codex session with no finished turn, or one whose turns are unknown, cannot fork.
    const blocked = forkBlockedReason(snap.harness, lastEnded, snap.noFork);
    openAnchoredMenu(
      router,
      menuAnchor.current,
      (close) => (
        <SessionMenu
          handle={handle}
          harness={snap.harness}
          running={snap.state === 'running' || snap.state === 'needs_you'}
          onClose={close}
          onOpenTerminal={onOpenTerminal}
          onStopped={onStopped}
          onRestored={onRestored}
          onRename={onRename}
          {...(onForkLast !== undefined
            ? {
                fork: {
                  // Only finished turns fork (ruling 6): the last one with a turn end.
                  disabled:
                    lastEnded < 1 ||
                    blocked !== undefined ||
                    snap.state === 'running' ||
                    snap.state === 'needs_you' ||
                    snap.state === 'starting' ||
                    snap.queued.length > 0,
                  ...(blocked !== undefined ? { hint: blocked } : {}),
                  onFork: () => {
                    onForkLast(lastEnded);
                  },
                },
              }
            : {})}
        />
      ),
      { 'data-id': 'session-menu', 'width': 300 },
    );
  };

  return (
    <header
      data-id="session-header"
      style={{
        display: 'flex',
        // Desktop never wraps: the title truncates first, then the usage label
        // collapses to its ring. Narrow (phone) widths still wrap.
        flexWrap: frame?.desktop === true ? 'nowrap' : 'wrap',
        alignItems: 'center',
        gap: 12,
        padding: '14px 24px',
        containerType: 'inline-size',
      }}
    >
      {/* A narrow header keeps the counts and drops the words (usage keeps its ring),
          so the title, tabs and pills all fit beside the session list and the rail. */}
      <style>{`.h-narrow { display: none; } @container (max-width: 860px) { .h-usage-text, .h-wide { display: none; } .h-narrow { display: inline-flex; } }`}</style>
      <div
        style={{
          flex: frame?.desktop === true ? '1 1 0' : '1 1 240px',
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          minWidth: 0,
        }}
      >
        {frame?.desktop === true && (
          <Pressable
            data-id="panel-toggle"
            aria-label={
              frame.panelOpen ? 'Hide session list' : 'Show session list'
            }
            aria-expanded={frame.panelOpen}
            onPress={frame.togglePanel}
            style={round}
          >
            <PanelToggleIcon />
          </Pressable>
        )}
        <Pressable
          data-id="session-back"
          aria-label="All sessions"
          onPress={onBack}
          style={round}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M15 6l-6 6 6 6" />
          </svg>
        </Pressable>
        <div style={{ minWidth: 0 }}>
          <div
            data-id="session-title"
            style={{
              fontWeight: 600,
              fontSize: 14.5,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {title}
          </div>
          <div
            style={{
              color: v('muted'),
              fontSize: 12.5,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {subtitle}
          </div>
        </div>
        <FavoriteStar
          sessionId={sessionId}
          on={favorite}
          onToggle={onToggleFavorite}
        />
      </div>
      <div
        style={{
          flex: frame?.desktop === true ? '0 1 320px' : '1 1 260px',
          minWidth: frame?.desktop === true ? 220 : undefined,
          maxWidth: 360,
        }}
      >
        <GlassTabs
          data-id="session-tabs"
          ariaLabel="Session view"
          idPrefix="tab-"
          tabs={[
            { key: 'chat', label: 'Chat' },
            { key: 'code', label: 'Code' },
            {
              key: 'changes',
              label: changesCount > 0 ? `Changes ${changesCount}` : 'Changes',
            },
          ]}
          selected={tab}
          onSelect={onTab}
        />
      </div>
      <div
        style={{
          flex: frame?.desktop === true ? '0 0 auto' : '1 1 160px',
          display: 'flex',
          justifyContent: 'flex-end',
          alignItems: 'center',
          gap: 8,
        }}
      >
        {/* In Chat the strip above the composer shows them. */}
        {runningAgents.length > 0 && tab !== 'chat' && (
          <Pressable
            data-id="running-agents-badge"
            aria-label={`${runningAgentsLabel(runningAgents.length)}: show them`}
            onPress={openAgents}
            style={{
              height: 36,
              padding: '0 14px',
              borderRadius: 18,
              background: v('accentSoft'),
              color: v('accent'),
              fontSize: 12.5,
              fontWeight: 500,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              whiteSpace: 'nowrap',
            }}
          >
            <span
              aria-hidden="true"
              style={{
                width: 7,
                height: 7,
                borderRadius: 4,
                background: v('accent'),
              }}
            />
            {runningAgents.length}
            <span className="h-wide">
              {runningAgentsLabel(runningAgents.length).slice(
                String(runningAgents.length).length,
              )}
            </span>
          </Pressable>
        )}
        {forks !== undefined && <ForksPill {...forks} />}
        {usage !== null && (
          <Pressable
            data-id="usage-badge"
            aria-label="Usage details"
            onPress={openUsage}
            style={{
              height: 36,
              padding: '0 14px',
              borderRadius: 18,
              border: `1px solid ${v('line')}`,
              background: v('surface'),
              color: v('muted'),
              fontSize: 12.5,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              whiteSpace: 'nowrap',
            }}
          >
            {week !== undefined && (
              <svg
                width="16"
                height="16"
                viewBox="0 0 36 36"
                aria-hidden="true"
              >
                <circle
                  cx="18"
                  cy="18"
                  r="14"
                  fill="none"
                  stroke="var(--h-line)"
                  strokeWidth="5"
                />
                <circle
                  cx="18"
                  cy="18"
                  r="14"
                  fill="none"
                  stroke="var(--h-accent)"
                  strokeWidth="5"
                  strokeDasharray={`${Math.min(100, Math.max(0, week)) * 0.88} 88`}
                  transform="rotate(-90 18 18)"
                />
              </svg>
            )}
            {/* No week ring (Codex before its first rate-limit report): keep the words, or the pill is empty. */}
            <span className={week !== undefined ? 'h-usage-text' : undefined}>
              {usage}
            </span>
          </Pressable>
        )}
        {handle !== null && (
          <span ref={menuAnchor} style={{ display: 'flex', flexShrink: 0 }}>
            <Pressable
              data-id="session-menu-open"
              aria-label="More: model, interrupt, open in terminal, stop"
              onPress={openMenu}
              style={round}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <circle cx="5" cy="12" r="1.8" />
                <circle cx="12" cy="12" r="1.8" />
                <circle cx="19" cy="12" r="1.8" />
              </svg>
            </Pressable>
          </span>
        )}
      </div>
    </header>
  );
}
