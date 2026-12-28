import { describe, expect, it } from 'vitest';
import {
  CommitPayloadSchema,
  COMPUTER_METHODS,
  DiffPayloadSchema,
  NewSessionPayloadSchema,
  NewSessionResultSchema,
  AiListPayloadSchema,
  AiMessagePayloadSchema,
  AiPhoneInsertSchema,
  PHONE_TEXT_MAX,
  SendPayloadSchema,
  ReadFilePayloadSchema,
  ReposPayloadSchema,
  RestoreRecoveryPayloadSchema,
  SESSION_METHODS,
  TreePayloadSchema,
  UndoPayloadSchema,
  RELAY_TAG,
  RelayFrameSchema,
  RemoteCallInputSchema,
  RemoteListResultSchema,
  defaultComputerName,
  RemoteSnapshotSchema,
  jsonBytes,
  makeComputerId,
  relayOriginAllowed,
  trimInput,
  trimSnapshot,
} from '../../../shared/harness/remote';
import type { ProxySnapshot } from '../../../shared/harness/types';

const ids = {
  computerId: 'mbp-abcd1234',
  callId: 'call-0001-xyz',
  viewerId: 'view-0001-xyz',
};

function snap(items: ProxySnapshot['items']): ProxySnapshot {
  return {
    sessionId: 's1',
    cwd: '/w',
    harness: 'claude',
    state: 'idle',
    items,
    pending: [],
    streamingText: '',
    usage: {},
    slashCommands: [],
    model: '',
    turn: 1,
    queued: [],
  };
}

