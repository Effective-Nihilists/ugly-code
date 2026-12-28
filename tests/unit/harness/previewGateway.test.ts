import { JSDOM } from 'jsdom';
import { WebSocketServer } from 'ws';
import { it, expect } from 'vitest';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { bridgePreview } from '../../../client/harness/remote/previewHost';
import { HostGrant, previewOrigin } from '../../../shared/harness/preview';

it('leases an isolated preview and streams a real local site through a Worker socket', async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: `
 import {previewRoute,registerPreview} from './server/previewGateway';
 export {PreviewDO} from './server/previewGateway';
 export default { async fetch(r,env){
  if(new URL(r.url).hostname==='fixture.invalid')return Response.json(await registerPreview(env));
  return previewRoute(r,env)??new Response(null,{status:404});
 }};
 `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: 'esm',
    write: false,
    platform: 'browser',
  });
  const mf = new Miniflare({
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: '2026-01-01',
    durableObjects: { PREVIEW: 'PreviewDO' },
  });
  const server = createServer((req, res) => {
    if (req.url === '/launch' || req.url === '/plain') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(
        req.url === '/launch'
          ? '<!doctype html><meta name="ugly-launch"><body>Retry</body>'
          : '<p>Plain</p>',
      );
      return;
    }
    if (req.url === '/site.wasm') {
      res.writeHead(200, {
        'Content-Type': 'application/wasm',
        'Ugly-Json-Post': '/api/ink',
        'Ugly-Binary-Post': '/api/upload',
        'Ugly-Long-Requests': '1',
        'Ugly-Login': 'private',
        'Set-Cookie': 'secret=1',
      });
      res.end(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
      return;
    }
    if (req.url === '/api/ink') {
      if (
        req.method !== 'POST' ||
        req.headers.origin !== 'http://' + req.headers.host ||
        req.headers['sec-fetch-site'] !== 'same-origin' ||
        req.headers['content-type'] !== 'application/json' ||
        req.headers.cookie ||
        req.headers.authorization
      ) {
        res.writeHead(403).end();
        return;
      }
      req.pipe(res);
      return;
    }
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/ok' });
      res.end();
      return;
    }
    if (req.url === '/escape') {
      res.writeHead(302, { location: 'https://example.com' });
      res.end();
      return;
    }
    if (req.url === '/large') {
      res.end(Buffer.alloc(350000, 42));
      return;
    }
    res.setHeader('Set-Cookie', 'sensitive=1');
    res.end(
      JSON.stringify({
        url: req.url,
        cookie: req.headers.cookie ?? null,
        auth: req.headers.authorization ?? null,
        method: req.method,
      }),
    );
  });
  const echo = new WebSocketServer({ server });
  echo.on('connection', (peer) => {
    peer.on('message', (data, binary) => {
      peer.send(data, { binary });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error();
    const grant = HostGrant.parse(
      await (await mf.dispatchFetch('https://fixture.invalid')).json(),
    );
    const origin = previewOrigin(grant.id),
      app = 'https://code.ugly.bot';
    expect(origin).toBe('https://' + grant.id + '-preview.ugly.bot');
    for (const hostname of [
      grant.id + '.preview.ugly.bot',
      'bad-preview.ugly.bot',
      'nested.' + grant.id + '-preview.ugly.bot',
    ]) {
      expect((await mf.dispatchFetch('https://' + hostname)).status).toBe(403);
    }
    expect((await mf.dispatchFetch(app)).status).toBe(404);
    const host = await mf.dispatchFetch(app + '/_desktop-preview/' + grant.id, {
      headers: {
        upgrade: 'websocket',
        authorization: 'Bearer ' + grant.hostKey,
      },
    });
    expect(host.status).toBe(101);
    const ws = host.webSocket!;
    ws.accept();
    bridgePreview(
      ws as unknown as Parameters<typeof bridgePreview>[0],
      new URL('http://127.0.0.1:' + addr.port),
      origin,
    );
    expect((await mf.dispatchFetch(origin)).status).toBe(403);
    const login = () =>
      mf.dispatchFetch(origin + '/_preview-start', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'origin': app,
        },
        body: new URLSearchParams({
          path: '/deep?x=2',
          ticket: grant.ticket,
        }).toString(),
        redirect: 'manual',
      });
    const response = await login();
    expect(response.status).toBe(303);
    expect((await login()).status).toBe(403);
    const cookie = response.headers.get('set-cookie')!.split(';')[0];
    const get = (path: string) =>
      mf.dispatchFetch(origin + path, {
        headers: { cookie, authorization: 'private' },
        redirect: 'manual',
      });
    const iframe = async (path: string) =>
      (
        await mf.dispatchFetch(origin + path, {
          headers: {
            cookie,
            'sec-fetch-dest': 'iframe',
            'sec-fetch-site': 'same-site',
          },
        })
      ).text();
    expect(await iframe('/plain')).toBe('<p>Plain</p>');
    expect(await (await get('/launch')).text()).not.toContain('<script>');
    const launch = await iframe('/launch');
    expect(launch).toContain('<script>');
    for (const message of ['WebGPU unavailable', '<img src=x> private']) {
      const { window } = new JSDOM(launch, {
        runScripts: 'outside-only',
        url: origin,
      });
      const reports: unknown[] = [];
      try {
        Object.defineProperty(window, 'parent', {
          value: { postMessage: (...args: unknown[]) => reports.push(args) },
        });
        Object.defineProperty(window, 'isSecureContext', { value: true });
        Object.defineProperty(window.navigator, 'gpu', { value: {} });
        window.eval(window.document.querySelector('script')!.textContent!);
        window.document.documentElement.dataset.error = message;
        await Promise.resolve();
        expect(window.document.querySelector('details')?.textContent).toContain(
          message,
        );
        expect(window.document.querySelector('img')).toBeNull();
        expect(reports).toEqual([
          [
            {
              type: 'ugly-preview-launch-error',
              reason: message.startsWith('<') ? 'Other startup error' : message,
              gpu: true,
              secure: true,
              jspi: expect.any(Boolean),
            },
            app,
          ],
        ]);
      } finally {
        window.close();
      }
    }
    const wasm = await get('/site.wasm');
    expect(wasm.headers.get('ugly-json-post')).toBe('/api/ink');
    expect(wasm.headers.get('ugly-binary-post')).toBe('/api/upload');
    expect(wasm.headers.get('ugly-long-requests')).toBe('1');
    expect(wasm.headers.has('ugly-login')).toBe(false);
    expect(wasm.headers.has('set-cookie')).toBe(false);
    await wasm.arrayBuffer();
    const post = (site: string, source = origin) =>
      mf.dispatchFetch(origin + '/api/ink', {
        method: 'POST',
        headers: {
          cookie,
          'origin': source,
          'sec-fetch-site': site,
          'content-type': 'application/json',
          'authorization': 'private',
        },
        body: '{"chapter":1}',
      });
    const result = await post('same-origin');
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ chapter: 1 });
    expect((await post('cross-site')).status).toBe(403);
    expect((await post('same-origin', app)).status).toBe(403);
    const oversized = await mf.dispatchFetch(origin + '/api/ink', {
      method: 'POST',
      headers: {
        cookie,
        origin,
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
      },
      body: 'a'.repeat(256 * 1024 + 1),
    });
    expect(oversized.status).toBe(413);
    const page = await get('/deep?x=2');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain(
      "connect-src 'self' wss://" + grant.id + '-preview.ugly.bot',
    );
    expect(page.headers.has('set-cookie')).toBe(false);
    expect(await page.json()).toEqual({
      url: '/deep?x=2',
      cookie: null,
      auth: null,
      method: 'GET',
    });
    expect((await get('/redirect')).headers.get('location')).toBe(
      origin + '/ok',
    );
    expect((await get('/escape')).status).toBe(502);
    expect((await (await get('/large')).arrayBuffer()).byteLength).toBe(350000);
    expect(
      (
        await mf.dispatchFetch(origin, {
          method: 'POST',
          headers: { cookie, origin: 'https://other.invalid' },
        })
      ).status,
    ).toBe(403);
    const socket = await mf.dispatchFetch(origin + '/hmr', {
      headers: {
        cookie,
        origin,
        'upgrade': 'websocket',
        'sec-websocket-protocol': 'vite-hmr',
      },
    });
    expect(socket.status).toBe(101);
    expect(socket.headers.get('sec-websocket-protocol')).toBe('vite-hmr');
    const client = socket.webSocket!;
    client.accept();
    const roundtrip = (value: string | ArrayBuffer) =>
      new Promise<unknown>((resolve) => {
        client.addEventListener(
          'message',
          (e) => {
            resolve(e.data);
          },
          { once: true },
        );
        client.send(value);
      });
    expect(await roundtrip('update')).toBe('update');
    expect(
      new Uint8Array(
        (await roundtrip(new Uint8Array([1, 2]).buffer)) as ArrayBuffer,
      ),
    ).toEqual(new Uint8Array([1, 2]));
    client.close();
    ws.close();
  } finally {
    for (const peer of echo.clients) peer.terminate();
    echo.close();
    server.closeAllConnections();
    server.close();
    await mf.dispose();
  }
});
