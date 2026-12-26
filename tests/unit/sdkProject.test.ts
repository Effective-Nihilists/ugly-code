import { it, expect } from 'vitest';
import { resetMock, mockCalls } from '../helpers/uglyNativeMock';
import {
  createSdkProject,
  isSdkProject,
  sdkPreviewOrigin,
} from '../../client/studio/panels/sdkProject';

it('creates Rust projects through the scoped CLI without invoking a shell', async () => {
  resetMock({
    proc: (cmd, args) => ({
      stdout:
        JSON.stringify({
          schema: 1,
          command: args[0],
          kind: 'created',
          name: '/parent/Two words',
        }) + '\n{"schema":1,"command":"new","kind":"ok"}\n',
    }),
  });
  expect(await createSdkProject('/parent', 'Two words')).toBe(
    '/parent/Two words',
  );
  expect(await createSdkProject('/parent/Two words')).toBe('/parent/Two words');
  expect(
    mockCalls()
      .filter((c) => c.channel === 'process.spawn')
      .map((c) => c.payload),
  ).toMatchObject([
    { cmd: 'ugly', args: ['new', 'Two words', '--json'] },
    { cmd: 'ugly', args: ['init', '--json'] },
  ]);
  await expect(createSdkProject('/parent', '../bad')).rejects.toThrow();
});

it('detects the pin with the Cargo manifest and reports a refused overwrite', async () => {
  resetMock({
    files: {
      '/app/.ugly-sdk': '0.1.0',
      '/app/Cargo.toml': '',
      '/other/Cargo.toml': '',
    },
    proc: () => ({
      code: 1,
      stdout:
        '{"schema":1,"command":"init","kind":"error","message":"Expected an empty folder"}\n',
    }),
  });
  expect(await isSdkProject('/app')).toBe(true);
  expect(await isSdkProject('/other')).toBe(false);
  await expect(createSdkProject('/app')).rejects.toThrow('empty folder');
});

it('only accepts the CLI loopback preview URL', () => {
  expect(sdkPreviewOrigin('log\nUgly preview: http://127.0.0.1:4321\n')).toBe(
    'http://127.0.0.1:4321',
  );
  for (const host of [
    'public.example',
    '127.0.0.1:0',
    '127.0.0.1:65536',
    '127.0.0.1:42@public.example',
  ])
    expect(sdkPreviewOrigin('Ugly preview: http://' + host)).toBeUndefined();
});

it('reads pinned dependency paths offline and preserves shared byte counts', async () => {
  const { inspectSdkProject } =
    await import('../../client/studio/panels/sdkProject');
  const report = {
    schema: 1,
    command: 'inspect',
    kind: 'dependencies',
    startupBytes: 12,
    totalBytes: 12,
    rows: [
      {
        category: 'startup',
        path: ['app', 'ugly/text'],
        version: '1.1.0',
        bytes: 12,
        reason: 'Locked for line 1.1',
      },
      {
        category: 'deferred',
        path: ['app', 'ugly/ui', 'ugly/text'],
        version: '1.1.0',
        bytes: 0,
        reason: 'Locked for line 1.1 (shared)',
      },
    ],
  };
  resetMock({ proc: () => ({ stdout: JSON.stringify(report) }) });
  expect(await inspectSdkProject('/app')).toEqual(report);
  expect(
    mockCalls().find((c) => c.channel === 'process.spawn')?.payload,
  ).toMatchObject({ cmd: 'ugly', args: ['inspect', '--offline', '--json'] });
  resetMock({ proc: () => ({ stdout: '{}' }) });
  await expect(inspectSdkProject('/app')).rejects.toThrow(
    'invalid dependency report',
  );
});