describe('relay protocol', () => {
  it('round-trips call, reply and event frames', () => {
    const frames = [
      {
        r: RELAY_TAG,
        kind: 'call',
        ...ids,
        sessionId: 's1',
        method: 'send',
        payload: { text: 'hi' },
      },
      { r: RELAY_TAG, kind: 'reply', ...ids, ok: true, result: { a: 1 } },
      {
        r: RELAY_TAG,
        kind: 'event',
        computerId: ids.computerId,
        sessionId: 's1',
        run: 'run-0001',
        seq: 3,
        event: { type: 'streaming', text: 'x' },
      },
    ];
    for (const f of frames) expect(RelayFrameSchema.parse(f)).toEqual(f);
  });

  it('refuses an unknown method and a frame without the tag', () => {
    expect(
      RemoteCallInputSchema.safeParse({ ...ids, method: 'setModel' }).success,
    ).toBe(false);
    expect(
      RemoteCallInputSchema.safeParse({ ...ids, method: 'list' }).success,
    ).toBe(true);
    // A phone of an older build still names its device: ignored, not refused.
    expect(
      RemoteCallInputSchema.parse({
        ...ids,
        device: { id: 'dev-0001-abcd', label: 'Safari on iPhone' },
        method: 'list',
      }),
    ).toEqual({ ...ids, method: 'list' });
    expect(
      RelayFrameSchema.safeParse({ kind: 'reply', ...ids, ok: true }).success,
    ).toBe(false);
  });

  it('refuses ids with odd characters', () => {
    expect(
      RemoteCallInputSchema.safeParse({
        ...ids,
        computerId: '../x',
        method: 'list',
      }).success,
    ).toBe(false);
    expect(
      RemoteCallInputSchema.safeParse({
        ...ids,
        sessionId: 'a/b',
        method: 'attach',
      }).success,
    ).toBe(false);
  });

  it('makes a readable, stable-format computer id', () => {
    expect(
      makeComputerId('Justin\u2019s MacBook Pro.local', () => 'AB12CD34EF'),
    ).toBe('justins-macbook-pro-ab12cd34');
    expect(makeComputerId('...', () => 'zz')).toBe('computer-zz000000');
    expect(defaultComputerName('studio-mac.local')).toBe('studio mac');
  });

  it('trims a snapshot to the newest items and cuts long tool output', () => {
    const items: ProxySnapshot['items'] = [];
    for (let i = 0; i < 200; i++)
      items.push({ kind: 'assistant', id: `a${i}`, turn: 1, text: `t${i}` });
    items.push({
      kind: 'tool',
      id: 't',
      turn: 1,
      name: 'Bash',
      input: {},
      status: 'done',
      resultText: 'x'.repeat(5000),
      paths: [],
    });
    const r = trimSnapshot(snap(items));
    expect(r.trimmed).toBe(true);
    expect(r.snap.items).toHaveLength(150);
    const last = r.snap.items.at(-1);
    expect(last?.kind === 'tool' && last.resultText?.length).toBe(2003);
  });

  it('marks oversized sub-agent reports for full retrieval', () => {
    const r = trimSnapshot(
      snap([
        {
          kind: 'subagent',
          id: 'task',
          description: 'Review',
          turn: 1,
          prompt: 'Check tests',
          report: 'x'.repeat(25000),
          status: 'done',
          background: false,
          toolUses: 0,
        },
      ]),
    );
    expect(r.snap.items[0]).toMatchObject({
      clipped: true,
      report: 'x'.repeat(20000) + '...',
    });
  });

  it('leaves a small snapshot alone', () => {
    const s = snap([{ kind: 'user', id: 'u', turn: 1, text: 'hi' }]);
    const r = trimSnapshot(s);
    expect(r).toEqual({ snap: s, trimmed: false });
    expect(jsonBytes({ a: '\u00e9' })).toBe(10);
  });

  it('a snapshot names the run its sequence numbers belong to', () => {
    expect(
      RemoteSnapshotSchema.safeParse({ snap: snap([]), seq: 0, trimmed: false })
        .success,
    ).toBe(false);
    expect(
      RemoteSnapshotSchema.safeParse({
        snap: snap([]),
        seq: 0,
        trimmed: false,
        run: 'run-0001',
      }).success,
    ).toBe(true);
  });

  it('cuts long strings in a tool input but keeps the path and a preview', () => {
    const big = 'x'.repeat(120 * 1024);
    const t = trimInput({
      file_path: '/w/big.ts',
      content: big,
      nested: { more: big },
      n: 3,
    });
    expect(t['file_path']).toBe('/w/big.ts');
    expect(t['n']).toBe(3);
    expect(
      typeof t['content'] === 'string' && t['content'].startsWith('xxxx'),
    ).toBe(true);
    expect(
      typeof t['content'] === 'string' && t['content'].length,
    ).toBeLessThan(2100);
    expect(String(t['content'])).toContain('more characters');
    expect(jsonBytes(t)).toBeLessThan(5000);
  });

  it('trims a 120 KB Write approval and tool item to fit a frame', () => {
    const big = 'y'.repeat(120 * 1024);
    const s = snap([
      {
        kind: 'tool',
        id: 't1',
        turn: 1,
        name: 'Write',
        input: { file_path: '/w/a.ts', content: big },
        status: 'running',
        paths: [],
      },
    ]);
    s.pending = [
      {
        id: 't1',
        toolName: 'Write',
        input: { file_path: '/w/a.ts', content: big },
        askedAt: 1,
        canAlwaysAllow: false,
      },
    ];
    const r = trimSnapshot(s);
    expect(r.trimmed).toBe(true);
    expect(jsonBytes(r.snap)).toBeLessThan(10_000);
    expect(r.snap.pending[0]?.input['file_path']).toBe('/w/a.ts');
    expect(r.snap.pending[0]?.id).toBe('t1');
  });

  it('a computer link connects only to production or a local dev server', () => {
    expect(relayOriginAllowed('https://code.ugly.bot')).toBe(true);
    expect(relayOriginAllowed('http://localhost:4321')).toBe(true);
    expect(relayOriginAllowed('http://127.0.0.1:4650')).toBe(true);
    expect(relayOriginAllowed('https://evil.example')).toBe(false);
    expect(relayOriginAllowed('http://code.ugly.bot')).toBe(false);
    expect(relayOriginAllowed('http://localhost.evil.example')).toBe(false);
    expect(relayOriginAllowed('not a url')).toBe(false);
  });
});

