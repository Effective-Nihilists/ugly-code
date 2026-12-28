import { studioFeedback } from './studioFeedback';
import {
  createApp,
  emailSend,
  flushPerf,
  recordFeedback,
  recordPerf,
  uglyBotRequest,
  type AppConfigurator,
  type InboundEmail,
  type RequestHandlers,
  type TypedDB,
} from 'ugly-app';
import {
  natsPublish,
  sendEmailToUser,
  type PushSendResult,
} from 'ugly-app/server';
import { nanoid } from 'nanoid';
import { makeRemoteRelayHandlers } from './remoteRelay';
import { computerDbDeps, sweepDbDeps } from './remoteRelayDb';
import {
  OFFLINE_MAIL,
  makeRemoteNotice,
  sendRemoteNotice,
  type NoticeDeps,
} from './remoteNotice';
import { sweepOffline } from './remoteOffline';
import { enableConversations } from 'ugly-app/conversation/server';
import { enableCollab } from 'ugly-app/collab/server';
import type { WorkerHandlers } from 'ugly-app/shared';
import { dbDefaults } from 'ugly-app/shared';
import { messages, requests } from '../shared/api';
import { type AgentMessage } from '../shared/agent';
import { agentTurnHandler } from 'ugly-app/agent/server';
import { agentStepHandler } from './agentStepHandler';
import { makeResolveApiKey } from './byoKey';
import type { Todo, RecentProject } from '../shared/collections';
import { collections } from '../shared/collections';
import { makeCodingSessionHandlers } from './codingSessionHandlers';
import {
  DEFAULT_USER_SETTINGS,
  byoKeyField,
  mergeUserSettings,
  parseStoredUserSettings,
  type UserSettings,
} from '../shared/userSettings';
import { cronTasks } from '../shared/cron';
import { experiments } from '../shared/experiments';
import en from '../shared/lang/en';
import es from '../shared/lang/es';
import { pages } from '../shared/pages';
import { stringsDef } from '../shared/strings';

/** A refused relay caller. A plain Error, so its message reaches the client (Node
 *  answers 500, Workers 400; ugly-app has no 403 yet). A RouterAuthError would be
 *  401 "Unauthorized", which the phone could not tell apart from a signed-out user. */
class ForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForbiddenError';
  }
}

// Late-bound TypedDB (set in setOnAfterStart) so the shared coding-session
// handler factory can read `app.db` without a circular `app`-type reference.
let typedDbRef: TypedDB | null = null;
const getDb = (): TypedDB => {
  if (!typedDbRef) throw new Error('TypedDB not initialized yet');
  return typedDbRef;
};

// Push to the user's devices opening Phone access; email when no push went out.
function noticeDeps(): NoticeDeps {
  return {
    push: (userId, t): Promise<PushSendResult> =>
      app.pushSend({
        targetUserId: userId,
        title: t.title,
        body: t.body,
        page: 'remote' as const,
        query: {},
        requireAuth: true,
      }),
    email: (userId, mail) => sendEmailToUser(userId, mail),
  };
}

const cronHandlers: WorkerHandlers<typeof cronTasks> = {
  remoteOfflineSweep: async () => {
    const n = await sweepOffline(
      {
        ...sweepDbDeps(getDb),
        notify: (userId, t) =>
          sendRemoteNotice(noticeDeps(), userId, t, OFFLINE_MAIL),
      },
      Date.now(),
    );
    if (n > 0) console.log(`[Cron] remoteOfflineSweep: told ${n} user(s)`);
  },
  dailyCleanup: async () => {
    // Portable delete via TypedDB (works on D1 AND Neon) — replaces a raw
    // Postgres `pgQuery` DELETE. `updated` is the framework-maintained system
    // column; an epoch-number bound works on both engines. `done` is indexed on
    // the todo collection so D1 accepts this filtered delete.
    const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
    await getDb().deleteQuery(collections.todo, {
      done: true,
      updated: { $lt: thirtyDaysAgo },
    });
    console.log('[Cron] dailyCleanup: swept old completed todos');
  },
};

