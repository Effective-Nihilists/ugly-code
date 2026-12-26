import { isInside, normalize } from '../../../shared/harness/paths';
import { inlineHtmlAssets } from './htmlInline';

type Read = (abs: string) => Promise<Uint8Array | null>;
export interface HtmlPage {
  path: string;
  hash: string;
}

function sibling(path: string, href: string): HtmlPage | null {
  const dir = path.slice(0, path.lastIndexOf('/'));
  const [raw] = href.split(/[?#]/);
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (!/\.html?$/i.test(name) || name.startsWith('/') || /[\\:\0]/.test(name))
    return null;
  const abs = normalize(dir + '/' + name);
  if (!isInside(abs, dir)) return null;
  return {
    path: abs,
    hash: href.includes('#') ? href.slice(href.indexOf('#')) : '',
  };
}

// Only follow literal, standalone forwarding scripts. Never evaluate page code here.
const redirect =
  /<script\s*>\s*(?:window\.)?location\.(?:replace|assign)\(\s*(["'])([^"'\n]+)\1\s*\)\s*;?\s*<\/script\s*>/i;
const anchor = /<a\s[^>]*?\bhref\s*=\s*(["'])([^"']+)\1/gi;

// Runs entirely inside the opaque-origin iframe. Storage is private to this
// document and disappears on reload. Never expose the application's storage.
const bootstrap = `
for (const name of ['localStorage','sessionStorage']) {
  try { if (window[name]) continue } catch {}
  const data=new Map();
  Object.defineProperty(window,name,{value:{
    get length(){return data.size},
    key(i){return Array.from(data.keys())[i] ?? null},
    getItem(k){return data.get(String(k)) ?? null},
    setItem(k,v){data.set(String(k),String(v))},
    removeItem(k){data.delete(String(k))},
    clear(){data.clear()}
  }});
}
`;
function literal(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c');
}

export async function htmlDocument(page: HtmlPage, source: string, read: Read) {
  let { path, hash } = page;
  let html = source;
  const visited = new Set([path]);
  for (let i = 0; i < 4; i++) {
    const match = redirect.exec(html);
    if (!match) break;
    const next = sibling(path, match[2]);
    if (!next) break;
    // Keep the fallback content if a forwarding target is missing or cyclic.
    html = html.replace(match[0], '');
    if (visited.has(next.path)) break;
    const bytes = await read(next.path).catch(() => null);
    if (!bytes) break;
    visited.add(next.path);
    html = new TextDecoder().decode(bytes);
    path = next.path;
    hash = next.hash;
  }
  const links = new Map<string, HtmlPage>();
  for (const m of html.matchAll(anchor)) {
    const next = sibling(path, m[2]);
    if (next) links.set(m[2], next);
  }
  const doc = await inlineHtmlAssets(html, path, read);
  const script = `<script>(()=>{${bootstrap}
    addEventListener('scroll',()=>parent.postMessage({previewScroll:scrollY},'*'),{passive:true});
    if (${literal(hash)}) location.hash=${literal(hash)};
    const links=new Set(${literal([...links.keys()])});
    document.addEventListener('click',event=>{
      if(!event.isTrusted || event.defaultPrevented || event.button!==0)return;
      const href=event.target.closest?.('a[href]')?.getAttribute('href');
      if(!href)return;
      if(href.startsWith('#')){event.preventDefault();location.hash=href;}
      else if(links.has(href)){event.preventDefault();parent.postMessage({previewLink:href},'*');}
    });
  })()</script>`;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(doc)?.[0] ?? '';
  return { html: doctype + script + doc.slice(doctype.length), links };
}
