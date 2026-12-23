import React from 'react';
import { nativePlatform } from 'ugly-app/native';
import { isDesktopShell } from '../lib/homeView';
import { DesktopWorkspace } from '../harness/ui/SessionPage';
import { RepositoryView } from '../harness/ui/RepositoryView';

export default function RepositoryPage(props: {
  path: string;
  computerId?: string;
  sha?: string;
}) {
  if (
    props.computerId ||
    !isDesktopShell(nativePlatform()) ||
    typeof props.path !== 'string' ||
    !props.path.startsWith('/')
  )
    return (
      <RepositoryView
        path={props.path}
        {...(props.computerId ? { computerId: props.computerId } : {})}
        {...(props.sha ? { sha: props.sha } : {})}
      />
    );
  return (
    <DesktopWorkspace
      initialRepository={{
        path: props.path,
        ...(props.sha ? { sha: props.sha } : {}),
      }}
    />
  );
}
