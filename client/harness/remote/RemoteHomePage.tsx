import { RepositoryList } from '../ui/GitWorkspace';
// Phone Home: the user's computers and the sessions on each. Sessions always run
// on the desktop; tapping one opens it at /<computer>/<session>, and New session
// starts one in a folder picked from that computer. Touch-first.
import { agentSummary } from '../ui/homeModel';
import { ProofBrand, ThemeToggle } from '../ui/Proof';
import { SettingsButton } from '../ui/AppSettings';
import { OpeningSession, SessionInfo } from './phoneSessionFrame';
import { TaskTime } from '../ui/TaskTime';
import React from 'react';
import { Button, ScrollView } from 'ugly-app/client';
import { z } from 'zod';
import {
  RemoteComputerSchema,
  type RemoteComputer,
  type RemoteSessionRow,
} from '../../../shared/harness/remote';
import { Link, useRouter } from '../../router';
import { initPush, requestPushPermission } from '../../push';
import { formatActive, forkOfText } from '../ui/homeModel';
import { ConfirmPopup } from '../ui/ConfirmPopup';
import { FavoriteStar } from '../ui/FavoriteStar';
import { NewSessionPopup } from '../ui/NewSessionPopup';
import { v } from '../ui/theme';
import { browserRelayIo, pageRelay } from './remoteClient';
import { listRemoteSessions, setRemoteFavorite } from './remoteProxy';
import { remoteFolderSource, startNewRemoteSession } from './remoteSources';
import { Note, PhoneShell, StatusPill } from './phoneUi';
import { computerStatusText } from './computerStatusText';

/** Phone local time, "03:12". */
function formatClock(ms: number): string {
  return new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(ms);
}

const ComputersSchema = z.object({ computers: z.array(RemoteComputerSchema) });
const REFRESH_MS = 10_000;
/** The push frame may never answer (blocked third-party frame): give up quietly. */
const PUSH_INIT_MS = 8_000;

function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      setTimeout(() => {
        reject(new Error('timed out'));
      }, ms);
    }),
  ]);
}

type ComputerView = RemoteComputer & {
  sessions: RemoteSessionRow[] | null;
  error?: string;
};

async function loadAll(target?: string): Promise<ComputerView[]> {
  const r = ComputersSchema.safeParse(
    await within(browserRelayIo().post('remoteComputers', {}), 8000),
  );
  if (!r.success) throw new Error('The server sent a malformed computer list.');
  return Promise.all(
    r.data.computers.map(async (c): Promise<ComputerView> => {
      // The server already knows it is down: do not wait on a call that cannot land.
      if (c.status === 'offline') return { ...c, sessions: null };
      try {
        const list = await listRemoteSessions(pageRelay(), c.computerId, {
          ...(target ? { include: target } : {}),
          timeoutMs: 12000,
        });
        return { ...c, name: list.computer.name, sessions: list.sessions };
      } catch (e) {
        return {
          ...c,
          sessions: null,
          error: e instanceof Error ? e.message : String(e),
        };
      }
    }),
  );
}

function NotifyButton(): React.ReactElement | null {
  const [state, setState] = React.useState<'unknown' | 'on' | 'off' | 'busy'>(
    'unknown',
  );
  const [msg, setMsg] = React.useState<string | null>(null);
  React.useEffect(() => {
    let alive = true;
    within(initPush(), PUSH_INIT_MS)
      .then((r) => {
        if (alive) setState(r.registered ? 'on' : 'off');
      })
      .catch(() => {
        if (alive) setState('off');
      });
    return () => {
      alive = false;
    };
  }, []);
  if (state === 'on')
    return (
      <Note id="notify-on">
        This phone gets a notification when a session needs you or finishes
        while you’re away.
      </Note>
    );
  if (state === 'unknown') return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <Button
        data-id="notify-enable"
        variant="secondary"
        disabled={state === 'busy'}
        style={{ minHeight: 44, borderRadius: 22, alignSelf: 'flex-start' }}
        onClick={() => {
          setState('busy');
          setMsg(null);
          requestPushPermission()
            .then((r) => {
              setState(r.success ? 'on' : 'off');
              if (!r.success)
                setMsg(
                  'Notifications could not be turned on here. On an iPhone, add this page to the Home Screen first.',
                );
            })
            .catch(() => {
              setState('off');
              setMsg('Notifications could not be turned on here.');
            });
        }}
      >
        Notify me on this phone
      </Button>
      {msg !== null && <Note id="notify-error">{msg}</Note>}
    </div>
  );
}

