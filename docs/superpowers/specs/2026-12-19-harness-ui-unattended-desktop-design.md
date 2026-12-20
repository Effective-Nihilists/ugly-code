# Harness UI: unattended desktop

Date: 2026-12-19
Status: design; not started
Builds on: [2026-12-19-harness-ui-redesign-design.md](2026-12-19-harness-ui-redesign-design.md) (phone access) and docs/superpowers/plans/2026-12-19-harness-ui-remote.md

## Why

The user wants to leave a Mac running Ugly Studio and do all coding from the
phone, never touching the desktop. Today phone access dies whenever nobody has
opened ugly-code in Studio since Studio started: the harness-index task (which
holds the phone link) is only started by an ugly-code page, and Studio quits
when its last window closes unless background mode is on. A Studio update, a
macOS update, a reboot or a power cut all end phone access until someone sits
at the Mac.

## Goals

1. With "Phone access" on, the Mac serves the phone after any of these, with no
   one at the desktop: Studio quit and relaunch, Studio auto-update, the user
   closing every Studio window, logout/login, reboot, macOS update restart, and
   power loss (subject to the FileVault limit below).
2. Everything needed to code is doable from the phone: open or start a session
   in any folder, chat and approve, review changes, commit, read code.
3. When something only the desktop can fix blocks phone access (signed out of
   ugly.bot, Claude CLI signed out, Mac asleep, FileVault waiting), the user
   learns it in a way that reaches them: a push or email, and the phone page
   saying exactly what to do.

## Non-goals

- Remote desktop / screen sharing.
- Waking a Mac that is fully powered off.
- Running sessions anywhere but the user's own Mac.

## Anti-goals

- Quietly lowering the Mac's security to make this work. Any setting with a
  security cost (FileVault, automatic login) is explained and left to the
  user; ugly-code never changes it.

## What the user sees

### Desktop: "Always available" checklist

Turning Phone access on opens a short checklist in ugly-code (also reachable
from Home), each row with a live status and a button that opens the right
System Settings pane:

| Check | Why | How it is detected |
| --- | --- | --- |
| Studio opens at login, without a window | the task can start after a reboot | Studio login-item state |
| Phone access survives Studio closing | the tray keeps Studio running | Studio background mode active |
| Mac does not sleep on power | a sleeping Mac cannot answer | `pmset -g` (sleep 0 on AC, or disksleep/displaysleep only) |
| Starts up after a power failure | power cut recovery | `pmset -g` `autorestart 1` |
| Wake for network access | belt and braces for sleep | `pmset -g` `womp 1` |
| Logs in automatically | no login = no Studio after a reboot | `defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser` |
| FileVault | explains the limit | `fdesetup status` |

FileVault row copy (no em dashes): "FileVault is on. After a power cut or a
crash, your Mac waits for its password before anything starts, so the phone
cannot reach it until someone types it. Turning FileVault off removes that
wait but leaves the disk readable if the Mac is lost or stolen. Planned macOS
updates usually unlock themselves." The choice is the user's; ugly-code only
links to the setting.

Automatic login is unavailable while FileVault is on (macOS rule); the row
says so.

### Phone: computer status

The phone's computer list shows Online / Offline with the reason when known
("Asleep", "Signed out of ugly.bot", "Claude needs sign-in", "Restarting",
"Offline since 03:12"). Offline longer than 10 minutes sends one push/email
("Your Mac has been unreachable since 03:12"), and one when it is back.

### Phone: full coding

Additions to the phone session UI from the remote phase (which left them on
the desktop):
- New session from the phone: the folder picker and repo list from the desktop
  New session popup, relayed.
- Changes: scopes, diff view, commit (same commit flow and safety rules).
- Code: read-only browse and view, plus "ask about selection".
- Undo a turn, with the same confirm and recovery as the desktop.

## How it works

1. **Boot tasks (ugly-app + Ugly Studio).** A `boot` option on background
   tasks, mirroring boot workers (`workers.register({ boot: true })`, persisted
   in `~/.ugly-studio/boot-workers.json`). Studio persists boot tasks (origin,
   task name, params) and starts them at launch, including a headless
   `--background` launch, with no window. Registering a boot task turns on
   background mode (tray) and launch at login.
2. **After a Studio update.** Studio's update relaunch preserves headless mode:
   if no window was open before the update, it relaunches with `--background`;
   boot tasks restart either way.
3. **Token without a human.** A boot task needs a valid ugly.bot token when it
   starts with no page open. Studio hands it the stored cookie for the task's
   origin (as today at spawn). The 30-day cookie (`COOKIE_MAX_AGE_SECONDS`) must
   not run out on a desktop nobody looks at: Studio renews it before expiry
   (a refresh endpoint in ugly-app's auth, called by Studio for origins that
   have boot tasks), and restarts the boot tasks with the new token. The
   sign-out guard from the remote phase still stops them on sign-out.
4. **ugly-code registers itself.** Turning Phone access on registers the
   harness-index task as a boot task; turning it off unregisters it. The index
   task starts the phone link and re-creates nothing else: session proxies
   start on demand when the phone opens a session (already the case).
