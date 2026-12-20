// A secret handed to the task through its environment is read once and removed, so
// nothing Claude starts (Bash commands, hooks, stdio MCP servers) inherits it.

/** The value of `name` (undefined when unset or empty), deleted from `env`. */
export function takeEnvSecret(
  env: NodeJS.ProcessEnv,
  name: string,
): string | undefined {
  const v = env[name];
  // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- the whole point
  delete env[name];
  return v === undefined || v === '' ? undefined : v;
}
