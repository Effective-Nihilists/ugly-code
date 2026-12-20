import { describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import {
  inferSessionCwd,
  phoneAiApi,
} from '../../../client/harness/remote/phoneAiApi';
import {
  SIGN_IN_AGAIN,
  type PageRelay,
} from '../../../client/harness/remote/remoteClient';
import { aiCommentsMessage } from '../../../shared/harness/aiCommentsMessage';
import type { AiComment } from '../../../shared/harness/aiCommentSchemas';

vi.mock('ugly-app/native', () => ({ native: {}, taskEntryUrl: () => '' }));

const C = 'mbp-abcd1234';
const S = 'sess-1';

function comment(n: number, over: Partial<AiComment> = {}): AiComment {
  return {
    absPath: `/w/app/src/f${n}.ts`,
    repo: 'app',
    relPath: `src/f${n}.ts`,
    line: n,
    endLine: n,
    opener: '//',
    body: `body ${n}`,
    rawLines: [`// @ai body ${n}`],
    origin: { kind: 'uncommitted' },
    byAgent: false,
    insertedHere: false,
    inSessionChange: false,
    ...over,
  };
}

interface Call {
  method: string;
  o: { sessionId?: string; payload?: unknown };
}

function fakeRelay(handler: (method: string, payload: unknown) => unknown): {
  relay: PageRelay;
  calls: Call[];
} {
  const calls: Call[] = [];
  const relay: PageRelay = {
    viewerId: 'v',
    call: ((_c: string, method: string, o: Call['o'], schema: z.ZodType) => {
      calls.push({ method, o });
      try {
        return Promise.resolve(schema.parse(handler(method, o.payload)));
      } catch (e) {
        return Promise.reject(e instanceof Error ? e : new Error(String(e)));
      }
    }) as PageRelay['call'],
    onEvent: () => () => undefined,
  };
  return { relay, calls };
}

describe('phoneAiApi', () => {
  it('phoneAiApi follows pages until next is null, reusing the scanId', async () => {
    const pages = [
      { scanId: 'scan-1', comments: [comment(1), comment(2)], next: 2 },
      { scanId: 'scan-1', comments: [comment(3)], next: null },
    ];
    let i = 0;
    const { relay, calls } = fakeRelay(() => ({
      ...pages[i++],
      truncated: false,
      timedOut: false,
    }));
    const scan = await phoneAiApi(relay, C, S).scan();
    expect(scan.comments.map((c) => c.line)).toEqual([1, 2, 3]);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.method).toBe('aiComments.list');
    expect(calls[0]?.o.sessionId).toBe(S);
    expect(calls[1]?.o.payload).toEqual({ scanId: 'scan-1', cursor: 2 });
  });

  it('keeps the clipped flag and the truncated flags of the scan', async () => {
    const { relay } = fakeRelay(() => ({
      scanId: 'a',
      comments: [{ ...comment(1), clipped: true }],
      next: null,
      truncated: true,
      timedOut: true,
    }));
    const scan = await phoneAiApi(relay, C, S).scan();
    expect(scan.comments[0]?.clipped).toBe(true);
    expect(scan.truncated).toBe(true);
    expect(scan.timedOut).toBe(true);
  });

  it('keeps the scan errors and the noEdit flag', async () => {
    const { relay } = fakeRelay(() => ({
      scanId: 'a',
      comments: [{ ...comment(1), noEdit: true }],
      next: null,
      truncated: false,
      timedOut: false,
      errors: ['/w/app: fatal: bad object HEAD'],
    }));
    const scan = await phoneAiApi(relay, C, S).scan();
    expect(scan.comments[0]?.noEdit).toBe(true);
    expect(scan.errors).toEqual(['/w/app: fatal: bad object HEAD']);
  });

  it('stops when a page does not advance the cursor', async () => {
    const { relay, calls } = fakeRelay(() => ({
      scanId: 'a',
      comments: [comment(1)],
      next: 0,
      truncated: false,
      timedOut: false,
    }));
    await phoneAiApi(relay, C, S).scan();
    expect(calls.length).toBeLessThan(5);
  });

  it('phoneAiApi maps relay errors to friendlyError text', async () => {
    const { relay } = fakeRelay(() => {
      throw new Error('requires authentication');
    });
    const api = phoneAiApi(relay, C, S);
    await expect(api.scan()).rejects.toThrow(SIGN_IN_AGAIN);
    expect(
      await api.insert({
        path: '/w/a.ts',
        beforeLine: 1,
        expectLine: '',
        text: 'x',
      }),
    ).toEqual({ ok: false, error: SIGN_IN_AGAIN });
    expect(await api.readFile('/w/a.ts')).toEqual({
      ok: false,
      error: SIGN_IN_AGAIN,
    });
  });

  it('sends writes as session methods without a cwd', async () => {
    const { relay, calls } = fakeRelay(() => ({ ok: true, line: 4 }));
    const api = phoneAiApi(relay, C, S);
    const r = {
      path: '/w/a.ts',
      line: 4,
      rawLines: ['// @ai x'],
      text: 'y',
    };
    expect(await api.edit(r)).toEqual({ ok: true, line: 4 });
    await api.remove({ path: r.path, line: r.line, rawLines: r.rawLines });
    await api.insert({
      path: '/w/a.ts',
      beforeLine: 2,
      expectLine: 'a',
      text: 'z',
    });
    expect(calls.map((c) => c.method)).toEqual([
      'aiComments.edit',
      'aiComments.remove',
      'aiComments.insert',
    ]);
    expect(calls[0]?.o.payload).toEqual(r);
  });

  it('readFile maps the session readFile reply', async () => {
    const replies: unknown[] = [
      { kind: 'text', text: 'a\nb', mtime: 7, editable: true },
      { kind: 'text', text: 'a', mtime: 8, editable: true, truncated: true },
      { kind: 'blocked', reason: 'binary' },
    ];
    let i = 0;
    const { relay, calls } = fakeRelay(() => replies[i++]);
    const api = phoneAiApi(relay, C, S);
    expect(await api.readFile('/w/a.ts')).toEqual({
      ok: true,
      text: 'a\nb',
      mtime: 7,
    });
    expect(await api.readFile('/w/a.ts')).toEqual({
      ok: true,
      text: 'a',
      mtime: 8,
      truncated: true,
    });
    const blocked = await api.readFile('/w/b.bin');
    expect(blocked.ok).toBe(false);
    expect(calls[0]?.method).toBe('readFile');
    expect(calls[0]?.o.payload).toEqual({ path: '/w/a.ts' });
  });
});

describe('inferSessionCwd', () => {
  const msg = (cwd: string) =>
    aiCommentsMessage(
      [{ absPath: '/w/app/src/f1.ts', line: 1, body: 'body 1' }],
      cwd,
    ).text;

  it('derives the folder from the host-built message', async () => {
    const { relay, calls } = fakeRelay(() => ({ text: msg('/w/app') }));
    const cwd = await inferSessionCwd(relay, C, S, [comment(1)]);
    expect(cwd).toBe('/w/app');
    expect(calls[0]?.method).toBe('aiComments.message');
  });

  it('is empty when no comment is inside the folder', async () => {
    const { relay } = fakeRelay(() => ({ text: msg('/elsewhere') }));
    expect(await inferSessionCwd(relay, C, S, [comment(1)])).toBe('');
  });
});
