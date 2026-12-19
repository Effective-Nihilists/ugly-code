// A session on one of the user's computers, from the phone: chat, approvals,
// questions, composer and status over the relay. The session runs on the
// desktop; Code and Changes stay there. Opened inside Studio on that same
// computer, the link goes to the local session page instead.
import React from 'react';
import { Button } from 'ugly-app/client';
import { isNativeAvailable } from 'ugly-app/native';
import { z } from 'zod';
import {
  ComputerIdSchema,
  SessionIdSchema,
  type RemoteSessionRow,
} from '../../../shared/harness/remote';
import type { ProxySnapshot } from '../../../shared/harness/types';
import { useRouter } from '../../router';
import {
  listSessionRowsFromTask,
  thisComputerIfRunning,
} from '../index/indexClient';
import { ChatList } from '../ui/ChatList';
import { Composer } from '../ui/Composer';
import {
  createSessionController,
  type SessionView,
} from '../ui/sessionController';
import { v } from '../ui/theme';
import { pageRelay } from './remoteClient';
import {
  listRemoteSessions,
  openRemoteProxy,
  startRemoteSession,
} from './remoteProxy';
import { Note, PhoneShell, StatusPill } from './phoneUi';

const ParamsSchema = z.object({
  computerId: ComputerIdSchema,
  sessionId: SessionIdSchema,
});
/** Back after this long hidden: the lease may have lapsed and events were not sent. */
const REATTACH_AFTER_HIDDEN_MS = 20_000;

type Info =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'missing'; computerName: string }
  | { kind: 'ready'; computerName: string; row: RemoteSessionRow };

function statusOf(
  snap: ProxySnapshot | null,
  row: RemoteSessionRow,
): RemoteSessionRow['status'] {
  if (snap === null) return row.status;
  if (snap.state === 'needs_you') return 'needs_you';
  if (snap.state === 'running') return 'working';
  return 'idle';
}

function Header({
  title,
  sub,
  status,
}: {
  title: string;
  sub: string;
  status?: RemoteSessionRow['status'];
}): React.ReactElement {
  const router = useRouter();
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '8px 12px',
        borderBottom: `1px solid ${v('line')}`,
      }}
    >
      <Button
        data-id="remote-back"
        aria-label="Back to your computers"
        variant="ghost"
        style={{ minHeight: 44, minWidth: 44, fontSize: 20 }}
        onClick={() => {
          router.push('remote', {});
        }}
      >
        ‹
      </Button>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          data-id="remote-session-title"
          style={{
            fontSize: 16,
            fontWeight: 650,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {title}
        </div>
        <div
          style={{
            fontSize: 13,
            color: v('muted'),
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {sub}
        </div>
      </div>
      {status !== undefined && (
        <StatusPill status={status} id="remote-session-status" />
      )}
    </div>
  );
}

/** Re-attach (a fresh controller) on a sequence gap or after the page was hidden a while. */
function useLiveSession(
  computerId: string,
  sessionId: string,
  enabled: boolean,
): SessionView {
  const [view, setView] = React.useState<SessionView>({
    snap: null,
    handle: null,
  });
  const [epoch, setEpoch] = React.useState(0);

  React.useEffect(() => {
    let hiddenAt: number | null = null;
    const on = (): void => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
      } else if (hiddenAt !== null) {
        if (Date.now() - hiddenAt >= REATTACH_AFTER_HIDDEN_MS)
          setEpoch((n) => n + 1);
        hiddenAt = null;
      }
    };
    document.addEventListener('visibilitychange', on);
    return () => {
      document.removeEventListener('visibilitychange', on);
    };
  }, []);

  React.useEffect(() => {
    if (!enabled) return undefined;
    const c = createSessionController(
      { sessionId, cwd: '', resume: true },
      {
        claudePath: () => Promise.resolve('remote'),
        openProxy: () =>
          Promise.resolve(
            openRemoteProxy({
              relay: pageRelay(),
              computerId,
              sessionId,
              onGap: () => {
                setEpoch((n) => n + 1);
              },
            }),
          ),
      },
      setView,
    );
    c.start();
    return () => {
      c.dispose();
    };
  }, [computerId, sessionId, enabled, epoch]);
  return view;
}

