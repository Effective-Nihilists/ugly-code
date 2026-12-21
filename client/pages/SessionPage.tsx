// A desktop link can also be opened on a phone. Only Studio desktop owns
// local tasks. On other devices locate the session through Phone access.
import React from 'react';
import { nativePlatform } from 'ugly-app/native';
import { isDesktopShell } from '../lib/homeView';
import SessionPage from '../harness/ui/SessionPage';
import RemoteHomePage from '../harness/remote/RemoteHomePage';

export default function SessionRoute(
  props: Record<string, unknown>,
): React.ReactElement {
  if (isDesktopShell(nativePlatform())) return <SessionPage {...props} />;
  return (
    <RemoteHomePage
      {...(typeof props.sessionId === 'string'
        ? { target: props.sessionId }
        : {})}
    />
  );
}
