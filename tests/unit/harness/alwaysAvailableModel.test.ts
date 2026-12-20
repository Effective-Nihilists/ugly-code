import { describe, expect, it } from 'vitest';
import {
  ASK_ALWAYS_ON,
  AUTOLOGIN_WITH_FILEVAULT,
  FILEVAULT_COPY,
  LEFT_ON_NOTE,
  STUDIO_ON_NOT_LINKED,
  checklistRows,
  studioLeftOn,
} from '../../../client/harness/remote/alwaysAvailableModel';
import type { MachineChecks } from '../../../shared/harness/remote';

const ALL_OK: MachineChecks = {
  loginItem: 'ok',
  background: 'ok',
  noSleep: 'ok',
  autoRestart: 'ok',
  wakeOnNetwork: 'ok',
  autoLogin: 'ok',
  fileVault: 'off',
};

const ENERGY = 'x-apple.systempreferences:com.apple.Energy-Settings.extension';

const row = (rows: ReturnType<typeof checklistRows>, id: string) => {
  const r = rows.find((x) => x.id === id);
  if (r === undefined) throw new Error(`no row ${id}`);
  return r;
};

describe('checklistRows', () => {
  it('gives seven ok rows in spec order when everything is set up', () => {
    const rows = checklistRows(ALL_OK, { alwaysOn: true });
    expect(rows.map((r) => r.id)).toEqual([
      'loginItem',
      'background',
      'noSleep',
      'autoRestart',
      'wakeOnNetwork',
      'autoLogin',
      'fileVault',
    ]);
    expect(rows.map((r) => r.tone)).toEqual(Array(7).fill('ok'));
    expect(rows.every((r) => r.action === undefined)).toBe(true);
    expect(rows[0]?.label).toBe('Studio opens at login, without a window');
    expect(rows[0]?.why).toBe('the task can start after a reboot');
    expect(rows[2]?.label).toBe('Mac does not sleep on power');
    expect(rows[5]?.why).toBe('no login = no Studio after a reboot');
  });

  it('a Mac that sleeps needs you, with the Energy link', () => {
    const r = row(
      checklistRows({ ...ALL_OK, noSleep: 'off' }, { alwaysOn: true }),
      'noSleep',
    );
    expect(r.tone).toBe('needs');
    expect(r.state).toBe('Off');
    expect(r.settingsUrl).toBe(ENERGY);
  });

  it('power-failure restart and wake link to Energy, auto login to Users', () => {
    const rows = checklistRows(
      { ...ALL_OK, autoRestart: 'off', wakeOnNetwork: 'off', autoLogin: 'off' },
      { alwaysOn: true },
    );
    expect(row(rows, 'autoRestart').settingsUrl).toBe(ENERGY);
    expect(row(rows, 'wakeOnNetwork').settingsUrl).toBe(ENERGY);
    expect(row(rows, 'autoLogin').settingsUrl).toBe(
      'x-apple.systempreferences:com.apple.Users-Groups-Settings.extension',
    );
  });

  it('FileVault on is info with the explanation, and auto login says why it is unavailable', () => {
    const rows = checklistRows(
      { ...ALL_OK, fileVault: 'on', autoLogin: 'off' },
      { alwaysOn: true },
    );
    const fv = row(rows, 'fileVault');
    expect(fv.tone).toBe('info');
    expect(fv.why).toBe(FILEVAULT_COPY);
    expect(fv.settingsUrl).toBe(
      'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension',
    );
    const al = row(rows, 'autoLogin');
    expect(al.state).toBe(AUTOLOGIN_WITH_FILEVAULT);
    expect(al.tone).not.toBe('needs');
    expect(rows.some((r) => r.tone === 'needs')).toBe(false);
  });

  it('without always on, the two Studio rows offer Turn on and need you', () => {
    const rows = checklistRows(
      { ...ALL_OK, loginItem: 'off', background: 'off' },
      { alwaysOn: false },
    );
    for (const id of ['loginItem', 'background']) {
      const r = row(rows, id);
      expect(r.action).toBe('turn-on');
      expect(r.tone).toBe('needs');
      expect(r.state).toBe('Off');
    }
    expect(row(rows, 'noSleep').action).toBeUndefined();
  });

  it('shows why always on failed on the Studio rows', () => {
    const rows = checklistRows(ALL_OK, {
      alwaysOn: false,
      alwaysOnError: 'Needs Ugly Studio 0.1.232 or later.',
    });
    expect(row(rows, 'loginItem').state).toBe(
      'Needs Ugly Studio 0.1.232 or later.',
    );
    expect(row(rows, 'background').state).toBe(
      'Needs Ugly Studio 0.1.232 or later.',
    );
  });

  it('a Studio setting that is on but not linked needs you, with Turn on', () => {
    const rows = checklistRows(ALL_OK, { alwaysOn: false });
    for (const id of ['loginItem', 'background']) {
      const r = row(rows, id);
      expect(r.state).toBe('On, but Phone access does not start with it');
      expect(r.state).toBe(STUDIO_ON_NOT_LINKED);
      expect(r.tone).toBe('needs');
      expect(r.action).toBe('turn-on');
    }
  });

  it('an always-on error needs you whatever the check reads', () => {
    for (const s of ['ok', 'off', 'unknown', 'unsupported'] as const) {
      const r = row(
        checklistRows(
          { ...ALL_OK, loginItem: s },
          { alwaysOn: false, alwaysOnError: 'Host error.' },
        ),
        'loginItem',
      );
      expect(r.state).toBe('Host error.');
      expect(r.tone).toBe('needs');
    }
  });

  it('FileVault off and unknown say what they mean', () => {
    expect(
      row(checklistRows(ALL_OK, { alwaysOn: true }), 'fileVault'),
    ).toMatchObject({
      why: 'Nothing waits for a password after a power cut.',
      state: 'Off',
      tone: 'ok',
    });
    expect(
      row(
        checklistRows({ ...ALL_OK, fileVault: 'unknown' }, { alwaysOn: true }),
        'fileVault',
      ),
    ).toMatchObject({ why: 'Could not check FileVault.', tone: 'info' });
  });

  it('reads Studio state from the checks, not from the saved answer', () => {
    const r = row(
      checklistRows({ ...ALL_OK, loginItem: 'off' }, { alwaysOn: true }),
      'loginItem',
    );
    expect(r.state).toBe('Off');
    expect(r.tone).toBe('needs');
  });

  it('linux rows read "Not checked on this system" and never need you', () => {
    const rows = checklistRows(
      {
        loginItem: 'unsupported',
        background: 'unsupported',
        noSleep: 'unsupported',
        autoRestart: 'unsupported',
        wakeOnNetwork: 'unsupported',
        autoLogin: 'unsupported',
        fileVault: 'unsupported',
      },
      { alwaysOn: true },
    );
    for (const r of rows) {
      expect(r.state).toBe('Not checked on this system');
      expect(r.tone).toBe('info');
      expect(r.settingsUrl).toBeUndefined();
    }
  });

  it('an unknown check is info, not amber', () => {
    const r = row(
      checklistRows({ ...ALL_OK, noSleep: 'unknown' }, { alwaysOn: true }),
      'noSleep',
    );
    expect(r.tone).toBe('info');
    expect(r.state).toBe('Could not check');
  });

  it('no string contains an em dash', () => {
    const all = [
      ASK_ALWAYS_ON,
      FILEVAULT_COPY,
      AUTOLOGIN_WITH_FILEVAULT,
      LEFT_ON_NOTE,
      STUDIO_ON_NOT_LINKED,
      ...checklistRows(
        { ...ALL_OK, fileVault: 'on', noSleep: 'off' },
        { alwaysOn: false, alwaysOnError: 'x' },
      ).flatMap((r) => [r.label, r.why, r.state]),
    ];
    for (const s of all) expect(s).not.toContain('\u2014');
  });
});

describe('studioLeftOn', () => {
  it('is true when Studio still opens at login or runs in the tray', () => {
    expect(studioLeftOn(ALL_OK)).toBe(true);
    expect(
      studioLeftOn({ ...ALL_OK, loginItem: 'off', background: 'off' }),
    ).toBe(false);
    expect(studioLeftOn({ ...ALL_OK, loginItem: 'off' })).toBe(true);
  });
});
