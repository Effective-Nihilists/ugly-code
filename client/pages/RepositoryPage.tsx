import React from 'react';
import { nativePlatform } from 'ugly-app/native';
import { isDesktopShell } from '../lib/homeView';
import { Link } from '../router';
import { Repository } from '../harness/ui/GitWorkspace';
import { useSessionList } from '../harness/ui/useSessionList';
import { repoName } from '../../shared/harness/paths';
import { themeVars, useHarnessMode, v, SANS } from '../harness/ui/theme';
import { ThemeToggle } from '../harness/ui/Proof';

interface Props extends Record<string, unknown> {
  path: string;
  computerId?: string;
  sha?: string;
}

function DesktopRepository(props: Props) {
  const { model } = useSessionList();
  return (
    <Repository
      {...props}
      sessions={model.rows.filter((r) => r.cwd === props.path)}
    />
  );
}

export default function RepositoryPage({ path, computerId, sha }: Props) {
  const mode = useHarnessMode();
  const desktop = isDesktopShell(nativePlatform());
  const valid =
    typeof path === 'string' &&
    path.startsWith('/') &&
    (desktop || !!computerId);
  const target = { path, ...(sha ? { sha } : {}) };
  return (
    <main
      key={JSON.stringify([path, computerId, sha])}
      data-id="git-page"
      style={{
        ...themeVars(mode),
        background: v('bg'),
        color: v('text'),
        fontFamily: SANS,
        height: '100%',
        overflow: 'auto',
        padding:
          'max(12px, var(--safe-area-inset-top,0px)) 16px max(24px, var(--safe-area-inset-bottom,0px))',
        boxSizing: 'border-box',
      }}
    >
      <div style={{ maxWidth: 1120, margin: '0 auto' }}>
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 14,
            marginBottom: 14,
          }}
        >
          <Link
            data-id="git-home"
            to={computerId ? 'remote' : ''}
            params={{}}
            style={{ color: v('accent') }}
          >
            Home
          </Link>
          <h1
            style={{
              flex: 1,
              minWidth: 0,
              overflowWrap: 'anywhere',
              fontSize: 22,
            }}
          >
            {valid ? repoName(path) : 'Repository'}
          </h1>
          <ThemeToggle />
        </header>
        {valid ? (
          computerId ? (
            <Repository {...target} computerId={computerId} />
          ) : (
            <DesktopRepository {...target} />
          )
        ) : (
          <p>
            Open a repository on its computer or select a linked computer from
            Home.
          </p>
        )}
      </div>
    </main>
  );
}