5. **Health reporting.** The index task reports its checklist state and the
   Claude CLI sign-in state (from the CLI's own status) with each heartbeat to
   the relay, so the phone can show reasons. The server marks a computer
   Offline after missed heartbeats and sends the 10-minute notice.
6. **Phone parity.** The phone gains relayed calls for the folder picker,
   changes/diff/commit, file read and undo, each going through the same code
   paths and safety checks the desktop uses (no phone-only write paths).

## Approaches

1. **Boot tasks in Studio (chosen).** Reuses Studio's existing launch-at-login,
   tray runtime and boot-worker persistence; ugly-code only flips a flag. Cost:
   an ugly-app + Studio change and a Studio release before it works.
2. **A separate always-on helper (launchd agent) for ugly-code.** Independent of
   Studio, survives Studio crashes. Cost: a second process to install, sign and
   update; duplicates Studio's auth, native tasks and tool access; the user
   asked for Studio as the host.
3. **Keep a Studio window open forever.** No code. Cost: fails on every
   update, reboot and accidental close; not hands-off.

Chosen by me (1); the user asked for the phase directly.

## Constraints

- Fix ugly-app and Ugly Studio at the source, publish/release, then bump
  ugly-code (workspace rule; no patches).
- No settings changes on the user's Mac without the user acting in System
  Settings; detection commands are read-only and need no admin rights.
- Phone access protection stays as decided: the ugly.bot sign-in plus the
  desktop switch (no pairing).
- Session data still never stored server-side; heartbeats carry status only.
- No `any`; zod for every relayed payload; no em dashes in copy; amber only for
  "needs you".

## Calls made (mine, to check)

1. Boot tasks in Studio rather than a separate helper.
2. ugly-code never changes FileVault, auto-login or power settings; it detects
   and links.
3. Offline notice after 10 minutes, once, plus a "back online" notice.
4. Cookie renewal by Studio through a new ugly-app refresh endpoint.
5. Phone parity covers new session, changes and commit, code read, undo; file
   editing from the phone waits for the full-editor phase.

6. **Task code at a headless start.** Studio keeps the last task bundle it
   loaded for each boot task (per origin) on disk and starts that one when no
   page is open; when it can reach the origin it checks for a newer bundle and
   swaps it in on the next restart. So ugly-code ships task updates by
   deploying, never needs a Studio release for them, and a reboot while
   offline still starts the last good bundle.
7. **Token renewal is a sliding session.** The refresh call authenticates with
   the current cookie and returns a new 30-day cookie; Studio calls it when the
   cookie has under 7 days left (and at every headless start). No separate
   long-lived credential. Cookies come from Studio's own session store in the
   main process, which is readable at a headless launch. Renewal restarts the
   boot tasks with the new token. If the cookie has already expired (Studio off
   for over 30 days), nothing starts and the user gets a "sign in on your Mac"
   notice; it never fails silently. This fits the decision that phone access is
   exactly as strong as the ugly.bot sign-in.
8. **Offline notices from the server.** A scheduled job (the app already has
   cron triggers) checks last-seen times every 5 minutes; a computer silent for
   10 minutes gets one notice, and one "back online" when it returns. Push
   first, email when the user has no push device. Notices go out for every
   cause (quit, sleep, sign-out, crash), because any of them blocks phone-only
   coding; the reason is shown when known.
9. **Reasons from a last heartbeat.** On Studio quit, update relaunch, system
   sleep and sign-out, the task sends a final "going away: <reason>" heartbeat
   when it can; otherwise the phone shows "Offline since <time>".
10. **Headless after an update.** Studio persists a "was headless" flag before
    an update relaunch and starts headless when it is set, independent of what
    args the updater passes.
11. **Who runs the checks.** The index task runs the read-only macOS checks
    (`pmset -g`, `defaults read`, `fdesetup status`) through the native process
    facade. Studio's login-item and background-mode state come from a new
    ugly-app native API implemented in Studio.
12. **Turning Phone access on asks once.** It shows "Phone access needs Studio
    to open at login and keep running without a window. Turn these on?" and
    flips both only on Yes. Turning Phone access off leaves them on and says so
    in the checklist.
13. **Several Macs, several accounts.** The phone lists every computer of the
    account. A boot task belongs to the account that registered it and starts
    with that account's cookie; if that account is signed out, that task does
    not start and the owner gets the sign-in notice. A second account on the
    same Mac registers its own.
14. **Phone file and folder access matches the desktop.** Browsing and reading
    from the phone cover the same scope as the desktop (the home folder). A
    narrower phone scope would be cosmetic: the phone already drives Claude,
    which can read any file the user can. Hidden folders stay hidden in the
    picker, as on the desktop.
15. **Acceptance.** Automated tests use injected fakes (login item, `pmset`
    output, update relaunch, cookie expiry), like `AutostartDeps`. Then one
    manual run on the user's Mac: quit Studio, update Studio, reboot, sleep,
    pull power (FileVault noted), each checked from the phone only.

## Left to the builder

- Exact boot-task persistence format and API names in ugly-app/Studio.
- Heartbeat interval and Offline threshold.
- Windows/Linux equivalents of the checklist (macOS first; the rows can show
  "not checked on this system").
- Phone layouts for Changes and Code.
