// The desktop "Always available" checklist: what keeps this Mac reachable from the
// phone, one row per machine check, each with its state and the System Settings
// pane that changes it. ugly-code only links to the setting; it never changes it.
import type { CheckState, MachineChecks } from '../../../shared/harness/remote';

export interface ChecklistRow {
  id: keyof MachineChecks;
  label: string;
  why: string;
  state: string;
  tone: 'ok' | 'needs' | 'info';
  settingsUrl?: string;
  action?: 'turn-on';
}

export const ASK_ALWAYS_ON =
  'Phone access needs Studio to open at login and keep running without a window. Turn these on?';
export const FILEVAULT_COPY =
  'FileVault is on. After a power cut or a crash, your Mac waits for its password before anything starts, so the phone cannot reach it until someone types it. Turning FileVault off removes that wait but leaves the disk readable if the Mac is lost or stolen. Planned macOS updates usually unlock themselves.';
export const AUTOLOGIN_WITH_FILEVAULT =
  'Automatic login is unavailable while FileVault is on (a macOS rule).';
export const LEFT_ON_NOTE =
  'Studio still opens at login and keeps running in the tray. Turn that off in System Settings, General, Login Items.';

const PANE = 'x-apple.systempreferences:';
const LOGIN_ITEMS = `${PANE}com.apple.LoginItems-Settings.extension`;
const ENERGY = `${PANE}com.apple.Energy-Settings.extension`;
const USERS = `${PANE}com.apple.Users-Groups-Settings.extension`;
const PRIVACY = `${PANE}com.apple.settings.PrivacySecurity.extension`;

const NOT_CHECKED = 'Not checked on this system';
/** Studio's setting is on, but the index task is not one of its boot tasks yet. */
export const STUDIO_ON_NOT_LINKED =
  'On, but Phone access does not start with it';
const FILEVAULT_WHY: Record<'off' | 'unknown' | 'unsupported', string> = {
  off: 'Nothing waits for a password after a power cut.',
  unknown: 'Could not check FileVault.',
  // The state already says "Not checked on this system".
  unsupported: '',
};

const STATE_TEXT: Record<CheckState, string> = {
  ok: 'On',
  off: 'Off',
  unknown: 'Could not check',
  unsupported: NOT_CHECKED,
};

const TONE: Record<CheckState, ChecklistRow['tone']> = {
  ok: 'ok',
  off: 'needs',
  unknown: 'info',
  unsupported: 'info',
};

/** A plain check: state, tone, and the settings link while it is off. */
function plain(
  id: ChecklistRow['id'],
  label: string,
  why: string,
  s: CheckState,
  url: string,
): ChecklistRow {
  return {
    id,
    label,
    why,
    state: STATE_TEXT[s],
    tone: TONE[s],
    ...(s === 'off' || s === 'unknown' ? { settingsUrl: url } : {}),
  };
}

/** One of Studio's own settings: "Turn on" until the user said yes, Login Items after. */
function studio(
  id: 'loginItem' | 'background',
  label: string,
  why: string,
  s: CheckState,
  o: { alwaysOn: boolean; alwaysOnError?: string },
): ChecklistRow {
  if (o.alwaysOn) return plain(id, label, why, s, LOGIN_ITEMS);
  return {
    id,
    label,
    why,
    state:
      o.alwaysOnError ?? (s === 'ok' ? STUDIO_ON_NOT_LINKED : STATE_TEXT[s]),
    tone:
      o.alwaysOnError === undefined && s === 'unsupported' ? 'info' : 'needs',
    action: 'turn-on',
  };
}

export function checklistRows(
  c: MachineChecks,
  o: { alwaysOn: boolean; alwaysOnError?: string },
): ChecklistRow[] {
  const vaultOn = c.fileVault === 'on';
  const autoLogin: ChecklistRow = vaultOn
    ? {
        id: 'autoLogin',
        label: 'Logs in automatically',
        why: 'no login = no Studio after a reboot',
        state: AUTOLOGIN_WITH_FILEVAULT,
        tone: 'info',
      }
    : plain(
        'autoLogin',
        'Logs in automatically',
        'no login = no Studio after a reboot',
        c.autoLogin,
        USERS,
      );
  const fileVault: ChecklistRow =
    c.fileVault === 'on'
      ? {
          id: 'fileVault',
          label: 'FileVault',
          why: FILEVAULT_COPY,
          state: 'On',
          tone: 'info',
          settingsUrl: PRIVACY,
        }
      : {
          id: 'fileVault',
          label: 'FileVault',
          why: FILEVAULT_WHY[c.fileVault],
          state: c.fileVault === 'off' ? 'Off' : STATE_TEXT[c.fileVault],
          tone: c.fileVault === 'off' ? 'ok' : 'info',
        };
  return [
    studio(
      'loginItem',
      'Studio opens at login, without a window',
      'the task can start after a reboot',
      c.loginItem,
      o,
    ),
    studio(
      'background',
      'Phone access survives Studio closing',
      'the tray keeps Studio running',
      c.background,
      o,
    ),
    plain(
      'noSleep',
      'Mac does not sleep on power',
      'a sleeping Mac cannot answer',
      c.noSleep,
      ENERGY,
    ),
    plain(
      'autoRestart',
      'Starts up after a power failure',
      'power cut recovery',
      c.autoRestart,
      ENERGY,
    ),
    plain(
      'wakeOnNetwork',
      'Wake for network access',
      'belt and braces for sleep',
      c.wakeOnNetwork,
      ENERGY,
    ),
    autoLogin,
    fileVault,
  ];
}

/** Phone access is off but Studio still opens at login or stays in the tray (LEFT_ON_NOTE). */
export function studioLeftOn(c: MachineChecks): boolean {
  return c.loginItem === 'ok' || c.background === 'ok';
}