const app = createApp(
  // `pages` in the registry lets `app.pushSend` infer the route table for
  // compile-time route/query checking.
  { requests, messages, pages },
  {
    // Standardized client-driven agent turn (ugly-app/agent) — the studio path.
    agentTurn: agentTurnHandler({
      // No `tools` / `systemPrompt` here — the client is authoritative for both.
      // streamAgentTurn resolves `deps.tools ?? req.tools`, so pinning the 6-tool
      // AGENT_TOOLS or the raw AGENT_SYSTEM_PROMPT template would override the
      // studio client's per-session gated tools + rendered prompt. See the Worker
      // entry (server/workers.ts) for the full rationale.
      // Same BYO-key resolution as the Worker entry, so dev matches prod.
      // `getDb` (late-bound, set in setOnAfterStart) rather than `app.db`:
      // reading `app` here cycles back through its own initializer (TS7022).
      resolveApiKey: makeResolveApiKey(getDb),
    }),

    // Coding agent step — tool-enabled loop step (default) OR a clean no-tools
    // completion (`noTools`) for the pattern engine's aux calls. Shared with the
    // Worker entry via agentStepHandler so the deploy can't miss it.
    // Return type annotated explicitly: the body reads `app.db`, so inference
    // would otherwise cycle back through `app`'s own initializer (TS7022/7023).
    agentStep: async (userId, input): Promise<{ message: AgentMessage }> =>
      agentStepHandler(userId, input, {
        // Only invoked for BYO-subscription models (glm_coding_plan,
        // kimi_coding_plan); an ordinary metered turn never reads the doc.
        loadByoKey: async (uid, model): Promise<string | undefined> => {
          const field = byoKeyField(model);
          if (!field) return undefined;
          const doc = await app.db.getDoc(collections.userSettings, uid);
          return parseStoredUserSettings(doc?.data).codingAgent[field];
        },
      }),

    createTodo: async (userId, { text }) => {
      const _id = nanoid();
      const todo: Todo = { _id, userId, text, done: false, ...dbDefaults() };
      await app.db.setDoc(collections.todo, todo);
      return { id: _id };
    },

    toggleTodo: async (userId, { todoId }) => {
      const todo = await app.db.getDoc(collections.todo, todoId);
      if (!todo?.userId || todo.userId !== userId)
        throw new Error('Todo not found');
      const updated: Todo = { ...todo, done: !todo.done, ...dbDefaults() };
      await app.db.setDoc(collections.todo, updated);
      return { done: updated.done };
    },

    deleteTodo: async (userId, { todoId }) => {
      const todo = await app.db.getDoc(collections.todo, todoId);
      if (!todo?.userId || todo.userId !== userId)
        throw new Error('Todo not found');
      await app.db.deleteDoc(collections.todo, todoId);
      return { ok: true };
    },

    // Upsert a recent project for this user. The id is deterministic on
    // (userId, deviceId, path) so re-opening the same project on the same
    // desktop bumps lastOpened in place rather than piling up rows. The
    // collection's trackKeys: ['userId'] makes the write fan out to every other
    // session/device of this user via trackDocs.
    recordRecentProject: async (
      userId,
      { deviceId, deviceLabel, path, name },
    ) => {
      const _id = `${userId}:${deviceId}:${path}`;
      const trimmed = name.trim();
      const label =
        trimmed !== ''
          ? trimmed
          : (path.split('/').filter(Boolean).pop() ?? path);
      const doc: RecentProject = {
        _id,
        userId,
        deviceId,
        deviceLabel,
        path,
        name: label,
        lastOpened: Date.now(),
        ...dbDefaults(),
      };
      await app.db.setDoc(collections.recentProject, doc);
      return { id: _id };
    },

    removeRecentProject: async (userId, { id }) => {
      const row = await app.db.getDoc(collections.recentProject, id);
      // Ownership check: only the user who recorded it may remove it. Treat an
      // already-missing row as success (idempotent delete).
      if (row && row.userId !== userId)
        throw new Error('Recent project not found');
      if (row) await app.db.deleteDoc(collections.recentProject, id);
      return { ok: true };
    },

    triggerTestError: (_userId, { message }) => {
      const msg = message ?? 'Test server error triggered intentionally';
      throw new Error(msg);
    },

    testWorkerThrow: (_userId, { message }) => {
      const msg = message ?? 'Worker task exception test';
      throw new Error(msg);
    },

    testWorkerDbMutation: async (
      userId,
      { text },
    ): Promise<{ id: string; verified: boolean }> => {
      const _id = `worker-test-${crypto.randomUUID()}`;
      const todo: Todo = { _id, userId, text, done: false, ...dbDefaults() };
      await app.db.setDoc(collections.todo, todo);
      const readBack = await app.db.getDoc(collections.todo, _id);
      const verified = readBack?._id === _id && readBack.text === text;
      await app.db.deleteDoc(collections.todo, _id);
      return { id: _id, verified };
    },

    // eslint-disable-next-line @typescript-eslint/require-await
    testWorkerConsoleError: async (_userId, { message }) => {
      const msg = message ?? `[WorkerTest] console.error test ${Date.now()}`;
      console.error(msg);
      return { logged: true };
    },

    triggerTestPerf: async (userId, { operation, durationMs }) => {
      recordPerf(operation, durationMs, userId);
      await flushPerf();
      return { ok: true };
    },

    sendStudioFeedback: (_userId, input) => studioFeedback(input),

    triggerTestFeedback: async (userId, { type, description }) => {
      await recordFeedback({ type, description, userId });
      return { ok: true };
    },

    sendTestEmail: async (_userId, { userId, subject, html, id }) => {
      await emailSend({ userId, subject, html, id });
      return { ok: true };
    },

    // ── Per-user coding-agent settings (Neon-backed; one doc per user) ──────
    getUserSettings: async (userId): Promise<UserSettings> => {
      const doc = await app.db.getDoc(collections.userSettings, userId);
      return parseStoredUserSettings(doc?.data);
    },
    updateUserSettings: async (userId, patch): Promise<UserSettings> => {
      const doc = await app.db.getDoc(collections.userSettings, userId);
      const current = parseStoredUserSettings(doc?.data);
      const next = mergeUserSettings(current, patch);
      await app.db.setDoc(collections.userSettings, {
        _id: userId,
        userId,
        data: JSON.stringify(next),
        ...dbDefaults(),
      });
      return next;
    },
    // eslint-disable-next-line @typescript-eslint/require-await
    resetUserSettings: async (userId): Promise<UserSettings> => {
      // Delete the doc so a fresh read falls back to defaults (best-effort — a
      // missing doc already reads as defaults).
      void app.db.deleteDoc(collections.userSettings, userId).catch(() => {
        /* noop */
      });
      return DEFAULT_USER_SETTINGS;
    },

    // ── Coding-agent session persistence (shared factory — see workers.ts) ──
    ...makeCodingSessionHandlers(getDb),

    // ── Phone access relay (server/remoteRelay.ts) ──────────────────────────
    // On Node a frame reaches the user's sockets over NATS (`push.<userId>`), so
    // local dev needs NATS_URL; without it nothing is delivered.
    ...makeRemoteRelayHandlers({
      ...computerDbDeps(getDb),
      // eslint-disable-next-line @typescript-eslint/require-await
      deliver: async (userId, frame) => {
        try {
          // The subject the framework's sendPush uses: every socket of this user, on any server.
          natsPublish(`push.${userId}`, frame);
        } catch (e) {
          console.error(
            '[remote] relay frame not delivered (is NATS_URL set?)',
            e instanceof Error ? e.message : String(e),
          );
        }
        return null;
      },
      push: async (userId, t): Promise<boolean> => {
        try {
          const r: PushSendResult = await app.pushSend({
            targetUserId: userId,
            title: t.title,
            body: t.body,
            // Opens the waiting session.
            page: ':computerId/:sessionId' as const,
            query: { computerId: t.computerId, sessionId: t.sessionId },
            requireAuth: true,
          });
          return r.sent;
        } catch (e) {
          console.error(
            '[remote] push failed',
            e instanceof Error ? e.message : String(e),
          );
          return false;
        }
      },
      // Phone access notices open the Phone access page; email when no push went out.
      notify: makeRemoteNotice(noticeDeps()),
      forbidden: (m) => new ForbiddenError(m),
      now: () => Date.now(),
    }),
  } satisfies RequestHandlers<typeof requests>,
  collections,
  (configurator: AppConfigurator) => {
    configurator.setPages({ pages });
    configurator.setExperiments(experiments);
    const tables: Record<string, Record<string, string>> = {
      en: en as unknown as Record<string, string>,
      es: es as unknown as Record<string, string>,
    };
    configurator.setStrings({
      defaultLang: stringsDef.defaultLang,
      langs: stringsDef.langs,
      criticalKeys: stringsDef.criticalKeys,
      getTable: (lang) => tables[lang] ?? tables[stringsDef.defaultLang],
    });
    configurator.setWorkers(cronTasks, cronHandlers);
    configurator.setOnEmail(async (inbound: InboundEmail) => {
      await Promise.resolve();
      console.log('[Email] Received:', {
        from: inbound.from,
        id: inbound.id,
        subject: inbound.subject,
      });
    });

    // ── Conversations (AI chat) ────────────────────────────────────────────
    // Note: ConversationDeps.db is set lazily since `app` isn't assigned yet during createApp.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const convDeps: any = {
      db: null,
      collections: {},
      userGet: () => null,
      userPrivateGet: () => null,
    };
    // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
    const convServer = enableConversations(
      configurator,
      {
        conversationCollection: 'conversation',
        messageCollection: 'message',
        aiChat: {
          async *onMessage(session, userMessage) {
            // `uglyBotRequest` is typed by op name — the result is inferred from
            // the `textGen` op (no generic) and may be null on failure.
            const data = await uglyBotRequest('textGen', {
              model: 'gemini_2_5_flash',
              messages: [
                ...session.messages.map((m) => ({
                  role: m.role,
                  content: m.text,
                })),
                { role: 'user', content: userMessage },
              ],
              options: { maxTokens: 512 },
            });
            // `content` is a string OR an array of blocks ([{ type:'text', text }, …]).
            const content = data?.message.content;
            yield typeof content === 'string'
              ? content
              : (content ?? [])
                  .map((b) => (b.type === 'text' ? b.text : ''))
                  .join('');
          },
        },
      },
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument
      convDeps,
    );

    // ── Collaborative editing ──────────────────────────────────────────────
    enableCollab(configurator, {
      async loadState(docId) {
        try {
          const doc = await app.db.getDoc(collections.collabDoc, docId);
          return doc?.yjsState ?? null;
        } catch {
          return null;
        }
      },
      async saveState(docId, state, serialized) {
        await app.db.setDoc(collections.collabDoc, {
          _id: docId,
          yjsState: state.yjsState,
          serialized,
          lastSyncedAt: state.lastSyncedAt,
          ...dbDefaults(),
        });
      },
    });

    // Set db after app is initialized (app isn't available during createApp)
    // eslint-disable-next-line @typescript-eslint/require-await
    configurator.setOnAfterStart(async (db) => {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      convDeps.db = db;
      convServer.setDb(db);
    });
  },
);

// app.db is available synchronously after createApp; bind it for the shared
// coding-session handler factory (see getDb above).
typedDbRef = app.db;

// eslint-disable-next-line @typescript-eslint/dot-notation
const port = parseInt(process.env['PORT'] ?? '4321');
await app.start(port);
