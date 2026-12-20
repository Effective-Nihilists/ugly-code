import React from 'react';
import { hasSessionCookie } from 'ugly-app/client';
import { nativePlatform } from 'ugly-app/native';
import { chooseHomeView } from '../lib/homeView';
import { lazyChunk } from '../lib/lazyChunk';

// The home route.
//  • Outside the Ugly Studio browser, signed out → the landing page (what it is
//    + install); signed in → the phone Home (computers and their sessions).
//  • Studio's phone apps count as outside: they have no local fs/process/task.
//  • Inside desktop Studio, logged in → the harness Home (the old IDE shell lives at
//    the `classic` route).
//  • Inside desktop Studio, logged out → a login prompt (rare: Studio gates ugly.bot
//    login before opening the browser, and code.ugly.bot shares ugly.bot SSO).
// Native + auth are both stable at mount (login transitions reload the page),
// so a mount-time check is sufficient. Each side is lazy-loaded so a visit only
// pulls the bundle it needs (the landing page is large; the IDE pulls the
// native/agent code).
//
// `lazyChunk`, not `React.lazy`: this is the home route, so a stale chunk after
// a redeploy wedges the app at the front door with nothing rendered.
const StudioLandingPage = lazyChunk(() => import('./StudioLandingPage'));
const StudioShell = lazyChunk(() => import('../studio/StudioShell'));
const HarnessHome = lazyChunk(() => import('../harness/ui/HomePage'));
const StudioLoginPrompt = lazyChunk(() => import('./StudioLoginPrompt'));
const RemoteHome = lazyChunk(() => import('../harness/remote/RemoteHomePage'));

export default function HomeGate({
  classic = false,
}: {
  /** Show the old studio shell instead of the harness Home (the `classic` route). */
  classic?: boolean;
}): React.ReactElement {
  const [view] = React.useState(() =>
    chooseHomeView({
      platform: nativePlatform(),
      authed: hasSessionCookie(),
    }),
  );
  return (
    <React.Suspense fallback={null}>
      {view === 'landing' && <StudioLandingPage />}
      {view === 'shell' && (classic ? <StudioShell /> : <HarnessHome />)}
      {view === 'login' && <StudioLoginPrompt />}
      {view === 'remote' && <RemoteHome />}
    </React.Suspense>
  );
}
