// The session page: composes header, chat, composer and the Code / Changes
// placeholders. Route params are parsed with zod; the mode (live proxy vs
// watch-only transcript) is resolved once on load.
import React from 'react';
import { Button } from 'ugly-app/client';
import { z } from 'zod';
import { useRouter } from '../../router';
import { listSessionRowsFromTask } from '../index/indexClient';
import { liveProxyStatuses } from '../proxy/proxyClient';
import { AssetsRail } from './AssetsRail';
import { ChatList } from './ChatList';
import { ASK_COMMIT_TEXT, ChangesView } from './ChangesView';
import { CodeView } from './CodeView';
import { Composer } from './Composer';
import { openInTerminal } from './openInTerminal';
import { SessionHeader, type SessionTab } from './SessionHeader';
import { resolveSessionMode, type ResolvedMode } from './sessionMode';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';
import { UndoConfirm } from './UndoConfirm';
import { useSessionAssets } from './useSessionAssets';
import { prefillComposer, useProxySession } from './useProxySession';

const ParamsSchema = z.object({
  sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
  cwd: z.string().min(1).refine((s) => !s.includes('\0')),
  new: z.string().optional(),
});

function repoName(cwd: string): string {
  return cwd.split('/').filter(Boolean).pop() ?? cwd;
}

