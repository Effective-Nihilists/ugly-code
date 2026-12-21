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
