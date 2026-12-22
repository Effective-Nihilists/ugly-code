// Each session's model, effort and ultracode, kept on this computer by the
// session's proxy task: ~/.ugly-code/session-choice/<sessionId>.json, plus
// the last pick in any session of the same harness (the default for one without
// its own): last.json for Claude, last-codex.json for Codex. Claude Code keeps none of this across processes, so the proxy re-applies
// it whenever it starts the session (reload, idle-stop, resume, the phone).
// Writes are atomic (temp + rename); a missing or corrupt file reads as no pick.
import { CodexPermissionSchema } from '../../../shared/harness/codexPermissions';
import { join } from 'node:path';
import { ClaudeLimit } from '../../../shared/harness/agentSettings';
import { z } from 'zod';
import { ClaudePermissionSchema } from '../../../shared/harness/claudePermissions';
import {
  resolveChoice,
  SessionChoiceSchema,
  type SessionChoice,
} from '../../../shared/harness/sessionChoice';
import type { HarnessKind } from '../../../shared/harness/types';

export interface ChoiceFs {
  readFile: (path: string) => Promise<string>;
  writeFile: (path: string, data: string) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
  mkdir: (path: string) => Promise<void>;
}

const ID_RE = /^[0-9a-f-]{8,64}$/i;

function dir(home: string): string {
  return join(home, '.ugly-code', 'session-choice');
}

function lastPath(home: string, harness: HarnessKind): string {
  return join(dir(home), harness === 'codex' ? 'last-codex.json' : 'last.json');
}

function sessionPath(home: string, sessionId: string): string {
  if (!ID_RE.test(sessionId)) throw new Error('not a session id');
  return join(dir(home), `${sessionId}.json`);
}

async function read(fs: ChoiceFs, path: string): Promise<SessionChoice | null> {
  let raw: string;
  try {
    raw = await fs.readFile(path);
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  const r = SessionChoiceSchema.safeParse(parsed);
  if (r.success) return r.data;
  console.error(`harness-proxy: ${path} is not a session choice; ignored`);
  return null;
}

async function write(
  fs: ChoiceFs,
  path: string,
  c: SessionChoice | PermissionChoice | number | null,
): Promise<void> {
  const tmp = `${path}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(c)}\n`);
  await fs.rename(tmp, path);
}

// This limit belongs only to one Claude session. Never copy it to the
// last-used model settings or share it with asset tools.
export function claudeLimitStore(
  fs: ChoiceFs,
  home: string,
  sessionId: string,
) {
  const path = () => sessionPath(home, sessionId) + '.claude-limit';
  return {
    async read() {
      try {
        return ClaudeLimit.parse(JSON.parse(await fs.readFile(path())));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw new Error(
          'Cannot read the saved Claude spending limit. Check ' +
            path() +
            ' before restarting.',
        );
      }
    },
    async save(usd: number | null) {
      await fs.mkdir(dir(home));
      await write(fs, path(), ClaudeLimit.parse(usd));
    },
  };
}

/** The pick a session starts with: its own, else the last pick, else {} (Claude Code's defaults). */
export async function loadChoice(
  fs: ChoiceFs,
  home: string,
  harness: HarnessKind,
  sessionId: string,
): Promise<SessionChoice> {
  const own = await read(fs, sessionPath(home, sessionId));
  if (own) return own;
  return resolveChoice(null, await read(fs, lastPath(home, harness)));
}

/** Keep a pick for this session and as the default for new ones of its harness. */
export async function saveChoice(
  fs: ChoiceFs,
  home: string,
  harness: HarnessKind,
  sessionId: string,
  c: SessionChoice,
): Promise<void> {
  const path = sessionPath(home, sessionId);
  await fs.mkdir(dir(home));
  await write(fs, path, c);
  await write(fs, lastPath(home, harness), c);
}

/**
 * The pick a starting proxy applies. A session without its own takes the last
 * pick and keeps it (written as its own), so a later pick in another session
 * does not change it.
 */
export async function startChoice(
  fs: ChoiceFs,
  home: string,
  harness: HarnessKind,
  sessionId: string,
): Promise<SessionChoice> {
  const path = sessionPath(home, sessionId);
  const own = await read(fs, path);
  if (own) return own;
  const last = await read(fs, lastPath(home, harness));
  if (!last) return {};
  await fs.mkdir(dir(home));
  await write(fs, path, last);
  return last;
}

// Permissions are per agent on this computer. They are separate from model
// choices so an old session's model cannot restore previously revoked access.
const PermissionChoiceSchema = z.discriminatedUnion('harness', [
  z
    .object({ harness: z.literal('claude'), mode: ClaudePermissionSchema })
    .strict(),
  z
    .object({
      harness: z.literal('codex'),
      fullAccess: z.boolean(),
      mode: CodexPermissionSchema.optional(),
    })
    .strict(),
]);
type PermissionChoice = z.infer<typeof PermissionChoiceSchema>;
function permissionPath(home: string, harness: HarnessKind): string {
  return join(dir(home), `permissions-${harness}.json`);
}
export async function loadPermission(
  fs: ChoiceFs,
  home: string,
  harness: HarnessKind,
): Promise<PermissionChoice | null> {
  try {
    const pick = PermissionChoiceSchema.parse(
      JSON.parse(await fs.readFile(permissionPath(home, harness))),
    );
    return pick.harness === harness ? pick : null;
  } catch {
    return null;
  }
}
export async function savePermission(
  fs: ChoiceFs,
  home: string,
  pick: PermissionChoice,
): Promise<void> {
  await fs.mkdir(dir(home));
  await write(fs, permissionPath(home, pick.harness), pick);
}
