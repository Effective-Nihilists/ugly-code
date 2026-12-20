// The @ai comments API for the phone: the same AiCommentsApi shape the tray, send sheet and
// outcome cards use on the desktop, over the relay's session methods. The host resolves the
// folder from the session, so none of these carry a cwd.
import { z } from 'zod';
import {
  AiWriteResultSchema,
  type AiComment,
  type AiReadFileResult,
  type AiScan,
  type AiWriteResult,
} from '../../../shared/harness/aiCommentSchemas';
import { parseSentMessage } from '../../../shared/harness/aiCommentsMessage';
import {
  AiListResultSchema,
  AiMessageResultSchema,
} from '../../../shared/harness/remote';
import type { AiCommentsApi } from '../ui/aiCommentsApi';
import { friendlyError, type PageRelay } from './remoteClient';

/** A scan is at most this many pages (a guard against a host that never says it is done). */
const MAX_PAGES = 200;

const FileReplySchema = z.union([
  z.object({
    kind: z.literal('text'),
    text: z.string(),
    mtime: z.number(),
    editable: z.boolean(),
    truncated: z.literal(true).optional(),
  }),
  z.object({
    kind: z.literal('blocked'),
    reason: z.enum(['binary', 'large', 'unreadable', 'outside']),
  }),
]);

const BLOCKED_TEXT = {
  binary: 'This file is binary, so there is nothing to show.',
  large: 'This file is too large to open here.',
  unreadable: 'This file could not be read.',
  outside: 'That file is outside this session.',
} as const;

function errText(e: unknown): string {
  return friendlyError(e instanceof Error ? e.message : String(e));
}

export function phoneAiApi(
  relay: PageRelay,
  computerId: string,
  sessionId: string,
): AiCommentsApi {
  const write = async (
    method: string,
    payload: unknown,
  ): Promise<AiWriteResult> => {
    try {
      return await relay.call(
        computerId,
        method,
        { sessionId, payload },
        AiWriteResultSchema,
      );
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
  };
  return {
    async scan(): Promise<AiScan> {
      const comments: AiComment[] = [];
      let scanId: string | undefined;
      let cursor = 0;
      let truncated = false;
      let timedOut = false;
      const errors: string[] = [];
      try {
        for (let page = 0; page < MAX_PAGES; page++) {
          const r = await relay.call(
            computerId,
            'aiComments.list',
            {
              sessionId,
              payload: scanId === undefined ? {} : { scanId, cursor },
            },
            AiListResultSchema,
          );
          scanId = r.scanId;
          comments.push(...r.comments);
          truncated = truncated || r.truncated;
          timedOut = timedOut || r.timedOut;
          for (const e of r.errors ?? [])
            if (!errors.includes(e)) errors.push(e);
          if (r.next === null || r.next <= cursor) break;
          cursor = r.next;
        }
      } catch (e) {
        throw new Error(errText(e));
      }
      return {
        comments,
        truncated,
        timedOut,
        scannedAt: Date.now(),
        errors,
      };
    },
    insert: (r) => write('aiComments.insert', r),
    edit: (r) => write('aiComments.edit', r),
    remove: (r) => write('aiComments.remove', r),
    async readFile(path): Promise<AiReadFileResult> {
      try {
        const r = await relay.call(
          computerId,
          'readFile',
          { sessionId, payload: { path } },
          FileReplySchema,
        );
        if (r.kind === 'blocked')
          return { ok: false, error: BLOCKED_TEXT[r.reason] };
        return {
          ok: true,
          text: r.text,
          mtime: r.mtime,
          ...(r.truncated === true ? { truncated: true as const } : {}),
        };
      } catch (e) {
        return { ok: false, error: errText(e) };
      }
    },
  };
}

/**
 * The session's folder, worked out from the host's own message builder: the phone has no
 * cwd, but the host shows each path relative to it, so absPath minus that path is the folder.
 * Empty when no comment lies inside it (the message then shows absolute paths).
 */
export async function inferSessionCwd(
  relay: PageRelay,
  computerId: string,
  sessionId: string,
  comments: AiComment[],
): Promise<string> {
  const picks = comments.slice(0, 20);
  if (picks.length === 0) return '';
  try {
    const r = await relay.call(
      computerId,
      'aiComments.message',
      {
        sessionId,
        payload: {
          keys: picks.map((c) => ({ absPath: c.absPath, line: c.line })),
        },
      },
      AiMessageResultSchema,
    );
    const refs = parseSentMessage(r.text) ?? [];
    for (const [i, ref] of refs.entries()) {
      if (i >= picks.length) break;
      const abs = picks[i].absPath;
      if (ref.path === abs) continue;
      if (abs.endsWith(`/${ref.path}`))
        return abs.slice(0, abs.length - ref.path.length - 1);
    }
  } catch {
    // no folder: the message shows absolute paths
  }
  return '';
}
