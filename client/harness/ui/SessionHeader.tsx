import { NavigationMenuButton } from './NavigationMenuButton';
// Header: back, title, Chat / Code, usage badge and the "..." menu.
import { ActivitySpinner } from '../../ActivitySpinner';
import { openAppSettings } from './AppSettings';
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
import { SessionTurnActions } from './SessionTurnActions';
import { LocalFilesContext } from './localFiles';
import { useRouter } from '../../router';
import type { TerminalResult } from './openInTerminal';
import { FavoriteStar } from './FavoriteStar';
import { ForksPill } from './ForksPill';
import { GlassTabs } from './GlassTabs';
import { SessionFrameContext } from './sessionFrame';
import { PanelToggleIcon } from './SessionPanel';
import { AgentSettings } from './AgentSettings';
import { SessionMenu } from './SessionMenu';
import type { Restored } from './undoFlow';
import { MenuItem, openAnchoredMenu } from './AnchoredMenu';
import { UsageDetails, type UsageView } from './UsageDetails';
import { usageBadgeText, hostBadgeText } from './usageModel';
import { DISPLAY, v } from './theme';

export type SessionTab = 'chat' | 'code' | 'changes';

const round = {
  width: 36,
  height: 36,
  borderRadius: 8,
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
  diskBytes,
  snap,
  handle,
  onBack,
  onOpenTerminal,
  onStopped,
  onRestored,
  onRename,
  onDelete,
  runningAgents = [],
  onOpenAgent,
  forks,
  onFork,
  onUndo,
  onComments,
  onFiles,
}: {
  sessionId: string;
  favorite: boolean;
  onToggleFavorite: () => void;
  title: string;
  subtitle: string;
  tab: SessionTab;
  onTab: (t: SessionTab) => void;
  diskBytes?: number;
  snap: ProxySnapshot | null;
  handle: ProxyHandle | null;
  onBack: () => void;
  onOpenTerminal: () => Promise<TerminalResult>;
  onStopped: () => void;
  onRestored: (r: Restored) => void;
  onRename: () => void;
  onDelete: () => Promise<void>;
  /** Sub-agents of this session that are running now. */
  runningAgents?: SubagentItem[];
  onOpenAgent?: (toolUseId: string) => void;
  /** The session family's forks for the pill; absent when this harness cannot fork. */
  forks?: React.ComponentProps<typeof ForksPill>;
  onComments: () => void;
  onFiles?: () => void;
  onUndo: (turn: number) => void;
  onFork?: (turn: number) => void;
}): React.ReactElement {
  const router = useRouter();
  const frame = React.useContext(SessionFrameContext);
  const account = snap ? usageBadgeText(snap.usage, diskBytes) : null;
  const system = hostBadgeText(snap?.usage.host);
  const usage = account ?? system;
  const host = account && system ? system : undefined;
  const ringPct = snap?.usage.weekPct ?? snap?.usage.fiveHourPct;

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
          harness={snap.harness}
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
    openAnchoredMenu(
      router,
      menuAnchor.current,
      (close) => (
        <>
          <MenuItem
            data-id="menu-ai-comments"
            label="@ai comments"
            onPress={() => {
              close();
              onComments();
            }}
          />
          {onFiles && (
            <MenuItem
              data-id="assets-button"
              label="Session files"
              onPress={() => {
                close();
                onFiles();
              }}
            />
          )}
          {frame?.desktop && !frame.panelOpen && usage !== null && (
            <MenuItem
              data-id="menu-usage"
              label="Usage details"
              hint={usage}
              onPress={() => {
                close();
                openUsage();
              }}
            />
          )}
          <MenuItem
            data-id="menu-app-settings"
            label="App settings"
            onPress={() => {
              close();
              openAppSettings(router, {
                handle,
                harness: snap.harness,
                cwd: snap.cwd,
                sessionId: snap.sessionId,
              });
            }}
          />
          <MenuItem
            data-id="menu-agent-settings"
            label="Agent settings"
            hint="MCP servers, skills and configuration"
            onPress={() => {
              close();
              const popup = router.openPopup(
                <AgentSettings
                  handle={handle}
                  harness={snap.harness}
                  cwd={snap.cwd}
                  onClose={() => {
                    popup.hide();
                  }}
                />,
                { mode: 'transient' },
              );
            }}
          />
          <SessionMenu
            handle={handle}
            harness={snap.harness}
            running={snap.state === 'running' || snap.state === 'needs_you'}
            onClose={close}
            onOpenTerminal={onOpenTerminal}
            onStopped={onStopped}
            onRestored={onRestored}
            onRename={onRename}
            onDelete={onDelete}
            turnActions={
              <SessionTurnActions
                snap={snap}
                onClose={close}
                onUndo={onUndo}
                {...(onFork ? { onFork } : {})}
              />
            }
          />
        </>
      ),
      { 'data-id': 'session-menu', 'width': 300 },
    );
  };

  const setUsage = frame?.setUsage;
  const openRef = React.useRef(openUsage);
  React.useLayoutEffect(() => {
    openRef.current = openUsage;
  });
  const attached = snap !== null;
  React.useLayoutEffect(() => {
    if (!setUsage || !attached) return;
    if (usage === null) {
      setUsage(null);
      return;
    }
    setUsage({
      usage,
      host,
      ringPct,
      open: () => {
        openRef.current();
      },
    });
    return () => {
      setUsage({ usage, host, ringPct, open: null });
    };
  }, [setUsage, attached, usage, host, ringPct]);
  return (
    <header
      data-id="session-header"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: '6px 12px',
        padding: '10px clamp(10px,2vw,24px)',
        borderBottom: tab === 'chat' ? undefined : '1px solid ' + v('line'),
        containerType: 'inline-size',
      }}
    >
      {/* A narrow header keeps the counts and drops the words (usage keeps its ring),
          so the title, tabs and pills all fit beside the session list. */}
      <style>{`
        .h-session-summary {flex: 1 1 0}
        .h-session-picker {flex: 0 0 min(320px, 40%); display:flex; justify-content:center}
        .h-session-buttons {flex: 1 0 0}
        @container (max-width: 620px) {
          .h-session-summary {flex: 1 1 112px}
          .h-session-picker {order: 1; flex-basis: 100%}
          .h-session-picker > div {max-width:240px}
          .h-session-buttons {flex: 0 1 auto; flex-wrap:wrap}
        }
        .h-narrow { display: none; } @container (max-width: 860px) { .h-usage-text, .h-wide { display: none; } .h-narrow { display: inline-flex; } }`}</style>
      <div
        className="h-session-summary"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          minWidth: 0,
        }}
      >
        {frame?.desktop === true && !frame.panelOpen && (
          <Pressable
            data-id="panel-toggle"
            aria-label="Show session list"
            aria-expanded={false}
            onPress={frame.togglePanel}
            style={round}
          >
            <PanelToggleIcon />
          </Pressable>
        )}
        {frame && !frame.desktop ? (
          <NavigationMenuButton />
        ) : (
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
        )}
        <div style={{ minWidth: 0 }}>
          <div
            data-id="session-title"
            style={{
              fontFamily: DISPLAY,
              fontWeight: 500,
              letterSpacing: '-.03em',
              fontSize: 22,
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
      <div className="h-session-picker">
        <div style={{ width: '100%' }}>
          <GlassTabs
            showTrack
            data-id="session-tabs"
            ariaLabel="Session view"
            idPrefix="tab-"
            tabs={[
              { key: 'chat', label: 'Chat' },
              { key: 'code', label: 'Code' },
            ]}
            selected={tab === 'changes' ? 'code' : tab}
            onSelect={onTab}
          />
        </div>
      </div>
      <div
        className="h-session-buttons"
        style={{
          marginLeft: 'auto',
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
              borderRadius: 8,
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
            <ActivitySpinner />
            {runningAgents.length}
            <span className="h-wide">
              {runningAgentsLabel(runningAgents.length).slice(
                String(runningAgents.length).length,
              )}
            </span>
          </Pressable>
        )}
        {forks !== undefined && <ForksPill {...forks} />}
        {!frame?.desktop && usage !== null && (
          <UsageBadge
            usage={usage}
            ringPct={ringPct}
            open={openUsage}
            desktop={false}
          />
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

export function UsageBadge({
  usage,
  ringPct,
  open,
  desktop,
  host,
}: {
  host?: string;
  usage: string;
  ringPct: number | undefined;
  open: (() => void) | null;
  desktop: boolean;
}) {
  return (
    <Pressable
      as="button"
      data-id="usage-badge"
      aria-label="Usage details"
      disabled={!open}
      onPress={() => {
        open?.();
      }}
      style={{
        fontFamily: 'inherit',
        cursor: open ? 'pointer' : 'default',
        height: 36,
        whiteSpace: 'nowrap',
        borderRadius: 8,
        border: `1px solid ${v('line')}`,
        color: v('muted'),
        display: 'flex',
        alignItems: 'center',
        ...(desktop
          ? {
              boxSizing: 'border-box',
              width: '100%',
              padding: '0 8px',
              gap: 6,
              fontSize: 11.5,
              background:
                'color-mix(in srgb, var(--h-surface) 74%, transparent)',
              backdropFilter: 'blur(16px)',
              WebkitBackdropFilter: 'blur(16px)',
            }
          : {
              padding: '0 14px',
              gap: 8,
              fontSize: 12.5,
              background: v('surface'),
            }),
      }}
    >
      {ringPct !== undefined && (
        <svg
          style={{ flexShrink: 0 }}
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
            strokeDasharray={`${Math.min(100, Math.max(0, ringPct)) * 0.88} 88`}
            transform="rotate(-90 18 18)"
          />
        </svg>
      )}
      {/* No usage ring (Codex before its first rate-limit report): keep the words, or the pill is empty. */}
      <span
        className={
          !desktop && ringPct !== undefined ? 'h-usage-text' : undefined
        }
        style={
          desktop
            ? {
                minWidth: 0,
                lineHeight: '15px',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }
            : undefined
        }
        title={host ? usage + ' · ' + host : usage}
      >
        {usage}
        {host && (
          <span
            style={{
              display: 'block',
              fontVariantNumeric: 'tabular-nums',
              color: v('text'),
            }}
          >
            {host}
          </span>
        )}
      </span>
    </Pressable>
  );
}
