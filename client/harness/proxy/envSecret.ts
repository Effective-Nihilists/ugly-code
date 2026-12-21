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

/** Secrets Studio hands a harness task through its environment. */
export const TASK_ENV_SECRETS = ['UGLY_AUTH_TOKEN'] as const;

/**
 * A copy of `env` without the task secrets, for a process the task starts while it
 * keeps them itself (the index task's computer link reads UGLY_AUTH_TOKEN).
 */
export function envWithoutSecrets(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- the whole point
  for (const name of TASK_ENV_SECRETS) delete out[name];
  return out;
}
