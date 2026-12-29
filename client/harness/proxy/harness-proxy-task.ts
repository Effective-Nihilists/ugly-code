import { cliCatalog } from './cliCatalog';
import { agentShell } from './agentShell';
import { approvalTransfer } from './approvalTransfer';
import { claudeFileTools, codexFileArgs } from './fileTools';
import { readDynamicTools } from '../codex/dynamicTools';
// Studio background task: one per session (id `harness:<harness>:<sessionId>`), owns a
// session proxy so the CLI outlives the page: SessionProxy for Claude, CodexSessionProxy
// (one `codex app-server`) for Codex. Params arrive at start via task.ensure({ params });
// every onCall payload is zod-validated.
import { outputChunk } from '../index/taskOutput';
import { QueueEdit } from '../../../shared/harness/queueEdit';
import {
  HistoryRequest,
  ChunkRequest,
  pageTransfer,
} from '../../../shared/harness/historyPage';
import { createSessionSender } from './sessionSender';
import { queueStore } from './queueStore';
import { SettingsRequest } from '../../../shared/harness/agentSettings';
import { CodexPermissionSchema } from '../../../shared/harness/codexPermissions';
import { randomUUID } from 'node:crypto';
import {
  defineTask,
  taskContext,
  createNodeUglyNative,
  native,
} from 'ugly-app/native';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { ProxyEvent } from '../../../shared/harness/types';
import {
  noteLimits,
  type UsageLimits,
} from '../../../shared/harness/usageLimits';
import {
  ASSET_SERVER,
  isAutoAllowedAssetTool,
} from '../../../shared/harness/assets';
import { sessionHistory } from '../claude/sessionHistory';
import { nodeAssetFs } from '../assetTools/nodeFs';
import { AssetBudget } from '../assetTools/budget';
import { assetQueryOptions } from '../assetTools/queryOptions';
import { createAssetServer } from '../assetTools/server';
import { nodeBlenderRunner } from '../assetTools/blender';
import { nodeMediaRunner } from '../assetTools/mediaBin';
import type { AppLink } from '../assetTools/outcome';
import { relayOriginAllowed } from '../../../shared/harness/remote';
import {
  ApprovalDecisionSchema,
  ChatCursorSchema,
  paramsCliPath,
  ProxyParamsSchema,
} from '../../../shared/harness/schemas';
import { ViewerPingSchema } from '../../../shared/harness/remote';
import {
  listRecoveries,
  listTurnEnds,
  listTurnSnapshots,
  RefExistsError,
  restoreRecovery,
  restoreTurn,
  takeTurnEndSnapshot,
  takeTurnSnapshot,
  undoPreview,
} from '../git/turnSnapshots';
import { takeEnvSecret } from './envSecret';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { hostUsage } from './hostUsage';
import { homedir } from 'node:os';
import {
  claudeLimitStore,
  saveChoice,
  startChoice,
  type ChoiceFs,
  loadPermission,
  savePermission,
} from './choiceStore';
import { ClaudePermissionSchema } from '../../../shared/harness/claudePermissions';
import { SessionChoiceSchema } from '../../../shared/harness/sessionChoice';
import { ERROR_EXIT_MS, SessionProxy, type ProxyDeps } from './SessionProxy';
import { restartTarget } from './proxyRestart';
import type { HarnessProxy } from './harnessProxy';
import {
  CodexSessionProxy,
  type CodexProxyDeps,
} from '../codex/CodexSessionProxy';
import { startAppServer } from '../codex/appServer';
import { readForks } from '../forks/forkStore';
import {
  forkMovedNote,
  forkPromptNote,
  withForkGuard,
  withPromptNote,
} from '../forks/forkGuard';
import type { ForkRecord } from '../../../shared/harness/forks';
import { existsSync } from 'node:fs';

const g = globalThis as typeof globalThis & { UglyNative?: unknown };
g.UglyNative = createNodeUglyNative();

const t = taskContext();

