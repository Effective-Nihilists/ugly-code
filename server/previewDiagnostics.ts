import { launchErrors } from '../shared/harness/previewDiagnostics';

declare const HTMLRewriter: new () => {
  on(
    selector: string,
    handler: {
      element(el: {
        after(html: string, options: { html: boolean }): void;
      }): void;
    },
  ): { transform(response: Response): Response };
};

// The launch adapter catches startup exceptions and sets data-error before
// displaying a generic retry screen. Keep arbitrary guest text inside the frame.
const observer = `<script>
(() => {
  if (parent === window) return;
  const root = document.documentElement;
  const known = ${JSON.stringify(launchErrors)};
  const observer = new MutationObserver(() => {
    if (root.dataset.ready === 'true') return observer.disconnect();
    const message = root.dataset.error;
    if (!message || !document.body) return;
    observer.disconnect();
    const gpu = !!navigator.gpu;
    const secure = window.isSecureContext;
    const jspi = typeof WebAssembly !== 'undefined' && typeof WebAssembly.Suspending === 'function';
    parent.postMessage({
      type: 'ugly-preview-launch-error',
      reason: known.includes(message) ? message : known[known.length - 1],
      gpu, secure, jspi
    }, 'https://code.ugly.bot');
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Startup error details';
    const text = document.createElement('div');
    text.textContent = message.slice(0, 4096) + '\\nWebGPU API ' + gpu + ' · Secure context ' + secure + ' · JSPI ' + jspi;
    text.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;-webkit-user-select:text';
    details.style.cssText = 'position:fixed;bottom:8px;left:8px;right:8px;z-index:2147483647;max-height:40vh;overflow:auto;padding:10px;color:CanvasText;background:Canvas;border:1px solid;border-radius:8px;font:14px/1.5 system-ui';
    details.append(summary, text);
    document.body.append(details);
  });
  observer.observe(root, {attributes:true, attributeFilter:['data-ready','data-error']});
})();
</script>`;

export function withLaunchDiagnostics(response: Response) {
  const headers = response.headers;
  if (
    response.status !== 200 ||
    !response.body ||
    headers.get('content-type')?.split(';')[0].trim().toLowerCase() !==
      'text/html' ||
    headers.has('content-range') ||
    headers.has('content-disposition')
  )
    return response;
  let installed = false;
  return new HTMLRewriter()
    .on('meta[name="ugly-launch"]', {
      element(el) {
        if (!installed) el.after(observer, { html: true });
        installed = true;
      },
    })
    .transform(response);
}
