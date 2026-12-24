import { harnessColors, SANS, type HarnessMode } from './theme';

export interface Drawing {
  src: string;
  width?: number;
  height?: number;
  horizontal?: boolean;
}
export interface Drawings {
  original: Drawing;
  alternate?: Drawing;
}
export type LayoutChoice = 'auto' | 'original' | 'vertical' | 'horizontal';

export function chooseDrawing(
  drawings: Drawings,
  layout: LayoutChoice,
  width: number,
  height: number,
) {
  const { original, alternate } = drawings;
  if (!alternate || layout === 'original') return original;
  if (layout !== 'auto')
    return original.horizontal === (layout === 'horizontal')
      ? original
      : alternate;
  const fit = (d: Drawing) =>
    Math.min(1, width / (d.width ?? 1), height / (d.height ?? 1));
  // Keep the authored direction on ties and avoid flipping at subpixel boundaries.
  return fit(alternate) > fit(original) * 1.05 ? alternate : original;
}

export function flowchartDirection(source: string) {
  // Restrict changes to the top-level declaration, never nested directions or labels.
  const match =
    /^((?:\s*---\s*\n[\s\S]*?\n---[ \t]*\r?\n)?(?:\s*%%[^\n]*\n)*\s*(?:flowchart|graph)\s+)(LR|RL|TB|TD|BT)\b/.exec(
      source,
    );
  if (!match) return;
  const direction = match[2];
  const other =
    direction === 'LR'
      ? 'TD'
      : direction === 'RL'
        ? 'BT'
        : direction === 'BT'
          ? 'RL'
          : 'LR';
  return {
    horizontal: direction === 'LR' || direction === 'RL',
    source: match[1] + other + source.slice(match[0].length),
  };
}

function svgUrl(svg: string) {
  // Keep untrusted SVG in an image context, never in the page DOM.
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

async function mermaidDrawings(
  value: string,
  mode: HarnessMode,
  signal: AbortSignal,
): Promise<Drawings> {
  const { render } = await import('mermaid');
  const c = harnessColors[mode];
  const direction = flowchartDirection(value);
  const draw = async (
    source: string,
    horizontal?: boolean,
  ): Promise<Drawing> => {
    signal.throwIfAborted();
    const { svg } = await render('chart' + crypto.randomUUID(), source, {
      config: {
        theme: 'base',
        themeVariables: {
          darkMode: mode === 'dark',
          background: c.bg,
          fontFamily: SANS,
          primaryColor: c.accentSoft,
          primaryTextColor: c.text,
          primaryBorderColor: c.accent,
          secondaryColor: c.raised,
          secondaryTextColor: c.text,
          secondaryBorderColor: c.muted,
          tertiaryColor: c.surface,
          tertiaryTextColor: c.text,
          tertiaryBorderColor: c.line,
          textColor: c.text,
          nodeTextColor: c.text,
          lineColor: c.muted,
          edgeLabelBackground: c.bg,
          clusterBkg: c.raised,
          clusterBorder: c.line,
          titleColor: c.text,
        },
      },
    });
    const bounds = /\bviewBox="([^"]+)"/
      .exec(svg)?.[1]
      .trim()
      .split(/[ ,]+/)
      .map(Number);
    if (!bounds || !(bounds[2] > 0 && bounds[3] > 0))
      return { src: svgUrl(svg) };
    const [, , width, height] = bounds;
    // SVG width="100%" otherwise stretches a narrow chart to the chat width.
    const sized = svg.replace(
      /^<svg\b[^>]*>/,
      (tag) =>
        tag.replace(/\s(?:width|height)="[^"]*"/g, '').slice(0, -1) +
        ` width="${width}" height="${height}">`,
    );
    return { src: svgUrl(sized), width, height, horizontal };
  };
  const original = await draw(value, direction?.horizontal);
  if (!direction || !original.width) return { original };
  try {
    const alternate = await draw(direction.source, !direction.horizontal);
    if (alternate.width) return { original, alternate };
  } catch {
    signal.throwIfAborted();
  }
  return { original };
}
export type DiagramKind = 'Mermaid' | 'Graphviz' | 'SVG';

async function graphviz(value: string, signal: AbortSignal): Promise<string> {
  // Inline the worker in a lazy chunk so it also works from the production CDN.
  const { default: Layout } = await import('./graphviz.worker?worker&inline');
  signal.throwIfAborted();
  const worker = new Layout();
  let timer: number | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      const fail = () => {
        reject(new Error('Graphviz layout failed'));
      };
      signal.addEventListener('abort', fail, { once: true });
      worker.onerror = fail;
      worker.onmessage = ({ data }: MessageEvent<string | null>) => {
        if (data) resolve(data);
        else fail();
      };
      timer = window.setTimeout(fail, 10000);
      worker.postMessage(value);
    });
  } finally {
    window.clearTimeout(timer);
    worker.terminate();
  }
}

export async function diagramImage(
  kind: DiagramKind,
  value: string,
  signal: AbortSignal,
  mode: HarnessMode,
): Promise<Drawings> {
  let svg = value.trim();
  if (kind === 'Mermaid') return mermaidDrawings(value, mode, signal);
  if (kind === 'Graphviz') {
    svg = await graphviz(value, signal);
  } else {
    // SVG copied from HTML commonly omits its standalone XML namespace.
    if (!/^(?:<\?xml[^>]*>\s*)?<svg[\s>]/.test(svg))
      throw new Error('Expected SVG');
    svg = svg.replace(
      /<svg(?![^>]*\sxmlns\s*=)/,
      '<svg xmlns="http://www.w3.org/2000/svg"',
    );
  }
  return { original: { src: svgUrl(svg) } };
}