const parsed = ProxyParamsSchema.safeParse(t.params);
if (!parsed.success) {
  throw new Error(
    `harness-proxy: invalid task params: ${parsed.error.message}`,
  );
}
const params = parsed.data;

// The user's code.ugly.bot session token (Studio sets it for a task started with an
// allowed origin). Taken out of process.env before Claude starts, so no process the
// session runs inherits it; reference uploads keep it in memory only.
const appToken = takeEnvSecret(process.env, 'UGLY_AUTH_TOKEN');

const choiceFs: ChoiceFs = {
  readFile: (p) => readFile(p, 'utf8'),
  writeFile: (p, d) => writeFile(p, d, 'utf8'),
  rename: (a, b) => rename(a, b),
  mkdir: async (p) => {
    await mkdir(p, { recursive: true });
  },
};

/**
 * This session's fork record, if it is a fork, and whether it still works in its own
 * worktree (ruling 18); else it moved to the main folder. Reading never repairs the
 * file: only the index task writes it.
 */
async function ownFork(): Promise<
  { rec: ForkRecord; inWorktree: boolean } | undefined
> {
  try {
    const rec = (await readForks(choiceFs, homedir(), { repair: false })).find(
      (r) => r.forkId === params.sessionId,
    );
    if (rec === undefined) return undefined;
    return {
      rec,
      inWorktree: rec.status === 'active' && existsSync(rec.worktree),
    };
  } catch (e) {
    console.error('harness-proxy: fork guard unavailable', e);
    return undefined;
  }
}

// The account's rate-limit windows as this session last heard them (one task per session).
let limits: UsageLimits | undefined;
const machine = hostUsage(params.cwd, (host) => {
  emitEvent({ type: 'usage', usage: { host } });
});
// The relay coalesces partial text and omits sub-agent messages. Count only
// events that both desktop and phone must apply in order.
const run = randomUUID();
let seq = 0;
const cursor = () => ({ run, seq });
function emitEvent(e: ProxyEvent): void {
  if (e.type === 'streaming' || e.type === 'subItems') {
    t.emit('proxy', e);
    return;
  }
  seq++;
  t.emit('proxy', { ...e, cursor: cursor() });
  if (e.type === 'usage') limits = noteLimits(limits, e.usage, Date.now());
}