function Shell({ children }: { children: React.ReactNode }): React.ReactElement {
  const mode = useHarnessMode();
  return (
    <div
      data-id="session-page"
      style={{
        ...themeVars(mode),
        height: '100%',
        background: v('bg'),
        color: v('text'),
        fontFamily: SANS,
        boxSizing: 'border-box',
        paddingTop: 'var(--safe-area-inset-top)',
        paddingLeft: 'var(--safe-area-inset-left)',
        paddingRight: 'var(--safe-area-inset-right)',
        paddingBottom: 'var(--safe-area-inset-bottom)',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {children}
    </div>
  );
}

function Notice({ id, text, children }: { id: string; text: string; children?: React.ReactNode }): React.ReactElement {
  return (
    <Shell>
      <div style={{ padding: 32, display: 'flex', flexDirection: 'column', gap: 16, alignItems: 'flex-start', maxWidth: 560 }}>
        <div data-id={id} style={{ fontSize: 15, lineHeight: 1.5 }}>
          {text}
        </div>
        {children}
      </div>
    </Shell>
  );
}

function BackButton(): React.ReactElement {
  const router = useRouter();
  return (
    <Button
      data-id="session-error-back"
      variant="ghost"
      onClick={() => {
        router.push('', {});
      }}
    >
      Back
    </Button>
  );
}

function useIsPhone(): boolean {
  const q = '(max-width: 720px)';
  const [phone, setPhone] = React.useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  React.useEffect(() => {
    const m = window.matchMedia(q);
    const on = (): void => {
      setPhone(m.matches);
    };
    on();
    m.addEventListener('change', on);
    return () => {
      m.removeEventListener('change', on);
    };
  }, []);
  return phone;
}

function Loaded({
  sessionId,
  cwd,
  mode,
  resume,
  diskBytes,
  onWatchHere,
}: {
  sessionId: string;
  cwd: string;
  mode: 'live' | 'watch';
  resume: boolean;
  diskBytes?: number;
  onWatchHere: () => void;
}): React.ReactElement {
  const router = useRouter();
  const view = useProxySession(sessionId, cwd, mode, resume);
  const [tab, setTab] = React.useState<SessionTab>('chat');
  const [codeOpened, setCodeOpened] = React.useState(false);
  const [scopeTurn, setScopeTurn] = React.useState<number | undefined>(undefined);
  // Set once our proxy task is stopped (terminal opened, or it failed after the stop).
  // Text for the composer, set when "Ask Claude to commit" or a code selection switches to
  // Chat; the Composer mounts first, then it is filled.
  const [pendingPrefill, setPendingPrefill] = React.useState<string | null>(null);
  const [handedOff, setHandedOff] = React.useState<{ command?: string; reason?: string } | null>(null);
  const { snap, handle, readOnly } = view;
  const assets = useSessionAssets(snap?.items, cwd);
  const compact = useIsPhone();

  React.useEffect(() => {
    if (tab === 'code') setCodeOpened(true);
  }, [tab]);

  React.useEffect(() => {
    if (pendingPrefill === null || tab !== 'chat' || snap === null) return;
    setPendingPrefill(null);
    prefillComposer(sessionId, pendingPrefill);
  }, [pendingPrefill, tab, snap, sessionId]);

  const changed = React.useMemo(() => {
    const s = new Set<string>();
    for (const it of snap?.items ?? []) if (it.kind === 'turnEnd') for (const p of it.paths) s.add(p);
    return s.size;
  }, [snap?.items]);

  const firstUser = snap?.items.find((i) => i.kind === 'user');
  const title = firstUser?.kind === 'user' ? firstUser.text.replace(/\s+/g, ' ').slice(0, 80) : 'New session';

  const askUndo = (turn: number): void => {
    if (handle === null) return;
    const popup = router.openPopup(
      <UndoConfirm
        turn={turn}
        onCancel={() => {
          popup.hide();
        }}
        onConfirm={async () => {
          try {
            await handle.undoTurn(turn);
            popup.hide();
            prefillComposer(sessionId, `I reverted turn ${turn}. Files are back to how they were before it.`);
            return null;
          } catch (e) {
            return e instanceof Error ? e.message : String(e);
          }
        }}
      />,
      { mode: 'transient' },
    );
  };

  const terminal = async (): ReturnType<typeof openInTerminal> => {
    const r = await openInTerminal(sessionId, cwd);
    if (r.ok) setHandedOff({});
    else if (r.stopped) setHandedOff({ command: r.command, reason: r.reason });
    return r;
  };

  if (handedOff !== null) {
    return (
      <Notice
        id="handed-off"
        text={handedOff.reason ?? 'Opened in a terminal. This session now runs there.'}
      >
        {handedOff.command !== undefined && (
          <div data-id="handed-off-command" style={{ fontFamily: MONO, fontSize: 12.5, background: v('raised'), borderRadius: 10, padding: '10px 12px', userSelect: 'all', wordBreak: 'break-all' }}>
            {handedOff.command}
          </div>
        )}
        <div style={{ display: 'flex', gap: 8 }}>
          <Button data-id="handed-off-watch" variant="ghost" onClick={onWatchHere}>
            Watch it here
          </Button>
          <BackButton />
        </div>
      </Notice>
    );
  }

  return (
    <Shell>
      <SessionHeader
        title={title}
        subtitle={`${repoName(cwd)} · Claude${readOnly ? ' · watching' : ''}`}
        tab={tab}
        onTab={(t) => {
          setTab(t);
          if (t !== 'changes') setScopeTurn(undefined);
        }}
        changesCount={changed}
        {...(diskBytes !== undefined ? { diskBytes } : {})}
        snap={snap}
        handle={handle}
        readOnly={readOnly}
        onBack={() => {
          router.push('', {});
        }}
        onOpenTerminal={terminal}
      />
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {view.error !== undefined && snap === null && (
          <div data-id="session-load-error" style={{ padding: '16px 32px', color: v('del'), fontSize: 14, fontFamily: MONO }}>
            {view.error}
          </div>
        )}
        {snap === null && view.error === undefined && (
          <div data-id="session-loading" style={{ padding: '16px 32px', color: v('muted') }}>
            Opening session...
          </div>
        )}
        {snap !== null && tab === 'chat' && (
          <>
            {compact && <AssetsRail assets={assets} cwd={cwd} compact />}
            <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
              <div style={{ flex: 1, minWidth: 0, maxWidth: compact ? undefined : 760, margin: '0 auto', padding: '0 32px', boxSizing: 'border-box' }}>
                <ChatList
                  snap={snap}
                  readOnly={readOnly}
                  onAnswer={async (id, d) => {
                    if (handle === null) return { ok: false };
                    return handle.answer(id, d);
                  }}
                  onReview={(turn) => {
                    setScopeTurn(turn);
                    setTab('changes');
                  }}
                  onUndo={askUndo}
                />
              </div>
              {!compact && <AssetsRail assets={assets} cwd={cwd} compact={false} />}
            </div>
            <Composer sessionId={sessionId} snap={snap} handle={handle} readOnly={readOnly} />
          </>
        )}
        {/* Mounted from the first visit and hidden after, so a file, an unsaved buffer and the
            scroll survive switching tabs (Explain and Ask switch to Chat). */}
        {(codeOpened || tab === 'code') && (
          <div data-id="code-tab" style={{ display: tab === 'code' ? 'flex' : 'none', flex: 1, minHeight: 0, flexDirection: 'column' }}>
          <CodeView
            cwd={cwd}
            assets={assets}
            readOnly={readOnly}
            compact={compact}
            active={tab === 'code'}
            onAsk={(prompt) => {
              setPendingPrefill(prompt);
              setTab('chat');
            }}
          />
          </div>
        )}
        {tab === 'changes' && (
          <ChangesView
            sessionId={sessionId}
            cwd={cwd}
            readOnly={readOnly}
            {...(scopeTurn !== undefined ? { scopeTurn } : {})}
            onAskClaudeToCommit={() => {
              setPendingPrefill(ASK_COMMIT_TEXT);
              setScopeTurn(undefined);
              setTab('chat');
            }}
          />
        )}
      </div>
    </Shell>
  );
}

function Resolving({ sessionId, cwd, isNew }: { sessionId: string; cwd: string; isNew: boolean }): React.ReactElement {
  const [resolved, setResolved] = React.useState<ResolvedMode | null>(null);
  // After a hand-off to a terminal the proxy is stopped, but the index may not see
  // the terminal's claude yet and would resolve to live (a second writer). So
  // "Watch it here" forces watch mode instead of re-resolving.
  const [forceWatch, setForceWatch] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let alive = true;
    setResolved(null);
    // Always resolve, even for ?new=1: a reload of a new session must re-attach
    // to its running proxy rather than start a second one.
    resolveSessionMode(sessionId, {
      liveSessionIds: async () => (await liveProxyStatuses()).map((s) => s.sessionId),
      listRows: listSessionRowsFromTask,
    })
      .then((m) => {
        if (alive) setResolved(m);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [sessionId]);

  if (error !== null) {
    return (
      <Notice id="session-resolve-error" text={`Could not open this session: ${error}`}>
        <BackButton />
      </Notice>
    );
  }
  if (resolved === null) {
    return (
      <Shell>
        <div data-id="session-loading" style={{ padding: 32, color: v('muted') }}>
          Opening session...
        </div>
      </Shell>
    );
  }
  const mode = forceWatch ? 'watch' : resolved.mode;
  return (
    <Loaded
      key={`${sessionId}:${mode}`}
      sessionId={sessionId}
      cwd={cwd}
      mode={mode}
      resume={!isNew}
      {...(resolved.diskBytes !== undefined ? { diskBytes: resolved.diskBytes } : {})}
      onWatchHere={() => {
        setForceWatch(true);
      }}
    />
  );
}

export default function SessionPage(): React.ReactElement {
  const { current } = useRouter();
  const parsed = ParamsSchema.safeParse(current.params);
  if (!parsed.success) {
    return (
      <Notice
        id="session-bad-params"
        text="This session link is missing its project folder, so it cannot be opened. Go back and open it from the list."
      >
        <BackButton />
      </Notice>
    );
  }
  const { sessionId, cwd, new: isNew } = parsed.data;
  return <Resolving sessionId={sessionId} cwd={cwd} isNew={isNew === '1'} />;
}
