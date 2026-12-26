import { native, permissions } from 'ugly-app/native';

import { z } from 'zod';

const sdkEvent = z.object({
  schema: z.literal(1),
  command: z.enum(['init', 'new']),
  kind: z.enum(['created', 'ok', 'error']),
  name: z.string().optional(),
  message: z.string().optional(),
});

export function grantSdk() {
  type Grant = Parameters<typeof permissions.request>[0];
  return permissions.request({ process: ['ugly'] } as unknown as Grant);
}

export async function isSdkProject(dir: string): Promise<boolean> {
  try {
    return (
      (await native.fs.exists(dir + '/.ugly-sdk')) &&
      (await native.fs.exists(dir + '/Cargo.toml'))
    );
  } catch {
    return false;
  }
}

export function sdkPreviewOrigin(stdout: string): string | undefined {
  const port = /^Ugly preview: http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\r?$/m.exec(
    stdout,
  )?.[1];
  return port && Number(port) <= 65535 ? 'http://127.0.0.1:' + port : undefined;
}

export async function createSdkProject(
  parent: string,
  name?: string,
): Promise<string> {
  if (
    !parent ||
    (name !== undefined &&
      (!name ||
        name === '.' ||
        name === '..' ||
        name.startsWith('-') ||
        /[/\\]/.test(name)))
  )
    throw Error('Choose a parent folder and a single new folder name.');
  await grantSdk();
  return new Promise((resolve, reject) => {
    const command = name ? 'new' : 'init';
    const child = native.process.spawn(
      'ugly',
      name ? ['new', name, '--json'] : ['init', '--json'],
      {
        cwd: parent,
      },
    );
    let output = '';
    child.onStdout((chunk) => {
      output += chunk;
    });
    child.onError((e) => {
      reject(Error(e));
    });
    child.onExit((code) => {
      try {
        const events = output
          .trim()
          .split('\n')
          .map((line) => sdkEvent.parse(JSON.parse(line)));
        const path = events.find(
          (e) => e.command === command && e.kind === 'created',
        )?.name;
        if (
          code !== 0 ||
          !path ||
          typeof path !== 'string' ||
          events.at(-1)?.kind !== 'ok'
        )
          throw Error(
            events.find((e) => e.kind === 'error')?.message ??
              'Studio could not create the Rust project.',
          );
        resolve(path);
      } catch (e) {
        reject(e instanceof Error ? e : Error(String(e)));
      }
    });
  });
}

const dependencies = z.object({
  kind: z.literal('dependencies'),
  command: z.literal('inspect'),
  schema: z.literal(1),
  startupBytes: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  rows: z.array(
    z.object({
      category: z.enum(['startup', 'deferred', 'source', 'build', 'test']),
      path: z.array(z.string()).min(2),
      version: z.string(),
      bytes: z.number().int().nonnegative(),
      reason: z.string(),
    }),
  ),
});

export type DependencyReport = z.infer<typeof dependencies>;

export async function inspectSdkProject(
  dir: string,
): Promise<DependencyReport> {
  await grantSdk();
  return new Promise((resolve, reject) => {
    const child = native.process.spawn(
      'ugly',
      ['inspect', '--offline', '--json'],
      { cwd: dir },
    );
    let output = '';
    child.onStdout((chunk) => {
      output += chunk;
    });
    child.onError((e) => {
      reject(Error(e));
    });
    child.onExit((code) => {
      try {
        const events = output
          .trim()
          .split('\n')
          .map(
            (line) => JSON.parse(line) as { kind?: string; message?: string },
          );
        const failure = events.find((e) => e.kind === 'error');
        if (code !== 0 || failure) {
          reject(
            Error(
              failure?.message ??
                'Check that the installed SDK supports ugly inspect.',
            ),
          );
          return;
        }
        resolve(
          dependencies.parse(events.find((e) => e.kind === 'dependencies')),
        );
      } catch {
        reject(Error('The SDK returned an invalid dependency report.'));
      }
    });
  });
}
