import { describe, expect, it } from 'vitest';
import { chooseHomeView, isDesktopShell } from '../../client/lib/homeView';

describe('chooseHomeView', () => {
  it('outside Studio shows the install landing to signed-out visitors', () => {
    expect(chooseHomeView({ platform: 'web', authed: false })).toBe('landing');
  });
  it('outside Studio shows the phone Home to a signed-in user', () => {
    expect(chooseHomeView({ platform: 'web', authed: true })).toBe('remote');
  });
  it('inside desktop Studio shows the IDE when authed, login when not', () => {
    expect(chooseHomeView({ platform: 'desktop', authed: true })).toBe('shell');
    expect(chooseHomeView({ platform: 'desktop', authed: false })).toBe(
      'login',
    );
  });
  // Studio's phone apps are native shells too, but they have no fs/process/task
  // of their own: the desktop Home there fell through to `task.enum` and showed
  // "requires a native shell" whenever no computer was reachable.
  it('inside the Studio phone apps shows the phone Home, never the IDE', () => {
    for (const platform of ['ios', 'android'] as const) {
      expect(chooseHomeView({ platform, authed: true })).toBe('remote');
      expect(chooseHomeView({ platform, authed: false })).toBe('landing');
    }
  });
});

describe('isDesktopShell', () => {
  it('is true only for the desktop Studio shell', () => {
    expect(isDesktopShell('desktop')).toBe(true);
    expect(isDesktopShell('ios')).toBe(false);
    expect(isDesktopShell('android')).toBe(false);
    expect(isDesktopShell('web')).toBe(false);
  });
});
