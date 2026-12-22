import { type QueueEdit } from '../../../shared/harness/queueEdit';
import type { QueueStore } from './queueStore';

/** Only the session task writes. Keep the head on disk during snapshotting,
 * then remove it before handing off to the agent. An ambiguous delivery must
 * never replay a turn on reconnect. */
export class PendingQueue {
  private waiting: string[] = [];
  private preparing: string | undefined;
  constructor(
    private readonly store?: QueueStore,
    private readonly id = '',
  ) {}
  restore(): void {
    this.waiting = this.store?.read(this.id) ?? [];
  }
  get length(): number {
    return this.waiting.length;
  }
  get entries(): readonly string[] {
    return this.waiting;
  }
  private replace(next: string[]): void {
    this.store?.write(
      this.id,
      this.preparing === undefined ? next : [this.preparing, ...next],
    );
    this.waiting = next;
  }
  push(text: string): void {
    this.replace([...this.waiting, text]);
  }
  edit({ expected, index, change }: QueueEdit) {
    const text = this.waiting[index];
    if (
      this.preparing !== undefined ||
      index < 0 ||
      index >= this.waiting.length ||
      expected.length !== this.waiting.length ||
      expected.some((v, i) => this.waiting[i] !== v)
    )
      throw new Error('The queue changed. Reopen the message.');
    const next = this.waiting.slice();
    if ('move' in change) {
      const to = index + (change.move === 'up' ? -1 : 1);
      if (to < 0 || to >= next.length)
        throw new Error('Invalid queue position.');
      next.splice(index, 1);
      next.splice(to, 0, text);
    } else if ('remove' in change) next.splice(index, 1);
    else next[index] = change.text;
    this.replace(next);
  }
  clear(): string[] {
    const back = this.waiting;
    if (back.length) this.replace([]);
    return back;
  }
  prepare(): string | undefined {
    this.preparing = this.waiting.shift();
    return this.preparing;
  }
  commit(): void {
    if (this.preparing === undefined) return;
    this.store?.write(this.id, this.waiting);
    this.preparing = undefined;
  }
  rollback(): boolean {
    if (this.preparing === undefined) return false;
    this.waiting.unshift(this.preparing);
    this.preparing = undefined;
    return true;
  }
  steered(index: number): void {
    // Already accepted by Codex. Never dispatch it again in this process,
    // even when the following disk update fails.
    this.waiting.splice(index, 1);
    this.store?.write(this.id, this.waiting);
  }
}