function Session({
  computerId,
  sessionId,
}: {
  computerId: string;
  sessionId: string;
}): React.ReactElement {
  const router = useRouter();
  const [info, setInfo] = React.useState<Info>({ kind: 'loading' });
  const [starting, setStarting] = React.useState(false);
  const [startError, setStartError] = React.useState<string | null>(null);

  const load = React.useCallback(() => {
    listRemoteSessions(pageRelay(), computerId)
      .then((r) => {
        const row = r.sessions.find((s) => s.sessionId === sessionId);
        setInfo(
          row === undefined
            ? { kind: 'missing', computerName: r.computer.name }
            : { kind: 'ready', computerName: r.computer.name, row },
        );
      })
      .catch((e: unknown) => {
        setInfo({
          kind: 'error',
          message: e instanceof Error ? e.message : String(e),
        });
      });
  }, [computerId, sessionId]);

  // Inside Studio on the computer that runs it, use the local session page.
  React.useEffect(() => {
    if (!isNativeAvailable()) {
      load();
      return undefined;
    }
    // An object, so control-flow analysis does not freeze the flag across awaits.
    const st = { alive: true };
    (async () => {
      // Never starts or restarts the index task: a link from a URL only redirects
      // when this computer's running task says the id is ours.
      const me = await thisComputerIfRunning();
      if (me?.id !== computerId) return false;
      const row = (await listSessionRowsFromTask([])).find(
        (r) => r.sessionId === sessionId,
      );
      if (row === undefined || !st.alive) return false;
      router.replace('s/:sessionId', { sessionId, cwd: row.cwd });
      return true;
    })()
      .catch(() => false)
      .then((redirected) => {
        if (st.alive && !redirected) load();
      })
      .catch(() => undefined);
    return () => {
      st.alive = false;
    };
  }, [computerId, sessionId, load, router]);

  const live = info.kind === 'ready' && info.row.status !== 'not_running';
  const view = useLiveSession(computerId, sessionId, live);
  const { snap, handle } = view;

  if (info.kind === 'loading') {
    return (
      <>
        <Header title="Opening session" sub="Asking your computer..." />
        <div style={{ padding: 16 }}>
          <Note id="remote-session-loading">
            Asking your computer for this session...
          </Note>
        </div>
      </>
    );
  }
  if (info.kind === 'error') {
    return (
      <>
        <Header title="Session" sub={computerId} />
        <div
          style={{
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <Note id="remote-session-error" tone="del">
            {info.message}
          </Note>
          <Button
            data-id="remote-session-retry"
            variant="secondary"
            style={{ minHeight: 44, borderRadius: 22, alignSelf: 'flex-start' }}
            onClick={load}
          >
            Try again
          </Button>
        </div>
      </>
    );
  }
  if (info.kind === 'missing') {
    return (
      <>
        <Header title="Session not found" sub={info.computerName} />
        <div style={{ padding: 16 }}>
          <Note id="remote-session-missing">
            This session is not on {info.computerName}. It may have been
            deleted.
          </Note>
        </div>
      </>
    );
  }

  const { row, computerName } = info;
  const sub = `${row.repo} · ${computerName}`;
  if (!live) {
    return (
      <>
        <Header title={row.title} sub={sub} status="not_running" />
        <div
          style={{
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <Note id="remote-session-stopped">
            Claude is not running this session right now. Resume it to chat; it
            runs on {computerName}.
          </Note>
          <Button
            data-id="remote-session-resume"
            variant="primary"
            disabled={starting}
            style={{
              minHeight: 44,
              borderRadius: 22,
              alignSelf: 'flex-start',
              background: v('accent'),
              color: v('accentText'),
            }}
            onClick={() => {
              setStarting(true);
              setStartError(null);
              startRemoteSession(pageRelay(), computerId, sessionId)
                .then(() => {
                  setInfo({
                    kind: 'ready',
                    computerName,
                    row: { ...row, status: 'idle' },
                  });
                })
                .catch((e: unknown) => {
                  setStartError(e instanceof Error ? e.message : String(e));
                })
                .finally(() => {
                  setStarting(false);
                });
            }}
          >
            {starting ? 'Starting...' : 'Resume here'}
          </Button>
          {startError !== null && (
            <Note id="remote-session-start-error" tone="del">
              {startError}
            </Note>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <Header title={row.title} sub={sub} status={statusOf(snap, row)} />
      {view.error !== undefined && (
        <div style={{ padding: '12px 16px' }}>
          <Note id="remote-session-error" tone="del">
            {view.error}
          </Note>
        </div>
      )}
      {snap === null && view.error === undefined && (
        <div style={{ padding: 16 }}>
          <Note id="remote-session-loading">Opening session...</Note>
        </div>
      )}
      {snap !== null && (
        <>
          <div
            style={{
              flex: 1,
              minHeight: 0,
              display: 'flex',
              padding: '0 14px',
            }}
          >
            <div style={{ flex: 1, minWidth: 0 }}>
              <ChatList
                snap={snap}
                onAnswer={async (id, d) => {
                  if (handle === null) return { ok: false };
                  return handle.answer(id, d);
                }}
              />
            </div>
          </div>
          {handle !== null && (
            <Composer sessionId={sessionId} snap={snap} handle={handle} />
          )}
        </>
      )}
    </>
  );
}

export default function RemoteSessionPage(
  props: Record<string, unknown>,
): React.ReactElement {
  const parsed = ParamsSchema.safeParse(props);
  return (
    <PhoneShell id="remote-session">
      {parsed.success ? (
        <Session
          key={`${parsed.data.computerId}/${parsed.data.sessionId}`}
          computerId={parsed.data.computerId}
          sessionId={parsed.data.sessionId}
        />
      ) : (
        <>
          <Header title="Not a session link" sub="" />
          <div style={{ padding: 16 }}>
            <Note id="remote-session-bad-link">
              This link does not name a computer and a session. Go back to your
              computers.
            </Note>
          </div>
        </>
      )}
    </PhoneShell>
  );
}
