import React from 'react';
import { nativePlatform } from 'ugly-app/native';
import { isDesktopShell } from '../lib/homeView';
import { Frame } from '../harness/ui/SessionPage';
import { Link, useRouter } from '../router';
import { Repository } from '../harness/ui/GitWorkspace';
import { useSessionList } from '../harness/ui/useSessionList';
import { themeVars, useHarnessMode, v, SANS } from '../harness/ui/theme';

interface Props extends Record<string, unknown> {
  path: string;
  computerId?: string;
  sha?: string;
}

function DesktopRepository(
  props: Props & { onInspected: (root: string) => void },
) {
  const { model } = useSessionList();
  return (
    <Repository
      {...props}
      sessions={model.rows.filter((r) => r.cwd === props.path)}
    />
  );
}

export default function RepositoryPage({
  path: initialPath,
  computerId,
  sha: initialSha,
}: Props) {
  const [selected, select] = React.useState<string>();
  const path = selected ?? initialPath;
  const sha = selected ? undefined : initialSha;
  const mode = useHarnessMode();
  const router = useRouter();
  const [inspected, setInspected] = React.useState<string>();
  const desktop = isDesktopShell(nativePlatform());
  const valid =
    typeof path === 'string' &&
    path.startsWith('/') &&
    (desktop || !!computerId);
  const target = { path, ...(sha ? { sha } : {}) };
  const page = (
    <main
      key={JSON.stringify([path, computerId, sha])}
      data-id="git-page"
      style={{
        ...themeVars(mode),
        background: v('bg'),
        color: v('text'),
        fontFamily: SANS,
        height: 'calc(100% - var(--safe-area-inset-top, 0px))',
        marginTop: 'var(--safe-area-inset-top, 0px)',
        flex: 1,
        minWidth: 0,
        overflow: 'auto',
        padding:
          '0 var(--safe-area-inset-right,0px) var(--safe-area-inset-bottom,0px) var(--safe-area-inset-left,0px)',
        boxSizing: 'border-box',
      }}
    >
      {valid ? (
        computerId ? (
          <Repository {...target} computerId={computerId} />
        ) : (
          <DesktopRepository {...target} onInspected={setInspected} />
        )
      ) : (
        <p>
          <Link to={computerId ? 'remote' : ''} params={{}}>
            Home
          </Link>{' '}
          · Open a repository on its computer or select a linked computer from
          Home.
        </p>
      )}
    </main>
  );
  if (!valid || computerId) return page;
  return (
    <Frame
      sessionId={null}
      selectRepository={(next) => {
        window.history.replaceState(
          window.history.state,
          '',
          '/git?path=' + encodeURIComponent(next),
        );
        select(next);
        setInspected(next);
      }}
      {...(inspected === path ? { repository: path } : {})}
      select={(next) => {
        router.push('s/:sessionId', next);
      }}
    >
      {page}
    </Frame>
  );
}
