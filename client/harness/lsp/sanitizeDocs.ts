// The HTML @codemirror/lsp-client renders from a server's docs (hover, completion info,
// signature help). Servers quote source comments unescaped, so it is as hostile as the
// open repo, and this page can reach the file system. Only text markup passes: nothing
// that runs, loads a resource, or takes input. Loads with the editor, never the page.
// Highlighting runs before this, so its <span class> must survive. The one path that
// skips this, a hover's {language, value}, is escaped by lsp-client itself.
import DOMPurify, { type Config } from 'dompurify';

const CONFIG: Config = {
  ALLOWED_TAGS: [
    ...['a', 'b', 'br', 'code', 'del', 'em', 'i', 'ins', 'kbd', 'mark'],
    ...['p', 'pre', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup'],
    ...['u', 'var', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'blockquote'],
    ...['ul', 'ol', 'li', 'dl', 'dt', 'dd'],
    ...['table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td'],
  ],
  ALLOWED_ATTR: ['class', 'href'],
  ALLOW_ARIA_ATTR: false,
  ALLOW_DATA_ATTR: false,
  // The slashes matter: `https:x` is relative to a page that is itself https.
  ALLOWED_URI_REGEXP: /^(?:https?:\/\/|mailto:)/i,
};

// CodeMirror's generated highlight classes, lezer's, and marked's code block language.
// Any other class would let docs borrow the app's own styles (a full-screen overlay).
const CODE_CLASS = /^(?:\u037c|tok-|language-)/;

// An instance of our own, so the hook touches no other user of DOMPurify.
const purifier = DOMPurify(window);
purifier.addHook('afterSanitizeAttributes', (el) => {
  const classes = [...el.classList].filter((c) => CODE_CLASS.test(c));
  if (classes.length > 0) el.setAttribute('class', classes.join(' '));
  else el.removeAttribute('class');
  if (el.hasAttribute('href')) {
    el.setAttribute('target', '_blank');
    el.setAttribute('rel', 'noopener noreferrer');
  }
});

export function sanitizeDocs(html: string): string {
  // Unsupported, DOMPurify hands its input back untouched. Show nothing instead.
  if (!purifier.isSupported) return '';
  return purifier.sanitize(html, CONFIG);
}
