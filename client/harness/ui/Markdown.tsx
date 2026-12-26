// Assistant text as markdown: headings, emphasis, lists, tables, links, inline code
// and highlighted fenced code. Parsed with the framework's mdast parser and rendered
// as React, so path-looking spans in prose and inline code still become FileLinks
// (through LinkedText) once the turn has ended.
import { streamingMarkdown } from './streamingMarkdown';
import { InlineImage, InlineVideo } from './MediaPreview';
import {
  diagramImage,
  type DiagramKind,
  type Drawings,
} from './markdownDiagram';
import hljs from 'highlight.js/lib/common';
import React from 'react';
import {
  loadKatex,
  parseMarkdown,
  type MdastNode,
} from 'ugly-app/markdown/shared';
import { normalize } from '../../../shared/harness/paths';
import { assetKind } from '../assets/sessionAssets';
import { loadPreview } from '../native/loadPreview';
import { Button, Link } from 'ugly-app/client';
import { ImageHost, GeneratedImage } from './GeneratedImage';
import { GitReply } from '../../../shared/harness/gitWorkspace';
import { call } from '../index/folderClient';
import { callParsed } from '../remote/remoteSources';
import { pageRelay } from '../remote/remoteClient';
import { loopbackUrl } from '../../../shared/harness/preview';
import { FileLink, RemoteFileContext, useOpenFile } from './FileLink';
import { LinkedText } from './LinkedText';
import { MONO, useHarnessMode, v } from './theme';

interface Ctx {
  remote: boolean;
  cwd: string;
  epoch: number;
  definitions: ReadonlyMap<string, string>;
  inLink?: boolean;
  /** Turn path-looking spans into FileLinks (off while the turn still streams). */
  linkify: boolean;
  /** Folder of the markdown file being shown: its relative links and images resolve here. */
  base: string | undefined;
}

function GitHubDocument({
  href,
  cwd,
  children,
}: {
  href: string;
  cwd: string;
  children: React.ReactNode;
}) {
  const host = React.useContext(ImageHost);
  const computerId = host?.computerId;
  const remoteOpen = React.useContext(RemoteFileContext);
  const localOpen = useOpenFile(cwd);
  const [local, setLocal] = React.useState<string | null>();
  const queued = React.useRef(false);
  React.useEffect(() => {
    if (!cwd.startsWith('/')) {
      setLocal(null);
      return;
    }
    let active = true;
    setLocal(undefined);
    const payload = { op: 'resolveBlob', path: cwd, url: href };
    const lookup = computerId
      ? callParsed(
          pageRelay(),
          computerId,
          'gitWorkspace',
          { payload },
          GitReply,
        )
      : call(GitReply, 'gitWorkspace', payload);
    void lookup
      .then((result) => {
        if (active) setLocal(result.path ?? null);
      })
      .catch(() => {
        if (active) setLocal(null);
      });
    return () => {
      active = false;
      queued.current = false;
    };
  }, [computerId, cwd, href]);
  const open = (path: string) => {
    if (remoteOpen) remoteOpen(path);
    else localOpen(path);
  };
  // A plain click can arrive before the task finishes checking the checkout.
  // Preserve explicit URLs and modifier clicks throughout the lookup.
  React.useEffect(() => {
    if (local === undefined || !queued.current) return;
    queued.current = false;
    if (local) open(local);
    else window.open(href, '_blank', 'noopener,noreferrer');
  }, [local, href]);
  if (local !== null)
    return (
      <Link
        href={href}
        className="h-md-link"
        data-id="md-link"
        data-local-file={local}
        aria-busy={local === undefined}
        title={
          local
            ? 'Open local file · ' + local + '\n' + href
            : 'Checking local files…'
        }
        onClick={() => {
          if (local) open(local);
          else queued.current = true;
        }}
      >
        {children}
      </Link>
    );
  return (
    <a
      className="h-md-link"
      data-id="md-link"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
    </a>
  );
}

const WEB_URL = /^(?:https?:|mailto:|tel:|sms:|ftp:)/i;

