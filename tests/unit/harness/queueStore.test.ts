import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { queueStore } from '../../../client/harness/proxy/queueStore';
import { PendingQueue } from '../../../client/harness/proxy/pendingQueue';

it('keeps pending messages across snapshots, isolates agents and sessions, and removes handed-off entries', () => {
  const home = mkdtempSync(join(tmpdir(), 'queue-test-'));
  try {
    const store = queueStore(home, 'codex');
    const queue = new PendingQueue(store, 'thread');
    queue.push('a');
    queue.push('b');
    expect(queue.prepare()).toBe('a');
    queue.push('c');
    expect(queueStore(home, 'codex').read('thread')).toEqual(['a', 'b', 'c']);
    expect(queueStore(home, 'claude').read('thread')).toEqual([]);
    expect(store.read('other')).toEqual([]);
    queue.commit();
    expect(store.read('thread')).toEqual(['b', 'c']);
    queue.steered(1);
    expect(store.read('thread')).toEqual(['b']);
    expect(queue.clear()).toEqual(['b']);
    expect(store.read('thread')).toEqual([]);
    expect(() => store.write('../escape', ['x'])).toThrow();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it('never acknowledges an unsaved message or discards an uncommitted head', () => {
  const store = {
    read: () => ['waiting'],
    write: () => {
      throw new Error('disk full');
    },
  };
  const queue = new PendingQueue(store, 'thread');
  queue.restore();
  expect(() => queue.push('other')).toThrow();
  expect(queue.prepare()).toBe('waiting');
  expect(() => queue.commit()).toThrow();
  expect(queue.rollback()).toBe(true);
  expect(queue.entries).toEqual(['waiting']);
});
