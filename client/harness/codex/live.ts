import { z } from 'zod';
import type { LiveAction, LiveReply } from '../../../shared/harness/codexLive';
import type { AppServer } from './appServer';

export class CodexLive {
  private voice:
    | { key: string; resolve: (s: string) => void; reject: (e: Error) => void }
    | undefined;
  constructor(private readonly notify: (text: string) => void) {}

  private currentKey() {
    return this.voice?.key;
  }

  receive(method: string, params: unknown, threadId: string | undefined) {
    if (!threadId || !method.startsWith('thread/realtime/')) return false;
    const p = z
      .object({
        threadId: z.literal(threadId),
        sdp: z.string().min(1).optional(),
        message: z.string().optional(),
        role: z.string().optional(),
        text: z.string().optional(),
      })
      .safeParse(params);
    if (!p.success || !this.voice) return true;
    const { sdp, message, text, role } = p.data;
    if (method === 'thread/realtime/sdp' && sdp) this.voice.resolve(sdp);
    if (method === 'thread/realtime/transcript/done' && text)
      this.notify(`${role ?? 'Voice'} · ${text}`);
    if (
      method === 'thread/realtime/error' ||
      method === 'thread/realtime/closed'
    ) {
      const reason = message ?? 'Voice session ended.';
      this.voice.reject(new Error(reason));
      this.voice = undefined;
      this.notify(reason);
    }
    return true;
  }

  async run(
    app: AppServer,
    threadId: string,
    turn: () => string | undefined,
    request: LiveAction,
  ): Promise<LiveReply> {
    if (request.action === 'attach') {
      const turnId = turn();
      if (!turnId)
        throw new Error('Attach an environment while Codex is working.');
      const { environmentId, endpoint, cwd } = request;
      if (endpoint)
        await app.request('environment/add', {
          environmentId,
          execServerUrl: endpoint,
          connectTimeoutMs: 10000,
        });
      const { status } = await app.call(
        'environment/status',
        { environmentId },
        z.object({ status: z.string() }),
      );
      if (status !== 'ready')
        throw new Error(
          `Environment ${environmentId} is ${status}. Try again without the URL once connected.`,
        );
      if (turnId !== turn())
        throw new Error('Turn changed before attachment. Try again.');
      await app.request('thread/environment/attach', {
        threadId,
        turnId,
        environmentId,
        cwd,
      });
      this.notify(`Attached ${environmentId} · ${cwd}`);
      return {};
    }
    const { key } = request;
    if (request.action === 'stop') {
      if (this.voice?.key === key) {
        this.voice.reject(new Error('Voice cancelled.'));
        this.voice = undefined;
        await app.request('thread/realtime/stop', { threadId });
      }
      return {};
    }
    if (this.voice) throw new Error('Voice is already active in this session.');
    const answer = new Promise<string>((resolve, reject) => {
      this.voice = { key, resolve, reject };
    });
    const timeout = setTimeout(() => {
      if (this.voice?.key === key)
        this.voice.reject(new Error('Voice connection timed out.'));
    }, 20000);
    try {
      const [sdp] = await Promise.all([
        answer,
        app.request('thread/realtime/start', {
          threadId,
          outputModality: 'audio',
          transport: { type: 'webrtc', sdp: request.sdp },
        }),
      ]);
      if (this.currentKey() !== key) throw new Error('Voice session ended.');
      return { sdp };
    } catch (e) {
      if (this.currentKey() === key) {
        this.voice = undefined;
        void app
          .request('thread/realtime/stop', { threadId })
          .catch(() => undefined);
      }
      throw e;
    } finally {
      clearTimeout(timeout);
    }
  }
}
