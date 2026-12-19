import { describe, expect, it } from 'vitest';
import { chooseHomeView } from '../../client/lib/homeView';

describe('chooseHomeView', () => {
  it('outside Studio shows the install landing to signed-out visitors', () => {
    expect(chooseHomeView({ native: false, authed: false })).toBe('landing');
  });
  it('outside Studio shows the phone Home to a signed-in user', () => {
    expect(chooseHomeView({ native: false, authed: true })).toBe('remote');
  });
  it('inside Studio shows the IDE when authed, login when not', () => {
    expect(chooseHomeView({ native: true, authed: true })).toBe('shell');
    expect(chooseHomeView({ native: true, authed: false })).toBe('login');
  });
});