function definitions(root: MdastNode): Map<string, string> {
  const urls = new Map<string, string>();
  function visit(n: MdastNode): void {
    if (n.type === 'definition' && !urls.has(n.identifier))
      urls.set(n.identifier, n.url);
    if ('children' in n) n.children.forEach(visit);
  }
  visit(root);
  return urls;
}
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Absolute path of a relative or absolute file reference in a markdown file at `baseDir`; null for web URLs, anchors and other schemes. */
export function resolveMdRef(url: string, baseDir: string): string | null {
  if (url === '' || url.startsWith('#') || url.startsWith('//')) return null;
  if (SCHEME.test(url)) return null;
  let p = url.replace(/[?#].*$/, '');
  if (p === '') return null;
  try {
    p = decodeURIComponent(p);
  } catch {
    /* keep it as written */
  }
  if (p.includes('\0')) return null;
  return normalize(p.startsWith('/') ? p : `${baseDir}/${p}`);
}

function Formula({
  value,
  display,
  fenced = false,
}: {
  value: string;
  display: boolean;
  fenced?: boolean;
}) {
  const [math, setMath] = React.useState('');
  const [source, toggle] = React.useState(false);
  React.useEffect(() => {
    let alive = true;
    if (value.length < 10000)
      void loadKatex()
        .then((katex) => {
          if (alive)
            setMath(
              katex.renderToString(value, {
                throwOnError: true,
                trust: false,
                output: 'mathml',
                displayMode: display,
                maxSize: 50,
              }),
            );
        })
        .catch(() => {
          // Keep source on a parse or load failure.
        });
    return () => {
      alive = false;
    };
  }, [value, display]);
  const result =
    math && !source ? (
      <span
        title={value}
        style={
          display
            ? { display: 'block', overflowX: 'auto', marginBlock: '0.75em' }
            : undefined
        }
        dangerouslySetInnerHTML={{ __html: math }}
      />
    ) : fenced ? (
      <CodeBlock value={value} />
    ) : (
      <code className="h-md-inline">{value}</code>
    );
  if (!fenced || !math) return result;
  return (
    <div>
      {result}
      <Button
        data-id="math-preview"
        variant="ghost"
        onClick={() => {
          toggle(!source);
        }}
      >
        {source ? 'Preview formula' : 'Show source'}
      </Button>
    </div>
  );
}

function Diagram({ value, kind }: { value: string; kind: DiagramKind }) {
  const [source, toggle] = React.useState(false);
  const mode = useHarnessMode();
  const [preview, setPreview] = React.useState<Drawings | null>();
  const tooLarge = value.length > (kind === 'SVG' ? 250000 : 30000);
  React.useEffect(() => {
    if (tooLarge) return;
    const controller = new AbortController();
    const { signal } = controller;
    void diagramImage(kind, value, signal, mode)
      .then((url) => {
        if (!signal.aborted) setPreview(url);
      })
      .catch(() => {
        if (!signal.aborted) setPreview(null);
      });
    return () => {
      controller.abort();
    };
  }, [value, kind, tooLarge, mode]);
  if (tooLarge || preview === null) return <CodeBlock value={value} />;
  return (
    <div>
      {source ? (
        <CodeBlock value={value} />
      ) : preview ? (
        <InlineImage
          drawings={preview}
          alt={kind + ' diagram'}
          download={kind.toLowerCase() + '.svg'}
          style={{ background: kind === 'Mermaid' ? 'transparent' : 'white' }}
          onError={() => {
            setPreview(null);
          }}
        />
      ) : (
        <span role="status">Rendering diagram…</span>
      )}
      <Button
        data-id="diagram-preview"
        variant="ghost"
        onClick={() => {
          toggle(!source);
        }}
      >
        {source ? 'Preview diagram' : 'Show source'}
      </Button>
    </div>
  );
}

function diagram(kind: DiagramKind, value: string) {
  return <Diagram key={kind + value} kind={kind} value={value} />;
}

function SharedImage({
  href,
  label,
  cwd,
  local,
}: {
  href: string;
  label: string;
  cwd: string;
  local: boolean;
}) {
  const video = assetKind(href.split(/[?#]/)[0]) === 'video';
  const [open, setOpen] = React.useState(false);
  const [error, fail] = React.useState(false);
  const remote = React.useContext(ImageHost);
  return (
    <span style={{ overflowWrap: 'anywhere' }}>
      {local ? (
        <FileLink path={href} cwd={cwd} label={label} />
      ) : (
        <a
          className="h-md-link"
          data-id="md-link"
          href={href}
          target="_blank"
          rel="noopener noreferrer"
        >
          {label}
        </a>
      )}
      {(!local || !remote) && (
        <Button
          data-id="preview-shared-image"
          variant="ghost"
          onClick={() => {
            setOpen(!open);
          }}
        >
          {video
            ? open
              ? 'Hide video'
              : 'Preview video'
            : open
              ? 'Hide image'
              : 'Preview image'}
        </Button>
      )}
      {open &&
        (local ? (
          <MdImage abs={href} alt={label} />
        ) : video ? (
          <InlineVideo src={href} alt={label} />
        ) : error ? (
          'Preview unavailable'
        ) : (
          <InlineImage
            className="h-md-img"
            alt={label}
            src={href}
            referrerPolicy="no-referrer"
            onError={() => {
              fail(true);
            }}
          />
        ))}
    </span>
  );
}

/** An image next to the markdown file, read through the native fs; its alt text until it loads. */
function MdImage({
  abs,
  alt,
  linked,
}: {
  abs: string;
  linked?: boolean;
  alt: string;
}): React.ReactElement {
  const host = React.useContext(ImageHost);
  const video = assetKind(abs) === 'video';
  const [url, setUrl] = React.useState<string | null>(null);
  React.useEffect(() => {
    let alive = true;
    let made: string | null = null;
    setUrl(null);
    if (host) return;
    void loadPreview(abs, video ? 'video' : 'image').then((r) => {
      if (r.type !== 'image' && r.type !== 'video') return;
      made = r.url;
      if (alive) setUrl(r.url);
      else URL.revokeObjectURL(r.url);
    });
    return () => {
      alive = false;
      if (made !== null) URL.revokeObjectURL(made);
    };
  }, [abs, video, host]);
  if (host)
    return !video && /\.(?:jpe?g|png|gif|webp)$/i.test(abs) ? (
      <GeneratedImage key={abs} path={abs} preview />
    ) : (
      <FileLink path={abs} label={alt} cwd="" />
    );
  return (
    <span data-id={`md-image-${abs}`}>
      {url !== null ? (
        linked ? (
          video ? (
            alt
          ) : (
            <img className="h-md-img" src={url} alt={alt} />
          )
        ) : video ? (
          <InlineVideo src={url} alt={alt} />
        ) : (
          <InlineImage className="h-md-img" src={url} alt={alt} />
        )
      ) : (
        alt
      )}
    </span>
  );
}

// Highlight.js token colours per mode, scoped to the markdown root.
const CSS = `
.h-md{font-size:var(--chat-size,15px);line-height:1.65;overflow-wrap:anywhere;min-width:0}
.h-md.h-md-compact{font-size:13px;line-height:1.5}
.h-md.h-md-compact h1{font-size:1.25em}.h-md.h-md-compact h2{font-size:1.15em}
.h-md.h-md-compact pre{padding:8px 10px;font-size:11.5px}
.h-md>:first-child{margin-top:0}.h-md>:last-child{margin-bottom:0}
.h-md p{margin:0 0 .75em}
.h-md h1,.h-md h2,.h-md h3,.h-md h4,.h-md h5,.h-md h6{margin:1.1em 0 .45em;line-height:1.3;font-weight:650}
.h-md h1{font-size:1.4em}.h-md h2{font-size:1.25em}.h-md h3{font-size:1.1em}.h-md h4,.h-md h5,.h-md h6{font-size:1em}
.h-md ul,.h-md ol{margin:0 0 .75em;padding-left:1.4em}
.h-md li{margin:.2em 0}.h-md li>p{margin:0 0 .3em}
.h-md li::marker{color:var(--h-muted)}
.h-md code.h-md-inline{font-family:${MONO};font-size:.88em;background:var(--h-raised);border-radius:6px;padding:.1em .38em}
.h-md pre{margin:0 0 .85em;padding:12px 14px;border-radius:12px;background:var(--h-raised);border:1px solid var(--h-line);overflow-x:auto;font-family:${MONO};font-size:var(--chat-code-size,12.5px);line-height:1.55;white-space:pre}
.h-md pre code{font-family:inherit}
.h-md a.h-md-link{color:var(--h-accent);text-decoration:underline;text-decoration-color:var(--h-line);text-underline-offset:3px}
.h-md blockquote{margin:0 0 .75em;padding:0 0 0 12px;border-left:3px solid var(--h-line);color:var(--h-muted)}
.h-md img.h-md-img{max-width:100%;height:auto;border-radius:6px;vertical-align:middle}
.h-md hr{border:0;border-top:1px solid var(--h-line);margin:1em 0}
.h-md .h-md-table{overflow-x:auto;margin:0 0 .85em}
.h-md table{border-collapse:collapse;font-size:14px}
.h-md th,.h-md td{border:1px solid var(--h-line);padding:6px 10px;vertical-align:top}
.h-md th{background:var(--h-raised);font-weight:600;text-align:left}
.h-md[data-mode=light] .hljs-keyword,.h-md[data-mode=light] .hljs-selector-tag,.h-md[data-mode=light] .hljs-built_in{color:#7C3AED}
.h-md[data-mode=light] .hljs-string,.h-md[data-mode=light] .hljs-attr,.h-md[data-mode=light] .hljs-regexp{color:#157A3A}
.h-md[data-mode=light] .hljs-number,.h-md[data-mode=light] .hljs-literal{color:#B45309}
.h-md[data-mode=light] .hljs-title,.h-md[data-mode=light] .hljs-function .hljs-title{color:#1D4ED8}
.h-md[data-mode=light] .hljs-type,.h-md[data-mode=light] .hljs-class .hljs-title{color:#0F766E}
.h-md[data-mode=light] .hljs-comment,.h-md[data-mode=light] .hljs-quote{color:#8A8A92;font-style:italic}
.h-md[data-mode=light] .hljs-meta,.h-md[data-mode=light] .hljs-tag,.h-md[data-mode=light] .hljs-name{color:#A14A06}
.h-md[data-mode=dark] .hljs-keyword,.h-md[data-mode=dark] .hljs-selector-tag,.h-md[data-mode=dark] .hljs-built_in{color:#C4B5FD}
.h-md[data-mode=dark] .hljs-string,.h-md[data-mode=dark] .hljs-attr,.h-md[data-mode=dark] .hljs-regexp{color:#86EFAC}
.h-md[data-mode=dark] .hljs-number,.h-md[data-mode=dark] .hljs-literal{color:#FCD34D}
.h-md[data-mode=dark] .hljs-title,.h-md[data-mode=dark] .hljs-function .hljs-title{color:#93C5FD}
.h-md[data-mode=dark] .hljs-type,.h-md[data-mode=dark] .hljs-class .hljs-title{color:#5EEAD4}
.h-md[data-mode=dark] .hljs-comment,.h-md[data-mode=dark] .hljs-quote{color:#8B8B94;font-style:italic}
.h-md[data-mode=dark] .hljs-meta,.h-md[data-mode=dark] .hljs-tag,.h-md[data-mode=dark] .hljs-name{color:#F5B454}
`;

let stylesInstalled = false;
function useMarkdownStyles(): void {
  React.useInsertionEffect(() => {
    if (stylesInstalled || typeof document === 'undefined') return;
    stylesInstalled = true;
    const el = document.createElement('style');
    el.dataset.harnessMarkdown = '';
    el.textContent = CSS;
    document.head.appendChild(el);
  }, []);
}

/** Plain text of a subtree (link labels, image alts). */
function plainText(n: MdastNode): string {
  if (n.type === 'image' || n.type === 'imageReference') return n.alt ?? '';
  if ('value' in n && typeof n.value === 'string') return n.value;
  if ('children' in n)
    return n.children.map((c: MdastNode) => plainText(c)).join('');
  return '';
}

/** Highlighted HTML for a code block, or null to show it as plain text. Highlight.js escapes the source. */
function highlighted(code: string, lang: string | undefined): string | null {
  if (lang === undefined || code.length > 200_000) return null;
  const id = lang.toLowerCase();
  if (hljs.getLanguage(id) === undefined) return null;
  try {
    return hljs.highlight(code, { language: id, ignoreIllegals: true }).value;
  } catch {
    return null;
  }
}

function CodeBlock({
  value,
  lang,
}: {
  value: string;
  lang?: string;
}): React.ReactElement {
  const html = React.useMemo(() => highlighted(value, lang), [value, lang]);
  return (
    <pre data-id="md-code-block">
      {html !== null ? (
        <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <code>{value}</code>
      )}
    </pre>
  );
}

// The framework parser prioritizes display math, sometimes leaving earlier
// inline delimiters in a text node. Recover them only in prose, never code.
function mathChildren(children: MdastNode[]): MdastNode[] {
  const result: MdastNode[] = [];
  let consumedDollar = false;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.type !== 'text') {
      result.push(child);
      continue;
    }
    const text = consumedDollar ? child.value.slice(1) : child.value;
    consumedDollar = false;
    // GitHub's $`...`$ form keeps Markdown punctuation out of the formula.
    const code = children.at(i + 1);
    const end = children.at(i + 2);
    if (
      text.endsWith('$') &&
      code?.type === 'inlineCode' &&
      end?.type === 'text' &&
      end.value.startsWith('$')
    ) {
      result.push(
        { type: 'text', value: text.slice(0, -1) },
        { type: 'latex', value: code.value, displayMode: false },
      );
      consumedDollar = true;
      i++;
      continue;
    }
    const delimiters =
      /\\\[([\s\S]+?)\\\]|\$\$([^$]+?)\$\$|\\\((.+?)\\\)|(?<!\$)\$(?![\s$])([^\n$]*?[^\s$])\$(?![\d$])/g;
    let start = 0;
    for (const match of text.matchAll(delimiters)) {
      if (match.index > start)
        result.push({ type: 'text', value: text.slice(start, match.index) });
      result.push({
        type: 'latex',
        value: match.slice(1).join('').trim(),
        displayMode: !!(match[1] || match[2]),
      });
      start = match.index + match[0].length;
    }
    if (!start && text === child.value) result.push(child);
    else if (start < text.length)
      result.push({ type: 'text', value: text.slice(start) });
  }
  return result;
}

function kids(n: MdastNode, ctx: Ctx): React.ReactNode {
  if (!('children' in n)) return null;
  return mathChildren(n.children).map((c: MdastNode, i: number) => (
    <Node key={i} node={c} ctx={ctx} />
  ));
}

// Codex emits a private-use marker for an interactive local artifact.
// Reuse the HTML preview so opening it stays an explicit user action.
function visualization(text: string): string | null {
  const match = /^\uE200visualize\uE202(.+)\uE201$/u.exec(text);
  if (!match) return null;
  try {
    const payload: unknown = JSON.parse(match[1]);
    if (
      payload &&
      typeof payload === 'object' &&
      'path' in payload &&
      typeof payload.path === 'string' &&
      /^\/(?!\/).+\.html?$/i.test(payload.path)
    )
      return payload.path;
  } catch {
    // Leave unrecognized markup as plain text.
  }
  return null;
}

function Node({
  node,
  ctx,
}: {
  node: MdastNode;
  ctx: Ctx;
}): React.ReactElement | null {
  const n = node;
  switch (n.type) {
    case 'root':
      return <>{kids(n, ctx)}</>;
    case 'paragraph': {
      // CommonMark splits single-line SVG into inline HTML nodes.
      const first = n.children.at(0);
      if (
        first?.type === 'html' &&
        /^<svg[\s>]/.test(first.value) &&
        n.children.every((c) => c.type === 'html' || c.type === 'text')
      ) {
        const svg = plainText(n);
        if (/<\/svg>\s*$/.test(svg)) return diagram('SVG', svg);
      }
      return <p>{kids(n, ctx)}</p>;
    }
    case 'heading': {
      const H = `h${n.depth}` as const;
      return <H>{kids(n, ctx)}</H>;
    }
    case 'text': {
      if (ctx.inLink) return <>{n.value}</>;
      const path = ctx.base === undefined ? visualization(n.value) : null;
      if (path)
        return (
          <FileLink
            path={path}
            cwd={ctx.cwd}
            label={`Open visualization · ${path.split('/').pop()}`}
          />
        );
      return ctx.linkify ? (
        <LinkedText text={n.value} cwd={ctx.cwd} epoch={ctx.epoch} />
      ) : (
        <>{n.value}</>
      );
    }
    case 'strong':
      return <strong>{kids(n, ctx)}</strong>;
    case 'emphasis':
      return <em>{kids(n, ctx)}</em>;
    case 'delete':
      return <del>{kids(n, ctx)}</del>;
    case 'inlineCode':
      return (
        <code className="h-md-inline">
          {ctx.linkify ? (
            <LinkedText text={n.value} cwd={ctx.cwd} epoch={ctx.epoch} />
          ) : (
            n.value
          )}
        </code>
      );
    case 'break':
      return <br />;
    case 'code': {
      const lang = n.lang?.toLowerCase();
      if (
        lang === 'math' ||
        lang === 'latex' ||
        lang === 'tex' ||
        lang === 'katex'
      )
        return <Formula key={n.value} value={n.value} display fenced />;
      if (lang === 'svg') return diagram('SVG', n.value);
      if (lang === 'mermaid' || lang === 'mmd')
        return diagram('Mermaid', n.value);
      if (lang === 'dot' || lang === 'graphviz')
        return diagram('Graphviz', n.value);
      return (
        <CodeBlock value={n.value} {...(n.lang ? { lang: n.lang } : {})} />
      );
    }
    case 'mermaid':
      return diagram('Mermaid', n.value);
    case 'latex':
      return (
        <Formula
          key={String(n.displayMode) + n.value}
          value={n.value}
          display={n.displayMode}
        />
      );
    case 'blockquote':
    case 'callout':
      return <blockquote>{kids(n, ctx)}</blockquote>;
    case 'list':
      return n.ordered === true ? (
        <ol
          {...(n.start !== undefined && n.start !== 1
            ? { start: n.start }
            : {})}
        >
          {kids(n, ctx)}
        </ol>
      ) : (
        <ul>{kids(n, ctx)}</ul>
      );
    case 'listItem': {
      // A tight list item's paragraphs render inline, like GitHub does.
      const tight = n.spread !== true;
      const box = n.checked === true ? '☑ ' : n.checked === false ? '☐ ' : null;
      return (
        <li>
          {box}
          {tight
            ? n.children.map((c, i) =>
                c.type === 'paragraph' ? (
                  <React.Fragment key={i}>{kids(c, ctx)}</React.Fragment>
                ) : (
                  <Node key={i} node={c} ctx={ctx} />
                ),
              )
            : kids(n, ctx)}
        </li>
      );
    }
    case 'thematicBreak':
      return <hr />;
    case 'table': {
      const [head, ...body] = n.children;
      const align = n.align ?? [];
      const cells = (row: typeof head, Tag: 'th' | 'td'): React.ReactNode =>
        row.children.map((c, i) => (
          <Tag key={i} style={align[i] ? { textAlign: align[i] } : undefined}>
            {kids(c, ctx)}
          </Tag>
        ));
      return (
        <div className="h-md-table">
          <table>
            {n.children.length > 0 && (
              <thead>
                <tr>{cells(head, 'th')}</tr>
              </thead>
            )}
            <tbody>
              {body.map((r, i) => (
                <tr key={i}>{cells(r, 'td')}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case 'link':
    case 'linkReference':
    case 'image':
    case 'imageReference': {
      const url =
        'url' in n ? n.url : (ctx.definitions.get(n.identifier) ?? '');
      const image = n.type === 'image' || n.type === 'imageReference';
      const label = plainText(n).trim() || url || 'Empty link';
      if (image && ctx.base !== undefined) {
        const abs = resolveMdRef(url, ctx.base);
        if (
          abs !== null &&
          (assetKind(abs) === 'image' || assetKind(abs) === 'video')
        )
          return <MdImage abs={abs} alt={label} linked={ctx.inLink} />;
      }
      if (ctx.inLink) return <>{label}</>;
      const href = url.startsWith('//') ? 'https:' + url : url;
      if (
        image &&
        ctx.base === undefined &&
        !(ctx.remote && loopbackUrl(href))
      ) {
        if (/^https?:\/\//i.test(href))
          return (
            <SharedImage
              key={href}
              href={href}
              label={label}
              cwd={ctx.cwd}
              local={false}
            />
          );
        const abs = resolveMdRef(
          url.replace(/^file:\/\/(?:localhost)?(?=\/)/i, ''),
          ctx.cwd,
        );
        if (abs && (assetKind(abs) === 'image' || assetKind(abs) === 'video'))
          return (
            <SharedImage
              key={abs}
              href={abs}
              label={label}
              cwd={ctx.cwd}
              local
            />
          );
      }
      if (
        !image &&
        plainText(n).trim() !== href &&
        /^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\//i.test(href)
      ) {
        return (
          <GitHubDocument key={ctx.cwd + href} href={href} cwd={ctx.cwd}>
            {plainText(n).trim()
              ? kids(n, { ...ctx, linkify: false, inLink: true })
              : label}
          </GitHubDocument>
        );
      }
      if (WEB_URL.test(href)) {
        return (
          <a
            className="h-md-link"
            data-id="md-link"
            href={href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {image || !plainText(n).trim()
              ? label
              : kids(n, { ...ctx, linkify: false, inLink: true })}
          </a>
        );
      }
      // Explicit destinations don't need the heuristics used for paths in prose.
      const path = url.replace(/^file:\/\/(?:localhost)?(?=\/)/i, '');
      const abs = resolveMdRef(path, ctx.base ?? ctx.cwd);
      if (abs !== null && !path.startsWith('~/'))
        return (
          <FileLink
            hash={
              /\.html?$/i.test(abs)
                ? (/#.*$/.exec(path)?.[0] ?? '')
                : (/#L\d+(?:C\d+)?(?:-L?\d+)?$/i.exec(path)?.[0] ?? '')
            }
            path={
              abs +
              (ctx.remote && !/\.html?$/i.test(abs)
                ? (/#L\d+(?:C\d+)?(?:-L?\d+)?$/i.exec(path)?.[0] ?? '')
                : '')
            }
            cwd={ctx.cwd}
            label={label}
          />
        );
      // Keep unfamiliar and executable schemes visible as selectable text.
      return (
        <span data-id="md-link-text" style={{ overflowWrap: 'anywhere' }}>
          {label}
          {url && label !== url ? ' (' + url + ')' : ''}
        </span>
      );
    }
    case 'html':
      if (/^<svg[\s>]/.test(n.value) && /<\/svg>\s*$/.test(n.value))
        return diagram('SVG', n.value);
      return <>{n.value}</>;
    case 'tableRow':
    case 'tableCell':
    case 'footnoteDefinition':
    case 'toggle':
      return <>{kids(n, ctx)}</>;
    default:
      return null;
  }
}

export function Markdown({
  text,
  cwd,
  epoch = 0,
  linkify = true,
  streaming = false,
  compact = false,
  base,
  'data-id': dataId,
}: {
  'text': string;
  'cwd': string;
  'epoch'?: number;
  'linkify'?: boolean;
  /** Repair an unclosed fence or emphasis on the last line while text streams in. */
  'streaming'?: boolean;
  /** Smaller type for the hover card. */
  'compact'?: boolean;
  /** Folder of the markdown file shown, for its relative links and images. */
  'base'?: string;
  'data-id'?: string;
}): React.ReactElement {
  useMarkdownStyles();
  const remote = !!React.useContext(RemoteFileContext);
  const mode = useHarnessMode();
  const visible = React.useMemo(
    () => (streaming ? streamingMarkdown(text) : text),
    [text, streaming],
  );
  const ast = React.useMemo(
    () => parseMarkdown(visible, { streaming }),
    [visible, streaming],
  );
  const ctx = React.useMemo<Ctx>(
    () => ({
      cwd,
      epoch,
      linkify: linkify || (remote && !streaming),
      base,
      remote,
      definitions: definitions(ast),
    }),
    [cwd, epoch, linkify, base, ast, remote, streaming],
  );
  const content = React.useMemo(
    () => <Node node={ast} ctx={ctx} />,
    [ast, ctx],
  );
  return (
    <div
      className={compact ? 'h-md h-md-compact' : 'h-md'}
      data-mode={mode}
      {...(dataId !== undefined ? { 'data-id': dataId } : {})}
      style={{ color: v('text') }}
    >
      {content}
    </div>
  );
}
