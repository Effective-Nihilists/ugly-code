import { findPaths, type PathMatch } from '../assets/pathMatch';
import { loopbackUrl } from '../../../shared/harness/preview';

// Local paths cannot be stat'ed on a phone. Resolve only on an explicit tap.
// Keep URL tokens intact so path matching cannot turn one part into a file.
export function remoteLinks(text: string): PathMatch[] {
  const matches: PathMatch[] = [];
  const spans: { start: number; end: number }[] = [];
  for (const m of text.matchAll(
    /(?:\b(?:https?|file):\/\/|\b(?:localhost|127\.0\.0\.1):\d+)[^\s`<>"']*/gi,
  )) {
    const token = m[0].replace(/[.,;!?)\]}]+$/, '');
    const start = m.index,
      end = start + token.length;
    spans.push({ start, end });
    const web = token.includes('://') ? token : 'http://' + token;
    if (loopbackUrl(web)) matches.push({ start, end, path: web });
    else if (/^file:\/\/(?:localhost)?\//i.test(token)) {
      try {
        matches.push({
          start,
          end,
          path: decodeURIComponent(
            token.replace(/^file:\/\/(?:localhost)?/i, ''),
          ),
        });
      } catch {
        /* Leave malformed links selectable. */
      }
    }
  }
  let i = 0;
  for (const m of findPaths(text)) {
    while (i < spans.length && spans[i].end <= m.start) i++;
    if (i < spans.length && spans[i].start < m.end) continue;
    const suffix = /^(?::\d+){1,2}/.exec(text.slice(m.end))?.[0] ?? '';
    matches.push({ ...m, end: m.end + suffix.length, path: m.path + suffix });
  }
  return matches.sort((a, b) => a.start - b.start);
}
