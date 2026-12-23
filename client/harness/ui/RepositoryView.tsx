import React from 'react';
import { Link } from '../../router';
import { Repository } from './GitWorkspace';
import { useSessionList } from './useSessionList';
import { themeVars, useHarnessMode, v, SANS } from './theme';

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

export function RepositoryView({
  path,
  computerId,
  sha,
  onInspected,
}: Props & { onInspected?: (root: string) => void }) {
  const mode = useHarnessMode();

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
      {typeof path === 'string' &&
      path.startsWith('/') &&
      (computerId || onInspected) ? (
        !onInspected ? (
          <Repository {...target} {...(computerId ? { computerId } : {})} />
        ) : (
          <DesktopRepository {...target} onInspected={onInspected} />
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
  return page;
}