/** Claude: SessionProxy with ugly-code's asset tools. */
function startClaude(): { proxy: HarnessProxy; started: Promise<void> } {
  const deps: ProxyDeps = {
    queueStore: queueStore(homedir(), 'claude'),
    startQuery: (prompt, options) =>
      query({
        prompt,
        options: { ...options, env: agentShell('claude', process.env).env },
      }),
    loadHistory: (sessionId, cwd) => sessionHistory(sessionId, cwd),
    maxSnapshotTurn: async () =>
      Math.max(0, ...(await listTurnSnapshots(params.cwd, params.sessionId))),
    historyTurnEnds: () => listTurnEnds(params.cwd, params.sessionId),
    snapshot: async (turn) => {
      try {
        return (
          (await takeTurnSnapshot(params.cwd, params.sessionId, turn)) !== null
        );
      } catch (e) {
        // Never overwrite an existing snapshot: send without one instead.
        if (e instanceof RefExistsError) {
          console.error(
            'harness-proxy: snapshot ref exists, turn sent without a snapshot',
            e.ref,
          );
          return false;
        }
        throw e;
      }
    },
    snapshotEnd: (turn) =>
      takeTurnEndSnapshot(params.cwd, params.sessionId, turn),
    restore: (turn) => restoreTurn(params.cwd, params.sessionId, turn),
    undoPreview: (turn) => undoPreview(params.cwd, params.sessionId, turn),
    listRecoveries: () => listRecoveries(params.cwd, params.sessionId),
    restoreRecovery: (ref) =>
      restoreRecovery(params.cwd, params.sessionId, ref),
    emit: emitEvent,
    setTaskSnapshot: (s) => {
      t.setSnapshot(s);
    },
    now: () => Date.now(),
    // The session's model, effort and ultracode live on this computer; every start re-applies them.
    claudeLimit: claudeLimitStore(choiceFs, homedir(), params.sessionId),
    loadChoice: () =>
      startChoice(choiceFs, homedir(), params.harness, params.sessionId),
    saveChoice: (c) =>
      saveChoice(choiceFs, homedir(), params.harness, params.sessionId, c),
  };

  const proxy = new SessionProxy(
    { ...params, claudePath: paramsCliPath(params) },
    deps,
  );

  /** Give the session ugly-code's asset tools (an in-process MCP server), bounded by the per-session budget. */
  async function wireAssetTools(): Promise<void> {
    const budget = await AssetBudget.open({
      sessionId: params.sessionId,
      ask: (c, s) => proxy.askChoice(c, s),
      publish: (v) => {
        proxy.setAssetSpend(v);
      },
      warn: (text) => {
        proxy.setWarning(text);
      },
      now: Date.now,
      newId: () => randomUUID(),
    });
    const fs = nodeAssetFs();
    // Reference uploads need an allowed origin and the session token; without them references are refused.
    const app: AppLink | undefined =
      params.origin !== undefined &&
      relayOriginAllowed(params.origin) &&
      appToken !== undefined
        ? {
            origin: params.origin,
            token: appToken,
            fetch: (i, init) => fetch(i, init),
          }
        : undefined;
    const { server, allowedTools } = createAssetServer({
      cwd: params.cwd,
      budget,
      request: (op, input, signal) =>
        native.uglybot.request(op, input, signal ? { signal } : undefined),
      fetchBytes: async (url, signal) => {
        const res = await fetch(url, { signal });
        if (!res.ok)
          throw new Error(`download failed: HTTP ${String(res.status)}`);
        return new Uint8Array(await res.arrayBuffer());
      },
      writeFile: fs.writeFile,
      // lstat semantics: a dangling link counts as taken, so a write never follows it.
      target: { exists: fs.exists, realpath: fs.realpath, mkdirp: fs.mkdirp },
      // A turn Claude started by itself is snapshotted before an asset file is written.
      beforeWrite: (signal) => proxy.turnSnapshotReady(signal),
      // The MCP progress notification is sent per call; the running job is updated by the tool.
      progress: () => undefined,
      readFile: fs.readFile,
      media: nodeMediaRunner(),
      blender: nodeBlenderRunner(),
      // Plan mode spends and writes nothing; the tools refuse and say to plan the asset.
      planMode: () => proxy.permissionMode() === 'plan',
      ...(app !== undefined ? { app } : {}),
    });
    // Allowed by rule so no permission mode prompts or denies them (blender_run, which
    // runs code, is not auto-allowed and still asks). The snapshot wait lives in beforeWrite.
    deps.queryOptions = () =>
      assetQueryOptions({
        mcpServers: { [ASSET_SERVER]: server },
        allowedTools: allowedTools.filter(isAutoAllowedAssetTool),
      });
  }

  /** An active fork is kept in its own folder; a settled one is told it moved (ruling 18). */
  async function wireForkGuard(): Promise<void> {
    const own = await ownFork();
    if (own === undefined) return;
    const prior = deps.queryOptions?.bind(deps);
    deps.queryOptions = () =>
      own.inWorktree
        ? withForkGuard(prior?.() ?? {}, own.rec)
        : withPromptNote(prior?.() ?? {}, forkMovedNote(own.rec));
  }

  // Calls made before start finishes wait for it; a failed start rejects every call.
  const started = wireAssetTools()
    .catch((e: unknown) => {
      // The session still works without asset tools.
      console.error('harness-proxy: asset tools unavailable', e);
    })
    .then(() => {
      const prior = withPromptNote(deps.queryOptions?.() ?? {}, cliCatalog());
      const files = claudeFileTools(params.cwd);
      deps.queryOptions = () => ({
        ...prior,
        mcpServers: { ...prior.mcpServers, ugly_files: files.server },
        allowedTools: [...(prior.allowedTools ?? []), ...files.names],
      });
    })
    .then(() => wireForkGuard())
    .then(() => proxy.start());
  started.catch((e: unknown) => {
    console.error('harness-proxy: start failed', e);
    // A task that cannot start must not be reused by the next open.
    setTimeout(() => process.exit(1), ERROR_EXIT_MS);
  });
  return { proxy, started };
}