describe('phone methods for new session, Changes, Code and undo', () => {
  it('lists the new methods', () => {
    expect(COMPUTER_METHODS).toEqual([
      'list',
      'start',
      'pickerStart',
      'listDir',
      'findRepos',
      'gitWorkspace',
      'gitSearch',
      'githubAuth',
      'gitFile',
      'newSession',
      'setFavorite',
      'markSessionsSeen',
      'renameSession',
    ]);
    expect(SESSION_METHODS).toEqual([
      'attach',
      'historyChunk',
      'approvalChunk',
      'agentHistory',
      'stopSubagent',
      'editQueue',
      'steerQueued',
      'outputChunk',
      'send',
      'answer',
      'interrupt',
      'ping',
      'turns',
      'diff',
      'commits',
      'repos',
      'sessionWork',
      'sessionHistory',
      'previewFile',
      'previewSite',
      'resolveChatFile',
      'codeReview',
      'commit',
      'tree',
      'readFile',
      'chatPreview',
      'generatedImage',
      'uploadChunk',
      'attachDesktopFile',
      'settingsRead',
      'undoTurn',
      'undoPreview',
      'recoveries',
      'restoreRecovery',
      'aiComments.list',
      'aiComments.insert',
      'aiComments.edit',
      'aiComments.remove',
      'aiComments.message',
      'forkList',
      'forkCreate',
      'forkCompare',
      'forkDiff',
      'forkKeep',
      'forkSeen',
    ]);
    expect(PHONE_TEXT_MAX).toBe(60_000);
  });

  it('each new method round-trips through RemoteCallInputSchema', () => {
    const calls: [string, unknown][] = [
      ['pickerStart', undefined],
      ['listDir', { path: '/Users/me' }],
      ['findRepos', { refresh: true }],
      ['gitSearch', { query: 'widget' }],
      ['newSession', { cwd: '/Users/me/app' }],
      ['turns', undefined],
      ['diff', { root: '/r', scope: { kind: 'lastTurn' } }],
      ['commits', { root: '/r' }],
      ['repos', { paths: ['/r/a.ts'] }],
      ['commit', { root: '/r', paths: ['a.ts'], message: 'Fix' }],
      ['tree', { dir: '/r/src' }],
      ['readFile', { path: '/r/a.ts' }],
      ['chatPreview', { path: '/project/image.png', offset: 0 }],
      ['generatedImage', { name: 'exec-img.png', offset: 0 }],
      ['undoTurn', { turn: 2 }],
      ['undoPreview', { turn: 2 }],
      ['recoveries', undefined],
      ['restoreRecovery', { ref: 'refs/ugly-code/s1/recovery-1' }],
    ];
    for (const [method, payload] of calls) {
      const input = {
        ...ids,
        ...(COMPUTER_METHODS.includes(method as never)
          ? {}
          : { sessionId: 's1' }),
        method,
        ...(payload !== undefined ? { payload } : {}),
      };
      expect(RemoteCallInputSchema.parse(input)).toEqual(input);
      const frame = { r: RELAY_TAG, kind: 'call', ...input };
      expect(RelayFrameSchema.parse(frame)).toEqual(frame);
    }
  });

  it('validates the new payloads', () => {
    expect(NewSessionPayloadSchema.safeParse({ cwd: '' }).success).toBe(false);
    expect(
      DiffPayloadSchema.safeParse({ root: '/r', scope: { kind: 'turn' } })
        .success,
    ).toBe(false);
    expect(
      ReposPayloadSchema.safeParse({ paths: Array(5001).fill('/a') }).success,
    ).toBe(false);
    expect(
      ReposPayloadSchema.safeParse({ paths: Array(5000).fill('/a') }).success,
    ).toBe(true);
    const commit = { root: '/r', paths: ['a.ts'], message: 'Fix' };
    expect(CommitPayloadSchema.safeParse(commit).success).toBe(true);
    expect(
      CommitPayloadSchema.safeParse({ ...commit, paths: [] }).success,
    ).toBe(false);
    expect(
      CommitPayloadSchema.safeParse({
        ...commit,
        paths: Array(2001).fill('a'),
      }).success,
    ).toBe(false);
    expect(
      CommitPayloadSchema.safeParse({ ...commit, message: '' }).success,
    ).toBe(false);
    expect(
      CommitPayloadSchema.safeParse({
        ...commit,
        message: 'x'.repeat(5001),
      }).success,
    ).toBe(false);
    expect(TreePayloadSchema.safeParse({ dir: '' }).success).toBe(false);
    expect(ReadFilePayloadSchema.safeParse({ path: '/r/a' }).success).toBe(
      true,
    );
    expect(UndoPayloadSchema.safeParse({ turn: -1 }).success).toBe(false);
    expect(UndoPayloadSchema.safeParse({ turn: 1.5 }).success).toBe(false);
    expect(RestoreRecoveryPayloadSchema.safeParse({ ref: '' }).success).toBe(
      false,
    );
  });
});

