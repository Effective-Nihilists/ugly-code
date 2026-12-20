import { describe, expect, it } from 'vitest';
import { computerStatusText } from '../../../client/harness/remote/computerStatusText';
import type { RemoteComputer } from '../../../shared/harness/remote';

const fmt = (ms: number): string => (ms === 1234 ? '03:12' : '??:??');
const base: RemoteComputer = {
  computerId: 'mac-abcd1234',
  name: 'Mac',
  lastSeen: 1234,
  status: 'offline',
};

describe('computerStatusText', () => {
  it('says Asleep, muted, with the wake hint', () => {
    expect(
      computerStatusText({ ...base, reason: 'asleep' }, fmt),
    ).toStrictEqual({
      pill: 'Asleep',
      tone: 'muted',
      hint: 'Wake the Mac, or turn off sleep in the Always available checklist.',
    });
  });

  it('signed_out needs you and says where to sign in', () => {
    expect(
      computerStatusText({ ...base, reason: 'signed_out' }, fmt),
    ).toStrictEqual({
      pill: 'Signed out of ugly.bot',
      tone: 'needs',
      hint: 'Open Ugly Studio on your Mac and sign in to code.ugly.bot.',
    });
  });

  it('claude_signin is online, needs you, with the claude hint', () => {
    expect(
      computerStatusText(
        { ...base, status: 'online', reason: 'claude_signin' },
        fmt,
      ),
    ).toStrictEqual({
      pill: 'Claude needs sign-in',
      tone: 'needs',
      hint: 'On your Mac, run claude and sign in.',
    });
  });

  it('restarting and quit are muted', () => {
    expect(
      computerStatusText({ ...base, reason: 'restarting' }, fmt),
    ).toMatchObject({
      pill: 'Restarting',
      tone: 'muted',
    });
    expect(computerStatusText({ ...base, reason: 'quit' }, fmt)).toMatchObject({
      pill: 'Ugly Studio was quit',
      tone: 'muted',
    });
  });

  it('off is muted and says how to turn Phone access back on', () => {
    expect(computerStatusText({ ...base, reason: 'off' }, fmt)).toStrictEqual({
      pill: 'Phone access is off',
      tone: 'muted',
      hint: 'Turn on Phone access in ugly-code on your Mac.',
    });
  });

  it('offline without a reason uses the phone clock for lastSeen', () => {
    expect(computerStatusText(base, fmt)).toStrictEqual({
      pill: 'Offline since 03:12',
      tone: 'muted',
      hint: 'If your Mac is on, open Ugly Studio there.',
    });
  });

  it('online without a reason is Online and ok', () => {
    expect(
      computerStatusText({ ...base, status: 'online' }, fmt),
    ).toStrictEqual({ pill: 'Online', tone: 'ok' });
  });
});