/** A fork that finished a turn nobody has looked at: it opens compare. */
function ForkDoneRow({
  c,
  s,
  sourceId,
}: {
  c: RemoteComputer;
  s: RemoteSessionRow;
  sourceId: string;
}): React.ReactElement {
  return (
    <Link
      data-id={`remote-fork-done-${s.sessionId}`}
      aria-label={`Fork finished: ${s.title}. Compare it`}
      to=":computerId/compare/:a/:b"
      params={{
        computerId: c.computerId,
        a: sourceId,
        b: s.sessionId,
      }}
      style={{
        color: 'inherit',
        textDecoration: 'none',
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        minHeight: 52,
        padding: '8px 16px',
        borderTop: `1px solid ${v('line')}`,
      }}
    >
      <span
        style={{
          flex: 1,
          minWidth: 0,
          fontSize: 16,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {s.title}
      </span>
      <span
        style={{
          flex: 'none',
          fontSize: 12.5,
          fontWeight: 600,
          padding: '3px 10px',
          borderRadius: 999,
          background: v('accentSoft'),
          color: v('accent'),
          whiteSpace: 'nowrap',
        }}
      >
        Fork finished
      </span>
    </Link>
  );
}

function SessionRowView({
  c,
  s,
  onFavorite,
}: {
  c: RemoteComputer;
  s: RemoteSessionRow;
  onFavorite: (on: boolean) => void;
}): React.ReactElement {
  const open = (
    <Link
      data-id={`remote-session-${s.sessionId}`}
      aria-label={`${s.title}, ${s.repo}${s.harness === 'codex' ? ', Codex' : ''}`}
      to=":computerId/:sessionId"
      params={{
        computerId: c.computerId,
        sessionId: s.sessionId,
      }}
      style={{
        color: 'inherit',
        textDecoration: 'none',
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        flex: 1,
        minWidth: 0,
        minHeight: 60,
        padding: s.favorite === undefined ? '10px 16px' : '10px 0 10px 16px',
      }}
    >
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            fontSize: 16,
            fontWeight: 550,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {s.title}
        </div>
        {s.fork !== undefined && (
          <div
            data-id={`remote-fork-of-${s.sessionId}`}
            style={{
              fontSize: 13.5,
              color: v('muted'),
              marginTop: 2,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {forkOfText(s.fork)}
          </div>
        )}
        <div
          style={{
            fontSize: 13.5,
            color: v('muted'),
            marginTop: 2,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {s.repo}
          {s.harness === 'codex' ? ' · Codex' : ' · Claude'}
          {agentSummary(s)}
          <TaskTime row={s} /> · {formatActive(s.lastActive)}
        </div>
      </div>
      <StatusPill status={s.status} id={`remote-status-${s.sessionId}`} />
    </Link>
  );
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        borderTop: `1px solid ${v('line')}`,
      }}
    >
      {open}
      {s.favorite !== undefined && (
        <div style={{ padding: '0 6px 0 2px', flexShrink: 0 }}>
          <FavoriteStar
            sessionId={s.sessionId}
            on={s.favorite}
            size={44}
            onToggle={() => {
              onFavorite(s.favorite !== true);
            }}
          />
        </div>
      )}
    </div>
  );
}

function ComputerCard({
  c,
  onForgotten,
  onFavorite,
}: {
  c: ComputerView;
  onForgotten: () => void;
  onFavorite: (sessionId: string, on: boolean) => void;
}): React.ReactElement {
  const router = useRouter();
  const [error, setError] = React.useState<string | null>(null);
  const forget = (): void => {
    const popup = router.openPopup(
      <ConfirmPopup
        title={`Forget ${c.name}?`}
        body="It leaves this list. It comes back when phone access is on there again."
        confirmLabel="Forget"
        onCancel={() => {
          popup.hide();
        }}
        onConfirm={() => {
          popup.hide();
          browserRelayIo()
            .post('remoteForgetComputer', { computerId: c.computerId })
            .then(onForgotten)
            .catch((e: unknown) => {
              setError(e instanceof Error ? e.message : String(e));
            });
        }}
      />,
      { mode: 'transient' },
    );
  };
  const [starting, setStarting] = React.useState(false);
  const [startError, setStartError] = React.useState<string | null>(null);
  const newSession = (): void => {
    const popup = router.openPopup(
      <NewSessionPopup
        root={null}
        folders={remoteFolderSource(pageRelay(), c.computerId)}
        onClose={() => {
          popup.hide();
        }}
        onStart={(cwd, harness) => {
          popup.hide();
          setStarting(true);
          setStartError(null);
          startNewRemoteSession(pageRelay(), c.computerId, cwd, harness)
            .then(({ sessionId }) => {
              router.push(':computerId/:sessionId', {
                computerId: c.computerId,
                sessionId,
              });
            })
            .catch((e: unknown) => {
              setStartError(e instanceof Error ? e.message : String(e));
            })
            .finally(() => {
              setStarting(false);
            });
        }}
      />,
      { mode: 'transient' },
    );
  };
  const order: Record<RemoteSessionRow['status'], number> = {
    needs_you: 0,
    working: 1,
    idle: 2,
    not_running: 3,
  };
  const asks = (s: RemoteSessionRow): number =>
    s.status === 'needs_you' ? 0 : 1;
  const other = (s: RemoteSessionRow): number => (s.favorite === true ? 0 : 1);
  // What needs you, then favorites, then what is running, then the rest.
  const sessions =
    c.sessions === null
      ? null
      : [...c.sessions].sort(
          (a, b) =>
            asks(a) - asks(b) ||
            other(a) - other(b) ||
            order[a.status] - order[b.status] ||
            b.lastActive - a.lastActive,
        );
  const status = computerStatusText(c, formatClock);
  return (
    <div
      data-id={`remote-computer-${c.computerId}`}
      style={{
        background: v('surface'),
        borderRadius: 18,
        overflow: 'hidden',
        boxShadow: 'var(--h-shadow)',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '10px 8px 10px 16px',
        }}
      >
        <div
          data-id="remote-computer-name"
          style={{ fontSize: 17, fontWeight: 650, flex: 1, minWidth: 0 }}
        >
          {c.name}
        </div>
        <div
          data-id="remote-computer-state"
          style={{
            fontSize: 13,
            fontWeight: status.tone === 'needs' ? 600 : undefined,
            color:
              status.tone === 'needs'
                ? v('warn')
                : status.tone === 'ok'
                  ? v('ok')
                  : v('muted'),
          }}
        >
          {c.error && c.status === 'online' ? 'Reconnecting…' : status.pill}
        </div>
        <Button
          data-id="remote-computer-forget"
          aria-label={`Forget ${c.name}`}
          variant="ghost"
          style={{ minHeight: 36 }}
          onClick={forget}
        >
          Forget
        </Button>
      </div>
      {error !== null && (
        <div style={{ padding: '0 16px 10px' }}>
          <Note id="remote-computer-forget-error" tone="del">
            {error}
          </Note>
        </div>
      )}
      {status.hint !== undefined && (
        <div style={{ padding: '0 16px 14px' }}>
          <Note id="remote-computer-hint">{status.hint}</Note>
        </div>
      )}
      {c.error !== undefined && (
        <div style={{ padding: '0 16px 14px' }}>
          <Note id="remote-computer-offline">
            {sessions ? 'Showing the last session list. Retrying…' : c.error}
          </Note>
        </div>
      )}
      {sessions !== null && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: '0 16px 10px',
          }}
        >
          <Button
            data-id={`phone-new-session-${c.computerId}`}
            aria-label={`New session on ${c.name}`}
            variant="secondary"
            disabled={starting}
            style={{ minHeight: 44, borderRadius: 22 }}
            onClick={newSession}
          >
            {starting ? 'Starting...' : '+ New session'}
          </Button>
          <RepositoryList computerId={c.computerId} compact />
          {startError !== null && (
            <Note id="phone-new-session-error" tone="del">
              {startError}
            </Note>
          )}
        </div>
      )}
      {sessions?.length === 0 && (
        <div style={{ padding: '0 16px 14px' }}>
          <Note id="remote-computer-empty">
            No sessions on this computer yet.
          </Note>
        </div>
      )}
      {sessions?.map((s) =>
        s.fork?.done === true ? (
          <ForkDoneRow
            key={`done-${s.sessionId}`}
            c={c}
            s={s}
            sourceId={s.fork.sourceSessionId}
          />
        ) : null,
      )}
      {sessions?.map((s) => (
        <SessionRowView
          key={s.sessionId}
          c={c}
          s={s}
          onFavorite={(on) => {
            onFavorite(s.sessionId, on);
          }}
        />
      ))}
    </div>
  );
}

