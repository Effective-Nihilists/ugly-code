import { z } from 'zod';
import { CommitInfoSchema } from './schemas';

const cwd = z.string().min(1);
const sha = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const ReviewRequest = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('projects'),
    cwd,
    sessionId: z.string().min(1),
    roots: z.array(cwd),
    written: z.array(cwd),
  }),
  z.object({
    kind: z.literal('log'),
    cwd,
    skip: z.number().int().nonnegative(),
  }),
  z.object({ kind: z.literal('blob'), cwd, sha, path: z.string().min(1) }),
  z.object({ kind: z.literal('tree'), cwd, sha, path: z.string() }),
]);
export const ReviewReply = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('projects'),
    projects: z.array(
      z.object({
        root: cwd,
        active: cwd,
        trees: z.array(z.object({ root: cwd, label: z.string() })),
        commits: z.array(CommitInfoSchema),
      }),
    ),
  }),
  z.object({
    kind: z.literal('log'),
    commits: z.array(CommitInfoSchema),
    more: z.boolean(),
  }),
  z.object({ kind: z.literal('blob'), text: z.string() }),
  z.object({
    kind: z.literal('tree'),
    entries: z.array(
      z.object({ name: z.string(), isDir: z.boolean(), path: z.string() }),
    ),
  }),
  z.object({ kind: z.literal('error'), error: z.string() }),
]);
export type ReviewQuery = z.infer<typeof ReviewRequest>;
export type ReviewResult = z.infer<typeof ReviewReply>;
export type ReviewProject = Extract<
  ReviewResult,
  { kind: 'projects' }
>['projects'][number];
