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
