// Keep navigation, composer space and the session title in place from the first
// phone lookup through attachment to the running task.
import React from 'react';
import { Button, useSafeAreaInsets } from 'ugly-app/client';
import type { RemoteSessionRow } from '../../../shared/harness/remote';
import { useRouter } from '../../router';
import { glassBand, GlassTabs } from '../ui/GlassTabs';
import { useHarnessMode, v } from '../ui/theme';
import { StatusPill } from './phoneUi';

export type PhoneTab = 'chat' | 'changes' | 'code';

function BackButton(): React.ReactElement {
  const router = useRouter();
  return (
    <Button
      data-id="remote-back"
      aria-label="Back to your computers"
      variant="ghost"
      style={{
        minHeight: 44,
        minWidth: 44,
        width: 44,
        padding: 0,
        fontSize: 20,
      }}
      onClick={() => {
        router.push('remote', {});
      }}
    >
      ‹
    </Button>
  );
}

export function SessionInfo({
  title,
  sub,
  status,
  children,
  star,
  footer = false,
}: {
  title: string;
  sub: string;
  status?: RemoteSessionRow['status'];
  /** The forks pill. */
  children?: React.ReactNode;
  star?: React.ReactNode;
  /** Live sessions show these details below the composer. */
  footer?: boolean;
}): React.ReactElement {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        flexShrink: 0,
        ...(footer
          ? {
              // Share the home indicator inset with the title, leaving the bottom edge clear.
              minHeight: 44,
              padding:
                '0 14px max(4px, calc(var(--h-pad-bottom, 0px) - 24px)) 24px',
            }
          : {
              padding: 'calc(8px + var(--safe-area-inset-top)) 12px 8px',
              borderBottom: `1px solid ${v('line')}`,
            }),
      }}
    >
      {!footer && <BackButton />}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          data-id="remote-session-title"
          style={{
            fontFamily: 'var(--font-heading)',
            fontSize: footer ? 17 : 20,
            fontWeight: 500,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {title}
        </div>
        <div
          data-id="remote-session-sub"
          style={{
            fontSize: footer ? 12 : 13,
            color: v('muted'),
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {sub}
        </div>
      </div>
      {/* The pill shows its mark and count here; the words need a wider header. */}
      <style>{`[data-id="remote-session"] .h-wide { display: none; }`}</style>
      {children}
      {star}
      {status !== undefined && (
        <StatusPill status={status} id="remote-session-status" />
      )}
    </div>
  );
}

export function PhoneBar({
  barRef,
  tab = 'chat',
  select,
  openMenu,
  openSessions,
  error,
}: {
  barRef?: React.RefObject<HTMLDivElement | null>;
  tab?: PhoneTab;
  select?: (k: PhoneTab) => void;
  openMenu?: () => void;
  openSessions: () => void;
  error?: React.ReactNode;
}): React.ReactElement {
  const mode = useHarnessMode();
  const { top } = useSafeAreaInsets();
  return (
    <>
      {/* Glass over the page: the chat scrolls under it, up to the top edge. */}
      <div
        ref={barRef}
        data-id="phone-header-bar"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          zIndex: 10,
          padding: `calc(6px + max(${top}px, var(--safe-area-inset-top, 0px))) 10px 6px`,
          pointerEvents: 'none',
        }}
      >
        <div
          data-id="phone-glass-bar"
          style={{
            ...glassBand(mode),
            display: 'flex',
            alignItems: 'center',
            borderRadius: 12,
            pointerEvents: 'auto',
            padding: '2px',
          }}
        >
          <Button
            data-id="phone-sessions"
            aria-label="Home and sessions"
            variant="ghost"
            style={{ minHeight: 44, minWidth: 44, padding: 0 }}
            onClick={openSessions}
          >
            <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
              <path
                d="M2 4h14M2 9h14M2 14h14"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
              />
            </svg>
          </Button>
          <div style={{ flex: 1, minWidth: 0 }}>
            <GlassTabs
              showTrack
              embedded
              data-id="phone-tabs"
              ariaLabel="Session views"
              idPrefix="phone-tab-"
              height={44}
              tabs={[
                { key: 'chat', label: 'Chat' },
                { key: 'code', label: 'Code' },
              ]}
              selected={tab === 'changes' ? 'code' : tab}
              disabled={!select}
              onSelect={(k: PhoneTab) => select?.(k)}
            />
          </div>
          <Button
            data-id="phone-session-menu"
            aria-label="Session menu"
            variant="ghost"
            disabled={!openMenu}
            style={{
              minHeight: 44,
              minWidth: 44,
              width: 44,
              padding: 0,
              fontSize: 20,
            }}
            onClick={() => openMenu?.()}
          >
            ⋯
          </Button>
        </div>
        {error}
      </div>
    </>
  );
}

export function OpeningSession({
  openSessions,
  loading = true,
  details,
  children,
}: {
  openSessions: () => void;
  loading?: boolean;
  details: React.ReactNode;
  children: React.ReactNode;
}): React.ReactElement {
  const { keyboard } = useSafeAreaInsets();
  return (
    <>
      <div
        style={{
          position: 'relative',
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <PhoneBar openSessions={openSessions} />
        <div
          style={{
            flex: 1,
            display: 'grid',
            alignContent: 'center',
            justifyItems: 'center',
            gap: 12,
            padding: 'calc(70px + var(--safe-area-inset-top, 0px)) 16px 0',
            overflowY: 'auto',
            minHeight: 0,
          }}
        >
          {children}
        </div>
        {loading && (
          <div
            data-id="phone-composer-placeholder"
            aria-hidden="true"
            style={{
              margin: '16px 14px 10px',
              height: 123,
              borderRadius: 14,
              background: v('surface'),
              border: `1px solid ${v('line')}`,
              boxShadow: 'var(--h-shadow)',
              boxSizing: 'border-box',
              flexShrink: 0,
              padding: '18px 20px',
            }}
          >
            <div
              style={{
                background: v('raised'),
                height: 12,
                width: '62%',
                borderRadius: 6,
              }}
            />
            <div
              style={{
                background: v('raised'),
                height: 24,
                width: '40%',
                borderRadius: 12,
                marginTop: 46,
              }}
            />
          </div>
        )}
      </div>
      {!keyboard.showing && details}
    </>
  );
}
