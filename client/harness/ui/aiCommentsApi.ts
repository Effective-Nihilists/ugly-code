// The one interface the tray, send sheet and outcome cards use to reach the @ai comments.
// The desktop one talks to the index task; a phone one can implement the same shape.
import type {
  AiEditRequest,
  AiInsertRequest,
  AiReadFileResult,
  AiRemoveRequest,
  AiScan,
  AiWriteResult,
} from '../../../shared/harness/aiCommentSchemas';
import {
  editAiCommentViaTask,
  insertAiCommentViaTask,
  readFileViaTask,
  removeAiCommentViaTask,
  scanAiCommentsViaTask,
} from '../index/indexClient';

export interface AiCommentsApi {
  scan(): Promise<AiScan>;
  insert(r: Omit<AiInsertRequest, 'cwd'>): Promise<AiWriteResult>;
  edit(r: Omit<AiEditRequest, 'cwd'>): Promise<AiWriteResult>;
  remove(r: Omit<AiRemoveRequest, 'cwd'>): Promise<AiWriteResult>;
  readFile(path: string): Promise<AiReadFileResult>;
}

const READ_MAX_BYTES = 262144;

export function desktopAiApi(o: {
  sessionId: string;
  cwd: string;
  agentPaths: () => string[];
  /** Files each turn wrote; a turn with no snapshot is credited by these. */
  turnPaths?: () => { turn: number; paths: string[] }[];
}): AiCommentsApi {
  return {
    scan: () => {
      const turnPaths = o.turnPaths?.() ?? [];
      return scanAiCommentsViaTask({
        cwd: o.cwd,
        sessionId: o.sessionId,
        agentPaths: o.agentPaths(),
        ...(turnPaths.length > 0 ? { turnPaths } : {}),
      });
    },
    insert: (r) => insertAiCommentViaTask({ ...r, cwd: o.cwd }),
    edit: (r) => editAiCommentViaTask({ ...r, cwd: o.cwd }),
    remove: (r) => removeAiCommentViaTask({ ...r, cwd: o.cwd }),
    readFile: (path) =>
      readFileViaTask({ cwd: o.cwd, path, maxBytes: READ_MAX_BYTES }),
  };
}
