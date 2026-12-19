// Which root view to render. Outside the Studio browser a signed-in visitor gets
// the phone Home (their computers and sessions); a signed-out one the landing
// page (install Ugly Studio). Inside Studio it's the IDE or a login prompt.
export type HomeView = 'landing' | 'shell' | 'login' | 'remote';

export function chooseHomeView(s: {
  native: boolean;
  authed: boolean;
}): HomeView {
  if (!s.native) return s.authed ? 'remote' : 'landing';
  return s.authed ? 'shell' : 'login';
}