/**
 * Codex: one `codex app-server` per session, launched by its full path with this
 * task's env (UGLY_AUTH_TOKEN already taken out). No asset tools (ruling 10). Git
 * snapshots and the pick are keyed by the thread id, which a new session only has
 * once Codex started it, so every dep takes the proxy's current session id.
 */
function startCodex(): { proxy: CodexSessionProxy; started: Promise<void> } {
  const { cwd } = params;
  const shell = agentShell('codex', process.env);
  const codexDeps: CodexProxyDeps = {
    shellInstructions: [shell.instructions, cliCatalog(shell.env.PATH)]
      .filter(Boolean)
      .join('\n\n'),
    dynamicTools: () => readDynamicTools(homedir()),
    queueStore: queueStore(homedir(), 'codex'),
    appServer: () =>
      startAppServer({
        bin: paramsCliPath(params),
        args: [...codexFileArgs(process.execPath), ...shell.args],
        cwd,
        env: shell.env,
      }),
    // A fork is told where it lives through the thread's developer instructions
    // (ruling 18's note), and once settled, that it moved: the old note stays in its
    // rollout. A fork always opens by resuming the thread thread/fork made.
    developerInstructions: async () => {
      const own = await ownFork();
      if (own === undefined) return undefined;
      return own.inWorktree ? forkPromptNote(own.rec) : forkMovedNote(own.rec);
    },
    snapshotTurns: (id) => listTurnSnapshots(cwd, id),
    historyTurnEnds: (id) => listTurnEnds(cwd, id),
    snapshot: async (id, turn) => {
      try {
        return (await takeTurnSnapshot(cwd, id, turn)) !== null;
      } catch (e) {
        // Never overwrite an existing snapshot: send without one instead.
        if (e instanceof RefExistsError) {
          console.error(
            'harness-proxy: snapshot ref exists, turn sent without a snapshot',
            e.ref,
          );
          return false;
        }
        throw e;
      }
    },
    snapshotEnd: (id, turn) => takeTurnEndSnapshot(cwd, id, turn),
    restore: (id, turn) => restoreTurn(cwd, id, turn),
    undoPreview: (id, turn) => undoPreview(cwd, id, turn),
    listRecoveries: (id) => listRecoveries(cwd, id),
    restoreRecovery: (id, ref) => restoreRecovery(cwd, id, ref),
    emit: emitEvent,
    setTaskSnapshot: (s) => {
      t.setSnapshot(s);
    },
    now: () => Date.now(),
    loadChoice: (id) => startChoice(choiceFs, homedir(), 'codex', id),
    saveChoice: (id, c) => saveChoice(choiceFs, homedir(), 'codex', id, c),
  };
  const proxy = new CodexSessionProxy(
    {
      sessionId: params.sessionId,
      cwd,
      resume: params.resume,
      cliPath: paramsCliPath(params),
    },
    codexDeps,
  );
  const started = proxy.start();
  started.catch((e: unknown) => {
    console.error('harness-proxy: start failed', e);
    void proxy.close().catch(() => undefined);
    setTimeout(() => process.exit(1), ERROR_EXIT_MS);
  });
  return { proxy, started };
}

let proxy: HarnessProxy;
let started: Promise<void>;
let codex: ReturnType<typeof startCodex> | undefined;
const persistent =
  (globalThis as { uglyTask?: { lifecycle?: boolean } }).uglyTask?.lifecycle ===
    true &&
  !!params.origin &&
  params.harness === 'codex' &&
  !params.resume;
