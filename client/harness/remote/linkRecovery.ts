export const LEGACY_LINK =
  'Your message was not sent. This desktop link needs an update. If Always On is enabled, pause all phone sessions for this computer so Studio can update the link. Otherwise, refresh Ugly Code on the desktop.';
// Older Always On tasks expire viewers after 45 seconds and check the build
// every five minutes. Leave time for the next tick and cached bundle restart.
export const RECONNECT_MS = 6 * 60_000 + 30_000;