describe('relay protocol: @ai comment methods', () => {
  it('new methods parse in RemoteCallInputSchema', () => {
    for (const method of [
      'aiComments.list',
      'aiComments.insert',
      'aiComments.edit',
      'aiComments.remove',
      'aiComments.message',
    ])
      expect(
        RemoteCallInputSchema.safeParse({ ...ids, sessionId: 's1', method })
          .success,
      ).toBe(true);
  });

  it('send accepts 40000 characters and refuses 40001', () => {
    expect(
      SendPayloadSchema.safeParse({ text: 'a'.repeat(40_000) }).success,
    ).toBe(true);
    expect(
      SendPayloadSchema.safeParse({ text: 'a'.repeat(40_001) }).success,
    ).toBe(false);
  });

  it('payload schemas bound their inputs and drop a phone-sent cwd', () => {
    expect(AiListPayloadSchema.safeParse({ cursor: -1 }).success).toBe(false);
    expect(AiListPayloadSchema.safeParse({}).success).toBe(true);
    const keys = Array.from({ length: 501 }, (_, i) => ({
      absPath: '/w/a.ts',
      line: i + 1,
    }));
    expect(AiMessagePayloadSchema.safeParse({ keys }).success).toBe(false);
    expect(
      AiMessagePayloadSchema.safeParse({ keys: keys.slice(0, 500) }).success,
    ).toBe(true);
    const p = AiPhoneInsertSchema.parse({
      cwd: '/etc',
      path: '/w/a.ts',
      beforeLine: 1,
      expectLine: 'x',
      text: 'hi',
    });
    expect('cwd' in p).toBe(false);
  });
});

describe('session rows: harness', () => {
  const base = {
    sessionId: 's1',
    title: 't',
    repo: 'r',
    lastActive: 1,
    status: 'idle',
    pending: 0,
  };
  it('carries a Codex row and still reads a row from an older computer', () => {
    const r = RemoteListResultSchema.parse({
      computer: { id: 'e2e-desk-k3m7q2zp', name: 'Desk' },
      sessions: [
        { ...base, harness: 'codex' },
        { ...base, sessionId: 's2' },
      ],
    });
    expect(r.sessions.map((s) => s.harness)).toEqual(['codex', undefined]);
  });
});

describe('new session: harness', () => {
  it('an old payload without harness still parses (Claude); Codex is named', () => {
    expect(NewSessionPayloadSchema.parse({ cwd: '/w/app' })).toEqual({
      cwd: '/w/app',
    });
    expect(
      NewSessionPayloadSchema.parse({ cwd: '/w/app', harness: 'codex' }),
    ).toEqual({ cwd: '/w/app', harness: 'codex' });
    expect(
      NewSessionPayloadSchema.safeParse({ cwd: '/w/app', harness: 'gpt' })
        .success,
    ).toBe(false);
  });

  it('the result carries the thread id and harness; an older computer sends only the id', () => {
    expect(
      NewSessionResultSchema.parse({ sessionId: 'thread-1', harness: 'codex' }),
    ).toEqual({ sessionId: 'thread-1', harness: 'codex' });
    expect(NewSessionResultSchema.parse({ sessionId: 'new-1' })).toEqual({
      sessionId: 'new-1',
    });
    expect(
      NewSessionResultSchema.safeParse({ sessionId: '../x', harness: 'codex' })
        .success,
    ).toBe(false);
  });
});
