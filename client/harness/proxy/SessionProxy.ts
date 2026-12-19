// Owns one Claude Agent SDK query() in streaming-input mode plus every pending
// tool approval. Pure-ish: all side effects (SDK, git snapshots, task
// publishing) are injected through ProxyDeps. Types only from the SDK.
import type {
  Options,
  PermissionResult,
  Query,
  SDKMessage,
  SDKUserMessage,
  SessionMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type {
  ApprovalDecision,
  ChatItem,
  PendingApproval,
  ProxyEvent,
  ProxySnapshot,
  ProxyState,
  UsageInfo,
} from '../../../shared/harness/types';
import { initialAdapterState, itemsFromHistory, reduceSdkMessage, type AdapterState } from '../claude/adapter';

export interface QueryLike extends AsyncIterable<SDKMessage> {
  interrupt(): Promise<unknown>;
  setModel(model?: string): Promise<void>;
  getContextUsage: Query['getContextUsage'];
}

export interface ProxyParams {
  sessionId: string;
  cwd: string;
  resume: boolean;
  claudePath: string;
  model?: string;
}

export interface ProxyDeps {
  startQuery(prompt: AsyncIterable<SDKUserMessage>, options: Options): QueryLike;
  loadHistory(sessionId: string, cwd: string): Promise<SessionMessage[]>;
  snapshot(turn: number): Promise<void>;
  restore(turn: number): Promise<void>;
  emit(e: ProxyEvent): void;
  setTaskSnapshot(s: { state: ProxyState; pending: number }): void;
  now(): number;
}

interface PendingEntry {
  approval: PendingApproval;
  suggestions: PermissionSuggestions;
  input: Record<string, unknown>;
  resolve: (r: PermissionResult) => void;
  cleanup: () => void;
}
type PermissionSuggestions = PermissionResultAllow['updatedPermissions'];
type PermissionResultAllow = Extract<PermissionResult, { behavior: 'allow' }>;

/** A push queue the proxy owns; stays open for the life of the proxy. */
class PromptQueue implements AsyncIterable<SDKUserMessage> {
  private buffer: SDKUserMessage[] = [];
  private waiters: ((r: IteratorResult<SDKUserMessage>) => void)[] = [];
  push(m: SDKUserMessage): void {
    const w = this.waiters.shift();
    if (w) w({ value: m, done: false });
    else this.buffer.push(m);
  }
  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const m = this.buffer.shift();
        if (m) return Promise.resolve({ value: m, done: false });
        return new Promise((res) => this.waiters.push(res));
      },
    };
  }
}

function newId(): string {
  return globalThis.crypto.randomUUID();
}

export class SessionProxy {
  private adapter: AdapterState = initialAdapterState();
  private pending = new Map<string, PendingEntry>();
  private prompt = new PromptQueue();
  private query: QueryLike | undefined;
  private turnActive = false;
  private errorText: string | undefined;
  private state: ProxyState = 'starting';
  private usage: UsageInfo = {};
  private streamingText = '';
  private slashCommands: string[] = [];
  private model: string;
  private lastTask = '';
  private sendChain: Promise<void> = Promise.resolve();

  constructor(
    private readonly p: ProxyParams,
    private readonly d: ProxyDeps,
  ) {
    this.model = p.model ?? '';
  }

  async start(): Promise<void> {
    if (this.query) return;
    if (this.p.resume) {
      try {
        const h = itemsFromHistory(await this.d.loadHistory(this.p.sessionId, this.p.cwd), this.p.cwd);
        const next = initialAdapterState(h.turn);
        for (const it of h.items) next.items.set(it.id, it);
        next.cwd = this.p.cwd;
        this.adapter = next;
      } catch (e) {
        console.warn('SessionProxy: loading history failed', e);
      }
    }
    const { sessionId, resume } = this.p;
    this.query = this.d.startQuery(this.prompt, {
      cwd: this.p.cwd,
      resume: resume ? sessionId : undefined,
      sessionId: resume ? undefined : sessionId,
      pathToClaudeCodeExecutable: this.p.claudePath,
      settingSources: ['user', 'project', 'local'],
      includePartialMessages: true,
      canUseTool: (toolName, input, o) => this.canUseTool(toolName, input, o),
      model: this.p.model,
    });
    this.state = 'idle';
    this.publishState();
    void this.consume(this.query);
  }

  attach(): ProxySnapshot {
    return {
      sessionId: this.p.sessionId,
      cwd: this.p.cwd,
      harness: 'claude',
      state: this.state,
      items: structuredClone([...this.adapter.items.values()]),
      pending: structuredClone([...this.pending.values()].map((e) => e.approval)),
      streamingText: this.streamingText,
      usage: { ...this.usage },
      slashCommands: [...this.slashCommands],
      model: this.model,
      turn: this.adapter.turn,
      ...(this.errorText !== undefined ? { error: this.errorText } : {}),
    };
  }

  send(text: string): Promise<void> {
    // Sends run one at a time so each snapshots its own turn number.
    const run = this.sendChain.then(() => this.doSend(text));
    this.sendChain = run.catch(() => undefined);
    return run;
  }

