import { runInteractiveTerminal } from './interactiveTerminal';
import React from 'react';
import { Button } from 'ugly-app/client';
import {
  GithubAuthReply,
  accountArgs,
  type GithubCommand,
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
  manage = false,
}: {
  computerId: string | undefined;
  onConnected?: () => void;
  manage?: boolean;
}) {
  const [state, set] = React.useState<GithubAuthState>();
  const [attempt, start] = React.useState<string>();
  const [busy, working] = React.useState('');
  const [notice, report] = React.useState('');
  const [confirm, ask] = React.useState<GithubCommand>();
  const [revision, recheck] = React.useReducer((n: number) => n + 1, 0);
  const changed = () => {
    window.dispatchEvent(new Event('git-repositories-changed'));
    onConnected?.();
  };
  async function perform(
    label: string,
    action?: GithubCommand,
    refresh = false,
  ) {
    if (busy) return;
    report('');
    ask(undefined);
    if (computerId && !action) {
      start(crypto.randomUUID());
      return;
    }
    working(label);
    try {
      if (!computerId)
        await runInteractiveTerminal(
          label,
          'gh',
          action
            ? accountArgs(action)
            : [
                'auth',
                refresh ? 'refresh' : 'login',
                '--hostname',
                'github.com',
                '--clipboard',
              ],
        );
      const result = await request(
        computerId,
        computerId && action ? action : { op: 'status' },
      );
      if (result.state === 'error') throw new Error(result.message);
      if (action?.op !== 'logout' && result.state !== 'connected')
        throw new Error(
          'Could not verify the GitHub account. Check the connection and retry.',
        );
      set(result);
      if (
        result.state === 'connected' &&
        ((action?.op === 'switch' && result.login !== action.login) ||
          (action?.op === 'logout' && result.accounts?.includes(action.login)))
      )
        throw new Error('The requested GitHub account change was not applied.');
      report(
        action?.op === 'setup-git'
          ? 'Git now uses GitHub CLI for github.com.'
          : '',
      );
      changed();
    } catch (e) {
      report(
        e instanceof Error ? e.message : 'Could not complete GitHub setup.',
      );
    } finally {
      working('');
    }
  }
  const connected = React.useRef(changed);
  connected.current = changed;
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
          if (attempt && result.state === 'connected') {
            report('');
            connected.current();
          }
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
  }, [computerId, attempt, revision]);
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
      {notice && <span role="status">{notice}</span>}
      {busy ? (
        <>
          <ActivitySpinner label={busy} />
          <span>
            {busy}{' '}
            {computerId ? 'on the selected computer' : 'in Studio’s terminal'}…
          </span>
          {!confirm && busy.includes('GitHub') && !computerId && (
            <a
              data-id="github-terminal-device-link"
              href="https://github.com/login/device"
              target="_blank"
              rel="noreferrer"
            >
              Open GitHub device authorization ↗
            </a>
          )}
        </>
      ) : !state && !attempt ? (
        <ActivitySpinner label="Checking GitHub" />
      ) : state?.state === 'connected' ? (
        <>
          <span role="status" style={{ color: v('muted') }}>
            GitHub · @{state.login}
          </span>
          {manage &&
            (state.managed ? (
              <span>
                This computer uses an environment token. Manage it on the
                computer.
              </span>
            ) : confirm ? (
              <>
                <span>
                  {confirm.op === 'logout'
                    ? 'Remove @' +
                      confirm.login +
                      ' from GitHub CLI on this computer? Other apps using this login will also be signed out.'
                    : 'Use GitHub CLI as the Git credential helper for github.com on this computer?'}
                </span>
                <Button
                  data-id="github-confirm"
                  onClick={() =>
                    void perform(
                      confirm.op === 'logout' ? 'Sign out' : 'Configure Git',
                      confirm,
                    )
                  }
                >
                  Confirm
                </Button>
                <Button
                  data-id="github-back"
                  variant="ghost"
                  onClick={() => {
                    ask(undefined);
                  }}
                >
                  Cancel
                </Button>
              </>
            ) : (
              <>
                {(state.accounts ?? [])
                  .filter((login) => login !== state.login)
                  .map((login) => (
                    <Button
                      key={login}
                      data-id={'github-switch-' + login}
                      variant="secondary"
                      onClick={() =>
                        void perform('Switch account', { op: 'switch', login })
                      }
                    >
                      Switch to @{login}
                    </Button>
                  ))}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  <Button
                    data-id="github-add"
                    variant="secondary"
                    onClick={() => void perform('Add GitHub account')}
                  >
                    Add account
                  </Button>
                  <Button
                    data-id="github-reauth"
                    variant="secondary"
                    onClick={() =>
                      void perform(
                        'Refresh GitHub authorization',
                        undefined,
                        true,
                      )
                    }
                  >
                    Sign in again
                  </Button>
                  <Button
                    data-id="github-setup"
                    variant="secondary"
                    onClick={() => {
                      ask({ op: 'setup-git', login: state.login });
                    }}
                  >
                    Configure Git credentials
                  </Button>
                  <Button
                    data-id="github-logout"
                    variant="ghost"
                    onClick={() => {
                      ask({ op: 'logout', login: state.login });
                    }}
                  >
                    Sign out
                  </Button>
                </div>
              </>
            ))}
        </>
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
              <Button
                data-id="github-copy"
                variant="secondary"
                onClick={() => {
                  if (!('clipboard' in navigator)) {
                    report('Select the code to copy it.');
                    return;
                  }
                  void navigator.clipboard.writeText(state.code ?? '').then(
                    () => {
                      report('Code copied.');
                    },
                    () => {
                      report('Select the code to copy it.');
                    },
                  );
                }}
              >
                Copy code
              </Button>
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
            onClick={() => void perform('Sign in to GitHub')}
          >
            Connect GitHub
          </Button>
          {!computerId && (
            <Button
              data-id="github-use-code"
              variant="ghost"
              onClick={() => {
                report('');
                start(crypto.randomUUID());
              }}
            >
              Use a device code instead
            </Button>
          )}
          <span style={{ color: v('muted') }}>
            Use your GitHub account for private repositories, issues and pull
            requests on {computerId ? 'the selected computer' : 'this computer'}
            .
          </span>
        </>
      )}
      {manage && !busy && !confirm && state && state.state !== 'pending' && (
        <Button
          data-id="github-refresh"
          variant="ghost"
          onClick={() => {
            report('');
            start(undefined);
            recheck();
          }}
        >
          Refresh account
        </Button>
      )}
    </div>
  );
}
