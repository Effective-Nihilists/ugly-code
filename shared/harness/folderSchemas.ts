// Payloads and replies of the harness-index task's folder picker calls
// (homeDir, pickerStart, setLastFolder, listDir, findRepos). Both sides safeParse.
import { z } from 'zod';

export const PathPayloadSchema = z.object({
  path: z.string().min(1).max(4096),
});

const HarnessPickSchema = z.enum(['claude', 'codex']);

/** setLastFolder: the folder, and the agent picked with it (absent: unchanged). */
export const SetLastFolderPayloadSchema = PathPayloadSchema.extend({
  harness: HarnessPickSchema.optional(),
});
export const FindReposPayloadSchema = z
  .object({ refresh: z.boolean().optional() })
  .optional();

export const HomeDirReplySchema = z.object({ home: z.string() });

export const PickerStartReplySchema = z.object({
  home: z.string(),
  /** The last folder used if it still exists, otherwise home. */
  start: z.string(),
  /** The agent picked last time; absent when none was ever saved. */
  harness: HarnessPickSchema.optional(),
});

export const FolderEntrySchema = z.object({
  name: z.string(),
  isDir: z.boolean(),
  isRepo: z.boolean(),
  branch: z.string().optional(),
});

export const ListDirReplySchema = z.union([
  z.object({
    path: z.string(),
    parent: z.string().nullable(),
    isRepo: z.boolean(),
    branch: z.string().optional(),
    entries: z.array(FolderEntrySchema),
  }),
  z.object({ error: z.string() }),
]);

export const FoundRepoSchema = z.object({
  path: z.string(),
  name: z.string(),
  branch: z.string().optional(),
  lastUsed: z.number().optional(),
  mtime: z.number().optional(),
});

export const FindReposReplySchema = z.object({
  repos: z.array(FoundRepoSchema),
  scannedAt: z.number(),
  /** A background rescan is running; ask again shortly for fresher results. */
  refreshing: z.boolean(),
});

/** On-disk cache of the last scan and the last folder used (~/.ugly-code/new-session.json). */
export const NewSessionStateSchema = z.object({
  lastFolder: z.string().optional(),
  /** The Claude / Codex switch as last used (spec ruling 16). */
  harness: HarnessPickSchema.optional(),
  scan: z
    .object({
      at: z.number(),
      repos: z.array(
        z.object({
          path: z.string(),
          name: z.string(),
          branch: z.string().optional(),
          mtime: z.number(),
        }),
      ),
    })
    .optional(),
});

export type FolderEntry = z.infer<typeof FolderEntrySchema>;
export type FoundRepo = z.infer<typeof FoundRepoSchema>;
export type FindReposReply = z.infer<typeof FindReposReplySchema>;
export type PickerStartReply = z.infer<typeof PickerStartReplySchema>;
export type NewSessionState = z.infer<typeof NewSessionStateSchema>;
