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
) {
  let svg = value.trim();
  if (kind === 'Mermaid') {
    const { render } = await import('mermaid');
    signal.throwIfAborted();
    svg = (await render('chart' + crypto.randomUUID(), value)).svg;
  } else if (kind === 'Graphviz') {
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
  // An image never mounts model-supplied markup into the document. A data URL
  // also avoids a same-origin blob document if opened outside the image.
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
