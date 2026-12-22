import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { z } from 'zod';

const Tool = z
  .object({
    name: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/),
    description: z.string().min(1).max(2048),
    inputSchema: z.object({ type: z.literal('object') }).loose(),
    executable: z.string().refine(isAbsolute),
  })
  .strict();
export type DynamicTool = z.infer<typeof Tool>;
export async function readDynamicTools(home: string) {
  const source = await readFile(
    join(home, '.ugly-code', 'dynamic-tools.json'),
    'utf8',
  ).catch((error: unknown) => {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT'
    )
      return '[]';
    throw error;
  });
  const tools = z.array(Tool).max(64).parse(JSON.parse(source));
  if (new Set(tools.map((t) => t.name)).size !== tools.length)
    throw new Error('Duplicate tool name.');
  return tools;
}

export const ToolCall = z.object({
  threadId: z.string(),
  namespace: z.null().optional(),
  tool: z.string(),
  arguments: z.record(z.string(), z.unknown()),
});
export const toolResponse = (success: boolean, text: string) => ({
  success,
  contentItems: [{ type: 'inputText', text }],
});

// Only a locally registered absolute executable can run. Arguments are JSON
// on stdin, never shell fragments, switches or environment variables.
export function runTool(executable: string, input: string, cwd: string) {
  return new Promise<ReturnType<typeof toolResponse>>((resolve) => {
    const child = execFile(
      executable,
      [],
      {
        cwd,
        env: { PATH: '/usr/bin:/bin' },
        timeout: 30000,
        killSignal: 'SIGKILL',
        maxBuffer: 1024 * 1024,
        encoding: 'utf8',
      },
      (err, stdout) => {
        resolve(
          err
            ? toolResponse(
                false,
                'Local tool failed or exceeded its output or time limit.',
              )
            : toolResponse(true, stdout),
        );
      },
    );
    child.stdin?.on('error', () => {
      /* completion reports the exit status */
    });
    child.stdin?.end(input);
  });
}
