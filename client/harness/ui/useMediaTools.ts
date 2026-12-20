// Ask Studio for the bundled media tools the asset tools run (ImageMagick for reference
// images and transparent backgrounds, ffmpeg for audio). Requesting them is what makes
// Studio install them under ~/.ugly-studio/binaries; a background task cannot ask.
// Once per page load; a refusal or a host without Studio is ignored (the tools then
// answer that media tools are still installing).
import React from 'react';
import { permissions, type BundledToolName } from 'ugly-app/native';

export const MEDIA_TOOLS: readonly BundledToolName[] = [
  'ffmpeg',
  'imagemagick',
];

let requested = false;

/** Request the media tools once per page load (exported for tests). */
export function requestMediaTools(
  request: typeof permissions.request = (g) => permissions.request(g),
): void {
  if (requested) return;
  requested = true;
  try {
    void request({ process: MEDIA_TOOLS }).catch(() => undefined);
  } catch {
    // No native host (a plain browser): nothing to install.
  }
}

export function useMediaTools(): void {
  React.useEffect(() => {
    requestMediaTools();
  }, []);
}