export default function RemoteHomePage({
  target,
}: { target?: string } = {}): React.ReactElement {
  const router = useRouter();
  const followed = React.useRef(false);
  const [computers, setComputers] = React.useState<ComputerView[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const owners = React.useMemo(
    () =>
      target
        ? computers?.filter((c) =>
            c.sessions?.some((s) => s.sessionId === target),
          )
        : undefined,
    [computers, target],
  );
  React.useEffect(() => {
    if (!target || owners?.length !== 1 || followed.current) return;
    followed.current = true;
    router.replace(':computerId/:sessionId', {
      computerId: owners[0].computerId,
      sessionId: target,
    });
  }, [target, owners, router]);

  // Bumped as a star is set and saved: a list asked for before then is out of date.
  const edits = React.useRef(0);
  const loading = React.useRef(false);
  const refresh = React.useCallback(() => {
    if (loading.current) return;
    loading.current = true;
    setBusy(true);
    const at = edits.current;
    loadAll(target)
      .then((c) => {
        if (at !== edits.current) return;
        setComputers((prev) =>
          c.map((next) => {
            if (!next.error || next.status === 'offline') return next;
            const prior = prev?.find(
              (old) => old.computerId === next.computerId,
            );
            return prior?.sessions
              ? { ...next, sessions: prior.sessions }
              : next;
          }),
        );
        setError(null);
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        loading.current = false;
        setBusy(false);
      });
  }, [target]);

  /** The computer keeps the favorites; show the star at once, put it back on failure. */
  const setFavorite = (
    computerId: string,
    sessionId: string,
    on: boolean,
  ): void => {
    const show = (favorite: boolean): void => {
      setComputers(
        (all) =>
          all?.map((c) =>
            c.computerId !== computerId || c.sessions === null
              ? c
              : {
                  ...c,
                  sessions: c.sessions.map((s) =>
                    s.sessionId === sessionId ? { ...s, favorite } : s,
                  ),
                },
          ) ?? null,
      );
    };
    edits.current++;
    show(on);
    setRemoteFavorite(pageRelay(), computerId, sessionId, on)
      .then(
        () => {
          setError(null);
        },
        (e: unknown) => {
          show(!on);
          setError(e instanceof Error ? e.message : String(e));
        },
      )
      .finally(() => {
        edits.current++;
      });
  };

  const [refreshPending, setRefreshPending] = React.useState(false);
  React.useEffect(() => {
    if (refreshPending && !busy) {
      setRefreshPending(false);
      refresh();
    }
  }, [refreshPending, busy, refresh]);

  React.useEffect(() => {
    refresh();
    const wake = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    // A list reply travels over the socket, even when its HTTP request
    // succeeded. Retry when the socket returns, after any pending list.
    const reconnected = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const detail = event.detail as
        { state?: string; wasReconnect?: boolean } | undefined;
      if (detail?.state === 'connected' && detail.wasReconnect) {
        setRefreshPending(true);
      }
    };
    window.addEventListener('ws-connection-state', reconnected);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    const t = setInterval(wake, REFRESH_MS);
    return () => {
      window.removeEventListener('ws-connection-state', reconnected);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      clearInterval(t);
    };
  }, [refresh]);

  if (target && !error && (computers === null || owners?.length === 1)) {
    return (
      <PhoneShell id="remote-home">
        <OpeningSession
          openSessions={() => {
            router.push('remote', {});
          }}
          details={
            <SessionInfo
              footer
              title="Opening session…"
              sub="Finding your computer…"
            />
          }
        >
          <Note id="remote-home-loading">Looking for your session…</Note>
        </OpeningSession>
      </PhoneShell>
    );
  }
  return (
    <PhoneShell id="remote-home">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          padding: 'calc(14px + var(--safe-area-inset-top)) 16px 6px',
        }}
      >
        <ProofBrand />
        <div style={{ flex: 1 }} />
        <ThemeToggle />
        <SettingsButton id="remote-home-settings" />
      </div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          padding: '10px 16px 4px',
          borderTop: '1px solid ' + v('line'),
        }}
      >
        <div
          style={{
            font: '500 27px var(--font-heading)',
            letterSpacing: '-.04em',
            flex: 1,
          }}
        >
          Your computers
        </div>
        <Button
          data-id="remote-refresh"
          variant="ghost"
          disabled={busy}
          onClick={refresh}
          style={{ minHeight: 44, minWidth: 44 }}
        >
          {busy ? 'Loading' : 'Refresh'}
        </Button>
      </div>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <ScrollView data-id="remote-home-scroll">
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
              padding: '8px 16px calc(24px + var(--h-pad-bottom, 0px))',
            }}
          >
            {owners && owners.length !== 1 && (
              <Note id="remote-target-note">
                {owners.length
                  ? 'This session is on multiple computers. Choose one below.'
                  : 'Session unavailable. Check that its computer is online with Phone access enabled.'}
              </Note>
            )}
            {error !== null && (
              <Note id="remote-home-error" tone="del">
                {error}
              </Note>
            )}
            {computers === null && error === null && (
              <Note id="remote-home-loading">
                Looking for your computers...
              </Note>
            )}
            {computers?.length === 0 && (
              <Note id="remote-home-empty">
                No computer is reachable yet. Open Ugly Studio on your computer
                and turn on Phone access on its Sessions page. It shows up here
                by itself.
              </Note>
            )}
            {computers?.map((c) => (
              <ComputerCard
                key={c.computerId}
                c={c}
                onForgotten={refresh}
                onFavorite={(sessionId, on) => {
                  setFavorite(c.computerId, sessionId, on);
                }}
              />
            ))}
            <NotifyButton />
          </div>
        </ScrollView>
      </div>
    </PhoneShell>
  );
}
