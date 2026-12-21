// A language server in memory for page-side tests: answers initialize, records every
// message, and answers other requests from a table.
import type { Transport } from '@codemirror/lsp-client';

export interface FakeServer {
  transport: Transport;
  sent: { method?: string; params?: unknown; id?: number }[];
  /** Answers for requests by method; a function gets the params. */
  answers: Record<string, unknown>;
  /** Sends a server notification to the client. */
  notify(method: string, params: unknown): void;
}

export function fakeServer(capabilities: Record<string, unknown>): FakeServer {
  const handlers = new Set<(m: string) => void>();
  const server: FakeServer = {
    sent: [],
    answers: {},
    notify(method, params) {
      const msg = JSON.stringify({ jsonrpc: '2.0', method, params });
      for (const h of handlers) h(msg);
    },
    transport: {
      send(message) {
        const m = JSON.parse(message) as {
          id?: number;
          method?: string;
          params?: unknown;
        };
        server.sent.push(m);
        if (m.id === undefined || m.method === undefined) return;
        const answer =
          m.method === 'initialize'
            ? { capabilities }
            : typeof server.answers[m.method] === 'function'
              ? (server.answers[m.method] as (p: unknown) => unknown)(m.params)
              : (server.answers[m.method] ?? null);
        const reply = JSON.stringify({
          jsonrpc: '2.0',
          id: m.id,
          result: answer,
        });
        queueMicrotask(() => {
          for (const h of handlers) h(reply);
        });
      },
      subscribe(h) {
        handlers.add(h);
      },
      unsubscribe(h) {
        handlers.delete(h);
      },
    },
  };
  return server;
}

export const flush = (): Promise<void> =>
  new Promise((r) => {
    setTimeout(r, 0);
  });