function initialize(saved?: string) {
  Object.assign(params, restartTarget(params, saved));
  codex = params.harness === 'codex' ? startCodex() : undefined;
  const running = codex ?? startClaude();
  proxy = running.proxy;
  started = running.started.then(async () => {
    const pick = await loadPermission(choiceFs, homedir(), params.harness);
    try {
      if (pick?.harness === 'claude' && proxy instanceof SessionProxy)
        await proxy.changePermission(pick.mode);
      if (pick?.harness === 'codex' && codex)
        codex.proxy.setPermission(
          pick.mode ?? (pick.fullAccess ? 'full' : 'configured'),
        );
    } catch (e) {
      // A CLI may have disabled a previously supported mode. Leave its actual
      // permissions in place, and keep the session available to change them.
      console.warn('harness-proxy: saved permission unavailable', e);
    }
  });
  void started.catch(() => undefined); // startup failures are logged by the launchers

  watchIdle();
  return started;
}
if (!persistent) void initialize();

// Exit on our own once the session ended (so the next open starts a fresh one) or
// after IDLE_STOP_MS with nothing running and no viewer pinging.
let exiting = false;
function watchIdle() {
  setInterval(() => {
    if (exiting || !proxy.shouldExit(Date.now())) return;
    exiting = true;
    // Codex: end the app-server first (stdin closed, then signals) so it never outlives us.
    const closing =
      codex !== undefined ? codex.proxy.close() : Promise.resolve();
    void closing.catch(() => undefined).then(() => process.exit(0));
  }, 1000);
}

const SendP = z.object({
  text: z.string(),
  callId: z.string().min(8).max(64).optional(),
});
const sendOnce = createSessionSender(async (text) => {
  await started;
  return proxy.send(text);
});
const RecoveryP = z.object({
  ref: z.string().regex(/^refs\/ugly-code\/[A-Za-z0-9_-]+\/recovery-[0-9-]+$/),
});
const AnswerP = z.object({
  reviewToken: z.uuid().optional(),
  phone: z.boolean().optional(),
  approvalId: z.string(),
  decision: ApprovalDecisionSchema,
});
const ModelP = z.object({ model: z.string().min(1) });
const UndoP = z.object({ turn: z.number().int().nonnegative() });
const ForkP = z.object({ turn: z.number().int().positive() });
const SubagentP = z.object({ toolUseId: z.string().min(1).max(200) });

function parse<S extends z.ZodType>(
  schema: S,
  payload: unknown,
  method: string,
): z.infer<S> {
  const r = schema.safeParse(payload);
  if (!r.success)
    throw new Error(`harness-proxy ${method}: bad payload: ${r.error.message}`);
  return r.data;
}

async function readHistory(before: string, exact = false) {
  await started;
  if (proxy.history) return proxy.history(before, exact);
  const all = proxy.attach().items;
  const end = all.findIndex((i) => i.id === before);
  if (end < 0) throw new Error('Message unavailable.');
  return {
    items: exact
      ? all.slice(end, end + 1)
      : all.slice(Math.max(0, end - 40), end),
    more: end > 40,
  };
}
// Per-session task only. A token pins one immutable page during phone transfer.
const chunks = pageTransfer();
const reviews = approvalTransfer((id) =>
  proxy.attach().pending.find((a) => a.id === id),
);

