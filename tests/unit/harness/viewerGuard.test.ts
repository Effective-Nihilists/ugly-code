import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { it, expect } from 'vitest';
import {
  launchesViewer,
  viewerEnvironment,
  withViewerGuard,
} from '../../../client/harness/proxy/viewerGuard';

it('distinguishes desktop launchers from commands that just mention opening', () => {
  for (const text of [
    'open ./demo.html',
    'cd example && /usr/bin/open -a Safari demo.html',
    'xdg-open https://example.org',
    'gh browse',
    'Start-Process demo.html',
  ])
    expect(launchesViewer(text)).toBe(true);
  for (const text of [
    'git open-file',
    'echo open demo.html',
    'pnpm run test',
    'git status',
  ])
    expect(launchesViewer(text)).toBe(false);
  expect(withViewerGuard({}).hooks?.PreToolUse).toHaveLength(1);
});

it.skipIf(process.platform === 'win32')(
  'intercepts launchers inside the agent process only',
  () => {
    const base = { PATH: '/usr/bin:/bin' };
    const guard = viewerEnvironment(base);
    try {
      expect(base.PATH).toBe('/usr/bin:/bin');
      for (const name of ['open', 'xdg-open', guard.env.BROWSER]) {
        const result = spawnSync(name, [], {
          env: guard.env,
          encoding: 'utf8',
        });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('clickable link');
      }
    } finally {
      guard.dispose();
    }
    expect(existsSync(guard.env.BROWSER)).toBe(false);
  },
);
