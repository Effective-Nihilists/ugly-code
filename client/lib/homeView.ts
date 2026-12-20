// Which root view to render. Outside the Studio browser a signed-in visitor gets
// the phone Home (their computers and sessions); a signed-out one the landing
// page (install Ugly Studio). Inside desktop Studio it's the IDE or a login
// prompt.
//
// Studio's phone apps (ios/android) are native shells too, but fs/process/task
// only exist there through a desktop host. With none reachable the IDE Home's
// `task.enum` failed with "requires a native shell", so phones always get the
// phone Home, which reaches computers through ugly.bot (Phone access).
import type { NativePlatform } from 'ugly-app/native';

export type HomeView = 'landing' | 'shell' | 'login' | 'remote';

/** True only inside desktop Studio, the one shell with local fs/process/task. */
export function isDesktopShell(platform: NativePlatform): boolean {
  return platform === 'desktop';
}

export function chooseHomeView(s: {
  platform: NativePlatform;
  authed: boolean;
}): HomeView {
  if (!isDesktopShell(s.platform)) return s.authed ? 'remote' : 'landing';
  return s.authed ? 'shell' : 'login';
}
