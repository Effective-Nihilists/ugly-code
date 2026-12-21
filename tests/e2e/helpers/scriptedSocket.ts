import type { Page } from '@playwright/test';

// Scripted native sessions use a synthetic user. Keep the corresponding app
// handshake local too, so the session can render on a standalone Vite server.
export async function scriptedSocket(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.assign(window, { __UGLY_TEST_MODE__: true });
  });
  await page.routeWebSocket(
    /^wss?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/rpc(\?|$)/,
    (socket) => {
      socket.onMessage((raw) => {
        const message = JSON.parse(raw.toString()) as {
          type: string;
          id?: string;
        };
        if (message.type === 'ping') {
          socket.send(JSON.stringify({ type: 'pong' }));
          return;
        }
        if (message.type === 'auth') {
          socket.send(
            JSON.stringify({
              type: 'response',
              id: message.id,
              data: { user: { _id: 'u' } },
            }),
          );
          socket.send(JSON.stringify({ type: 'ready' }));
        }
      });
    },
  );
}
