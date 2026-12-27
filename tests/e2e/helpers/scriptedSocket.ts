import type { Page } from '@playwright/test';

// Scripted native sessions use a synthetic user. Keep the corresponding app
// handshake local too, so the session can render on a standalone Vite server.
export async function scriptedSocket(
  page: Page,
  afterFirstDisconnect?: Promise<void>,
): Promise<void> {
  await page.addInitScript(() => {
    Object.assign(window, { __UGLY_TEST_MODE__: true });
  });
  let pending: Promise<void> | undefined;
  await page.routeWebSocket(
    /^wss?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/rpc(\?|$)/,
    (socket) => {
      socket.onMessage(async (raw) => {
        const message = JSON.parse(raw.toString()) as {
          type: string;
          id?: string;
        };
        if (message.type === 'ping') {
          socket.send(JSON.stringify({ type: 'pong' }));
          return;
        }
        if (message.type === 'auth') {
          if (afterFirstDisconnect) {
            const wait = afterFirstDisconnect;
            afterFirstDisconnect = undefined;
            void socket.close({ code: 1011, reason: 'restart' });
            pending = wait;
            return;
          }
          await pending;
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
