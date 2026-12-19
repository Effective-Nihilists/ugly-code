import { describe, expect, it } from 'vitest';
import type { ReadAccessInput } from 'ugly-app/server';
import { createCodeReadGuard } from '../../server/readGuard';

const rows: Record<string, Record<string, { userId: string }>> = {
  codingSession: { 's-alice': { userId: 'alice' } },
  codingSessionMessage: { 's-alice:1': { userId: 'alice' } },
  codingInteraction: { 'i-alice': { userId: 'alice' } },
  recentProject: { 'p-alice': { userId: 'alice' } },
};
const guard = createCodeReadGuard(() => ({
  getDoc: <T>(c: unknown, id: string): Promise<T | null> => {
    const name = (c as { name?: string }).name ?? '';
    return Promise.resolve((rows[name]?.[id] ?? null) as T | null);
  },
}));

const read = (input: Partial<ReadAccessInput>): Promise<boolean> =>
  guard({
    userId: 'alice',
    collection: 'codingSession',
    operation: 'docs',
    ...input,
  });

const OWN = [
  'codingSession',
  'codingSessionMessage',
  'codingInteraction',
  'recentProject',
];

describe('ugly-code read guard', () => {
  it.each(OWN)('allows trackDocs scoped to the caller on %s', async (c) => {
    // What the Workers track path hands the guard: userId forced to the caller.
    expect(
      await read({
        collection: c,
        filter: { sessionId: 's-alice', userId: 'alice' },
      }),
    ).toBe(true);
  });

  it.each(OWN)("refuses unscoped or another user's rows on %s", async (c) => {
    expect(await read({ collection: c, filter: {} })).toBe(false);
    expect(await read({ collection: c })).toBe(false);
    expect(await read({ collection: c, filter: { userId: 'bob' } })).toBe(
      false,
    );
    expect(
      await read({ collection: c, userId: 'bob', filter: { userId: 'alice' } }),
    ).toBe(false);
    expect(
      await read({ collection: c, filter: { userId: { $ne: 'x' } } }),
    ).toBe(false);
    expect(await read({ collection: c, operation: 'query', query: [] })).toBe(
      false,
    );
    expect(
      await read({ collection: c, userId: null, filter: { userId: 'alice' } }),
    ).toBe(false);
  });

  it('allows a doc read (live delta check) only for the owner', async () => {
    const cases: [string, string][] = [
      ['codingSession', 's-alice'],
      ['codingSessionMessage', 's-alice:1'],
      ['codingInteraction', 'i-alice'],
      ['recentProject', 'p-alice'],
    ];
    for (const [c, id] of cases) {
      expect(await read({ collection: c, operation: 'doc', id })).toBe(true);
      expect(
        await read({ collection: c, operation: 'doc', id, userId: 'bob' }),
      ).toBe(false);
    }
    expect(
      await read({
        collection: 'codingSession',
        operation: 'doc',
        id: 'missing',
      }),
    ).toBe(false);
  });

  it("allows transient (never persisted) message frames in the caller's own session", async () => {
    expect(
      await read({
        collection: 'codingSessionMessage',
        operation: 'doc',
        id: 's-alice:7',
      }),
    ).toBe(true);
    expect(
      await read({
        collection: 'codingSessionMessage',
        operation: 'doc',
        id: 's-alice:7',
        userId: 'bob',
      }),
    ).toBe(false);
    expect(
      await read({
        collection: 'codingSessionMessage',
        operation: 'doc',
        id: 'nosession:7',
      }),
    ).toBe(false);
  });

  it.each([
    'todo',
    'conversation',
    'message',
    'collabDoc',
    'userSettings',
    'codingRunRequest',
  ])('refuses %s even scoped to the caller', async (c) => {
    expect(await read({ collection: c, filter: { userId: 'alice' } })).toBe(
      false,
    );
    expect(await read({ collection: c, operation: 'doc', id: 'alice' })).toBe(
      false,
    );
  });

  it('leaves framework collections to the framework rules', async () => {
    expect(
      await read({
        collection: 'debugLogSession',
        operation: 'doc',
        id: 'alice',
      }),
    ).toBe(true);
  });
});
