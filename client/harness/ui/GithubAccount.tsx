import React from 'react';
import { Button } from 'ugly-app/client';
import {
  GithubAuthReply,
  type GithubAuthAction,
  type GithubAuthState,
} from '../../../shared/harness/githubAuth';
import { call } from '../index/folderClient';
import { pageRelay } from '../remote/remoteClient';
import { callParsed } from '../remote/remoteSources';
import { ActivitySpinner } from '../../ActivitySpinner';
import { v } from './theme';

function request(computerId: string | undefined, action: GithubAuthAction) {
  return computerId
    ? callParsed(
        pageRelay(),
        computerId,
        'githubAuth',
        { payload: action, timeoutMs: 35000 },
        GithubAuthReply,
      )
    : call(GithubAuthReply, 'githubAuth', action);
}

export function GithubAccount({
  computerId,
  onConnected,
}: {
  computerId: string | undefined;
  onConnected: () => void;
}) {
  const [state, set] = React.useState<GithubAuthState>();
  const [attempt, start] = React.useState<string>();
  const connected = React.useRef(onConnected);
  connected.current = onConnected;
  React.useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending = !!attempt;
    const check = async (action: GithubAuthAction) => {
      try {
        const result = await request(computerId, action);
        if (!active) return;
        set(result);
        if (result.state === 'pending' && attempt) {
          timer = setTimeout(
            () => void check({ op: 'poll', id: attempt }),
            result.code ? 2000 : 600,
          );
        } else {
          pending = false;
          if (attempt && result.state === 'connected') connected.current();
        }
      } catch {
        if (active)
          set({
            state: 'error',
            message: 'Could not check GitHub on this computer. Try again.',
          });
      }
    };
    set(undefined);
    void check(attempt ? { op: 'start', id: attempt } : { op: 'status' });
    return () => {
      active = false;
      clearTimeout(timer);
      if (pending && attempt)
        void request(computerId, { op: 'cancel', id: attempt }).catch(
          () => undefined,
        );
    };
  }, [computerId, attempt]);
  return (
    <div
      data-id="github-account"
      style={{
        display: 'grid',
        gap: 6,
        fontSize: 13,
        justifyItems: 'start',
        overflowWrap: 'anywhere',
      }}
    >
      {!state && !attempt ? (
        <ActivitySpinner label="Checking GitHub" />
      ) : state?.state === 'connected' ? (
        <span role="status" style={{ color: v('muted') }}>
          GitHub · @{state.login}
        </span>
      ) : !state || state.state === 'pending' ? (
        <>
          {state?.code ? (
            <>
              <span>
                Enter this one-time code on GitHub to connect{' '}
                {computerId ? 'the selected computer' : 'this computer'}.
              </span>
              <strong
                data-id="github-device-code"
                style={{ userSelect: 'all', letterSpacing: 2, fontSize: 18 }}
              >
                {state.code}
              </strong>
              <a
                data-id="github-device-link"
                href="https://github.com/login/device"
                target="_blank"
                rel="noreferrer"
                style={{ color: v('accent') }}
              >
                Open GitHub to authorize ↗
              </a>
            </>
          ) : (
            <ActivitySpinner label="Starting GitHub sign-in" />
          )}
          <Button
            data-id="github-cancel"
            variant="ghost"
            onClick={() => {
              start(undefined);
            }}
          >
            Cancel sign-in
          </Button>
        </>
      ) : (
        <>
          {state.state === 'error' && <span role="alert">{state.message}</span>}
          <Button
            data-id="github-sign-in"
            variant="secondary"
            onClick={() => {
              start(crypto.randomUUID());
            }}
          >
            Sign in to GitHub
          </Button>
          <span style={{ color: v('muted') }}>
            Use your GitHub account for private repositories, issues and pull
            requests on {computerId ? 'the selected computer' : 'this computer'}
            .
          </span>
        </>
      )}
    </div>
  );
}