  private async doSend(text: string): Promise<void> {
    if (!this.query) throw new Error('SessionProxy not started');
    if (this.state === 'error') throw new Error(`Session is in an error state: ${this.errorText ?? 'unknown'}`);
    await this.d.snapshot(this.adapter.turn + 1);
    const msg: SDKUserMessage = {
      type: 'user',
      uuid: newId() as SDKUserMessage['uuid'],
      session_id: this.p.sessionId,
      message: { role: 'user', content: text },
      parent_tool_use_id: null,
    };
    this.turnActive = true;
    this.reduce(msg);
    this.publishState();
    this.prompt.push(msg);
  }

  answer(approvalId: string, dec: ApprovalDecision): { ok: boolean } {
    const e = this.pending.get(approvalId);
    if (!e) return { ok: false };
    this.removePending(approvalId);
    if (dec.behavior === 'allow') {
      e.resolve({
        behavior: 'allow',
        updatedInput: e.input,
        ...(dec.always && e.suggestions ? { updatedPermissions: e.suggestions } : {}),
      });
    } else {
      e.resolve({ behavior: 'deny', message: dec.message });
    }
    return { ok: true };
  }

  async interrupt(): Promise<void> {
    await this.query?.interrupt();
  }

  async setModel(model: string): Promise<void> {
    await this.query?.setModel(model);
    this.model = model;
    this.d.emit({ type: 'meta', slashCommands: this.slashCommands, model });
  }

  async undoTurn(turn: number): Promise<void> {
    if (this.state === 'running' || this.state === 'needs_you') {
      throw new Error('Cannot undo while a turn is in progress');
    }
    await this.d.restore(turn);
  }

  // ---------- internals ----------

  private canUseTool(
    toolName: string,
    input: Record<string, unknown>,
    o: { signal: AbortSignal; suggestions?: PermissionSuggestions; toolUseID?: string },
  ): Promise<PermissionResult> {
    const id = o.toolUseID ?? newId();
    this.turnActive = true; // a tool request means a turn is in flight
    return new Promise<PermissionResult>((resolve) => {
      const onAbort = () => {
        if (!this.pending.has(id)) return;
        this.removePending(id);
        resolve({ behavior: 'deny', message: 'Cancelled' });
      };
      const entry: PendingEntry = {
        approval: {
          id,
          toolName,
          input,
          askedAt: this.d.now(),
          canAlwaysAllow: (o.suggestions?.length ?? 0) > 0,
        },
        suggestions: o.suggestions,
        input,
        resolve,
        cleanup: () => {
          o.signal.removeEventListener('abort', onAbort);
        },
      };
      this.pending.set(id, entry);
      if (o.signal.aborted) {
        onAbort();
        return;
      }
      o.signal.addEventListener('abort', onAbort, { once: true });
      this.publishPending();
      this.publishState();
    });
  }

  private removePending(id: string): void {
    this.pending.get(id)?.cleanup();
    this.pending.delete(id);
    this.publishPending();
    this.publishState();
  }

  private publishPending(): void {
    this.d.emit({ type: 'pending', pending: [...this.pending.values()].map((e) => e.approval) });
  }

  private computeState(): ProxyState {
    if (this.state === 'error') return 'error';
    if (this.pending.size > 0) return 'needs_you';
    return this.turnActive ? 'running' : 'idle';
  }

  /** Recompute state, emit if it changed, and push the task snapshot on any state or pending change. */
  private publishState(): void {
    this.state = this.computeState();
    const key = `${this.state}:${this.pending.size}:${this.errorText ?? ''}`;
    if (key === this.lastTask) return;
    this.lastTask = key;
    this.d.emit({ type: 'state', state: this.state, ...(this.errorText !== undefined ? { error: this.errorText } : {}) });
    this.d.setTaskSnapshot({ state: this.state, pending: this.pending.size });
  }

  private apply(e: ProxyEvent): void {
    if (e.type === 'streaming') this.streamingText = e.text;
    else if (e.type === 'usage') this.usage = { ...this.usage, ...e.usage };
    else if (e.type === 'meta') {
      this.slashCommands = e.slashCommands;
      if (e.model) this.model = e.model;
    }
    this.d.emit(e);
  }

  private reduce(msg: SDKMessage): void {
    // An echo of a user message we already reduced must not bump the turn again.
    if (msg.type === 'user' && msg.uuid && this.adapter.items.has(msg.uuid)) return;
    const r = reduceSdkMessage(this.adapter, msg);
    this.adapter = r.state;
    for (const e of r.events) this.apply(e);
  }

  private async consume(q: QueryLike): Promise<void> {
    try {
      for await (const msg of q) {
        this.reduce(msg);
        if (msg.type === 'result') {
          this.turnActive = false;
          this.publishState();
          void this.refreshContext(q);
        }
      }
      this.fail('Session ended');
    } catch (e) {
      this.fail(e instanceof Error ? e.message : String(e));
    }
  }

  /** The stream is over: deny every pending approval and park in the error state. */
  private fail(message: string): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const e of entries) {
      e.cleanup();
      e.resolve({ behavior: 'deny', message: 'Session ended' });
    }
    if (entries.length) this.publishPending();
    this.errorText = message;
    this.state = 'error';
    this.lastTask = '';
    this.publishState();
  }

  private async refreshContext(q: QueryLike): Promise<void> {
    try {
      const r = await q.getContextUsage();
      const contextPct = Math.round(r.percentage);
      if (Number.isFinite(contextPct)) this.apply({ type: 'usage', usage: { contextPct } });
    } catch (e) {
      console.warn('SessionProxy: getContextUsage failed', e);
    }
  }
}

export type { ChatItem };
