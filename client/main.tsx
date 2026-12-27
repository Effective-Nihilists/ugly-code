import { bootstrapApp, initClientLogger } from 'ugly-app/client';
import { requests } from '../shared/api';
import en from '../shared/lang/en';
import { stringsDef } from '../shared/strings';
import { RouterProvider, RouterView } from './router';
import { ActivitySpinner } from './ActivitySpinner';
import './styles.css';

// Ship the studio renderer's console.error/warn + uncaught errors/rejections to
// the errorLog (→ code.ugly.bot Postgres/D1, queryable via `ugly-app errors`).
// bootstrapApp does NOT install this, so without it EVERY studio console.error —
// the DB-panel telemetry, the dev-server failure tags, all 60+ of them — was
// written to the local console and dropped, never reaching the logs. That made
// remote/other-machine failures undebuggable without a screenshot. Install first,
// before bootstrap, so even boot-time errors are captured.
initClientLogger();

// Delegation also covers streamed Markdown, lazy pages and popup portals.
function describeLink(event: Event): void {
  const link =
    event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!(link instanceof HTMLAnchorElement)) return;
  if (link.dataset.localFile) {
    link.title =
      'Open local file · ' + link.dataset.localFile + '\n' + link.href;
    return;
  }
  const label =
    (link.getAttribute('aria-label') ?? link.textContent).trim() || 'Link';
  const action = link.hasAttribute('download')
    ? 'Download'
    : link.target === '_blank'
      ? 'Open in new tab'
      : link.protocol === 'mailto:'
        ? 'Compose email'
        : link.protocol === 'tel:'
          ? 'Call'
          : 'Open';
  link.title = action + ' · ' + label + '\n' + link.href;
}
if (typeof document !== 'undefined') {
  document.addEventListener('mouseover', describeLink);
  document.addEventListener('focusin', describeLink);
}

bootstrapApp({
  reconnecting: (
    <div
      data-id="code-reconnecting"
      role="status"
      style={{
        minHeight: '100dvh',
        display: 'grid',
        placeContent: 'center',
        justifyItems: 'center',
        gap: 12,
      }}
    >
      <ActivitySpinner size={28} />
      Reconnecting to Ugly Code…
    </div>
  ),
  requests,
  RouterProvider,
  render: () => <RouterView />,
  strings: {
    defaultLang: stringsDef.defaultLang,
    langs: stringsDef.langs,
    defaultTable: en as unknown as Record<string, string>,
    loadTable: async (lang) => {
      const mod = (await import(`../shared/lang/${lang}.ts`)) as {
        default: Record<string, string>;
      };
      return mod.default;
    },
  },
});