defineTask<{ threadId?: string }>({
  upgrade: { strategy: 'graceful', timeoutMs: 5000, onTimeout: 'defer' },
  ...(persistent
    ? {
        state: z.object({ threadId: z.string().min(1).optional() }),
        async onStart(ctx) {
          await initialize(ctx.state.threadId);
          if (codex) await ctx.saveState({ threadId: codex.proxy.sessionId() });
        },
      }
    : {}),
  async onShutdown({ reason }) {
    exiting = true;
    if (
      reason === 'upgrade' &&
      (proxy instanceof SessionProxy || proxy instanceof CodexSessionProxy)
    )
      await proxy.prepareUpgrade();
    else if (proxy instanceof SessionProxy) proxy.close();
    await codex?.proxy.close();
  },
  onCall: {
    outputChunk,
    historyPage: async (p: unknown) => {
      const req = HistoryRequest.parse(p);
      return readHistory(req.before, req.exact);
    },
    historyChunk: async (p: unknown) => {
      await started;
      return chunks(
        ChunkRequest.parse(p),
        'live',
        async (before, exact, agent) => {
          if (agent) return { ...proxy.subagent(agent), more: false };
          return readHistory(before, exact);
        },
      );
    },
    attach: async () => {
      await started;
      machine.refresh();
      const snap = proxy.attach();
      return {
        ...snap,
        usage: { ...snap.usage, host: machine.current() },
        cursor: cursor(),
      };
    },
    status: async () => {
      await started;
      // A read, not a viewer: polling the Sessions list must not keep the session alive.
      const s = proxy.status();
      const began = proxy.lastTurnStartedAt();
      const ended = proxy.lastTurnEndedAt();
      const preview =
        s.pending || (ended && s.state === 'idle' && !s.agents)
          ? proxy.updatePreview()
          : undefined;
      return {
        cursor: cursor(),
        state: s.state,
        pending: s.pending,
        ...(preview ? { updatePreview: preview } : {}),
        ...(s.agentRows ? { agentRows: s.agentRows } : {}),
        ...(s.agentNames ? { agentNames: s.agentNames } : {}),
        ...(s.agents !== undefined ? { agents: s.agents } : {}),
        ...(began !== undefined ? { turnStartedAt: began } : {}),
        ...(ended !== undefined ? { lastTurnEndedAt: ended } : {}),
        // A Codex thread id, which a new session's task id (the page's id) is not.
        ...(codex !== undefined ? { sessionId: codex.proxy.sessionId() } : {}),
        // The account's 5-hour and weekly windows, for Home's budget line.
        ...(limits !== undefined ? { limits } : {}),
        // Who is looking and since when questions wait: the computer link decides pushes from this.
        ...proxy.presence(Date.now()),
      };
    },
    send: async (p: unknown) => {
      const { text, callId } = parse(SendP, p, 'send');
      const r = await sendOnce(text, callId);
      return { ok: true, queued: r.queued };
    },
    ping: async (p: unknown) => {
      // No payload: an older page that only keeps the proxy alive.
      const v =
        p === undefined || p === null
          ? undefined
          : parse(
              ViewerPingSchema.extend({ probe: z.uuid().optional() }),
              p,
              'ping',
            );
      await started;
      proxy.ping(v);
      if (v?.visible) machine.refresh();
      // Exercise the event channel independently of the RPC reply, even when idle.
      if (v?.probe) t.emit('proxy-probe', v.probe);
      return {
        ok: true,
        cursor: cursor(),
        ...(v?.probe ? { probe: v.probe } : {}),
      };
    },
    approvalChunk: async (p: unknown) => {
      await started;
      return reviews.chunk(p);
    },
    answer: async (p: unknown) => {
      const { approvalId, decision, phone, reviewToken } = parse(
        AnswerP,
        p,
        'answer',
      );
      await started;
      if (phone && decision.behavior === 'allow')
        reviews.verify(approvalId, reviewToken);
      return proxy.answer(approvalId, decision);
    },
    interrupt: async (p: unknown) => {
      await started;
      if (p !== undefined && p !== null) {
        const expected = parse(ChatCursorSchema, p, 'interrupt');
        if (
          expected.run !== run ||
          expected.seq !== seq ||
          proxy.status().state !== 'idle'
        )
          throw new Error(
            'The session changed. Check the queue and try again.',
          );
      }
      const queued = await proxy.interrupt();
      return { ok: true, queued };
    },
    setModel: async (p: unknown) => {
      const { model } = parse(ModelP, p, 'setModel');
      await started;
      await proxy.setModel(model);
      return { ok: true };
    },
    shell: async (p: unknown) => {
      const { command } = parse(
        z.object({ command: z.string().trim().min(1) }),
        p,
        'shell',
      );
      if (!codex) throw new Error('Only available for Codex');
      await started;
      await codex.proxy.shell(command);
      return { ok: true };
    },
    editQueue: async (p: unknown) => {
      await started;
      proxy.editQueue(parse(QueueEdit, p, 'editQueue'));
      return { ok: true };
    },
    steerQueued: async (p: unknown) => {
      const { index, token } = parse(
        z.object({
          index: z.number().int().nonnegative(),
          token: z.string().min(1),
        }),
        p,
        'steerQueued',
      );
      await started;
      if (proxy instanceof SessionProxy) await proxy.steerQueued(index, token);
      else if (codex) await codex.proxy.steerQueued(index, token);
      else throw new Error('Queue unavailable');
      return { ok: true };
    },
    setClaudePermission: async (p: unknown) => {
      const mode = parse(ClaudePermissionSchema, p, 'setClaudePermission');
      if (!(proxy instanceof SessionProxy))
        throw new Error('Only available for Claude');
      await started;
      await proxy.changePermission(mode);
      await savePermission(choiceFs, homedir(), { harness: 'claude', mode });
      return { ok: true };
    },
    setCodexPermission: async (p: unknown) => {
      const mode = parse(CodexPermissionSchema, p, 'setCodexPermission');
      if (!codex) throw new Error('Only available for Codex');
      await started;
      codex.proxy.setPermission(mode);
      await savePermission(choiceFs, homedir(), {
        harness: 'codex',
        mode,
        fullAccess: mode === 'full',
      });
      return { ok: true };
    },
    setCodexFullAccess: async (p: unknown) => {
      const { enabled } = parse(
        z.object({ enabled: z.boolean() }),
        p,
        'setCodexFullAccess',
      );
      if (!codex) throw new Error('Only available for Codex');
      await started;
      codex.proxy.setFullAccess(enabled);
      await savePermission(choiceFs, homedir(), {
        harness: 'codex',
        fullAccess: enabled,
      });
      return { ok: true };
    },
    setChoice: async (p: unknown) => {
      const c = parse(SessionChoiceSchema, p, 'setChoice');
      await started;
      return proxy.setChoice(c);
    },
    // Settings use the running agent so the project and account match this session.
    commands: async (p: unknown) => {
      const { agents } = parse(
        z.object({ agents: z.boolean() }),
        p,
        'commands',
      );
      await started;
      return proxy instanceof SessionProxy ? proxy.commands(agents) : [];
    },
    agentSettings: async (p: unknown) => {
      const request = parse(SettingsRequest, p, 'agentSettings');
      await started;
      return proxy.agentSettings(request);
    },
    models: async () => {
      await started;
      return proxy.models();
    },
    undoTurn: async (p: unknown) => {
      const { turn } = parse(UndoP, p, 'undoTurn');
      await started;
      return proxy.undoTurn(turn);
    },
    undoPreview: async (p: unknown) => {
      const { turn } = parse(UndoP, p, 'undoPreview');
      await started;
      return proxy.undoPreview(turn);
    },
    subagent: async (p: unknown) => {
      const { toolUseId } = parse(SubagentP, p, 'subagent');
      await started;
      return proxy.subagent(toolUseId);
    },
    stopSubagent: async (p: unknown) => {
      const { toolUseId } = parse(SubagentP, p, 'stopSubagent');
      await started;
      return proxy.stopSubagent(toolUseId);
    },
    recoveries: async () => {
      await started;
      return proxy.listRecoveries();
    },
    restoreRecovery: async (p: unknown) => {
      const { ref } = parse(RecoveryP, p, 'restoreRecovery');
      await started;
      return proxy.restoreRecovery(ref);
    },
    /** A new session branching off this one after `turn` (Codex only). */
    fork: async (p: unknown) => {
      const { turn } = parse(ForkP, p, 'fork');
      await started;
      if (!proxy.fork) throw new Error('This session cannot be forked here');
      return proxy.fork(turn);
    },
  },
});
