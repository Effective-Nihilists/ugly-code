import { GitOperation } from './gitOperations';
import { z } from 'zod';
const path = z.string().startsWith('/').max(4096);
const branch = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[a-zA-Z0-9_][a-zA-Z0-9._/-]*$/);
const number = z.number().int().positive();
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const github = z.string().min(1);
const remote = z.string().min(1).max(255).optional();
const comparison = {
  path,
  github,
  remote,
  headRemote: remote,
  headGithub: github.optional(),
  base: branch,
  branch,
};
const pull = {
  remote,
  path,
  number,
  head: sha,
  github,
  expectedBase: z.string(),
  expectedBaseSha: sha,
  expectedUser: z.string().min(1),
};
const body = z.string().max(12000);
export const GitRequest = z.discriminatedUnion('op', [
  GitOperation,
  z.object({ op: z.literal('list') }),
  z.object({ op: z.literal('resolveBlob'), path, url: z.string().max(4096) }),
  z.object({
    op: z.literal('clone'),
    path,
    name: z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,160}$/),
    url: z.string().max(1024),
    branch: branch.optional(),
  }),
  z.object({
    op: z.enum([
      'save',
      'remove',
      'inspect',
      'changes',
      'pulls',
      'issues',
      'history',
    ]),
    path,
    remote,
  }),
  z.object({ op: z.literal('commit'), path, sha }),
  z.object({ op: z.enum(['pull', 'issue']), path, number, remote }),
  z.object({ op: z.literal('worktree'), ...pull }),
  z.object({
    op: z.literal('review'),
    ...pull,
    event: z.enum(['COMMENT', 'APPROVE', 'REQUEST_CHANGES']),
    body,
    comments: z
      .array(
        z.object({
          path: z.string().min(1),
          line: number,
          side: z.enum(['LEFT', 'RIGHT']),
          body: body.min(1),
        }),
      )
      .max(40),
  }),
  z.object({
    op: z.literal('merge'),
    ...pull,
    method: z.enum(['merge', 'squash', 'rebase']),
  }),
  z.object({
    op: z.literal('comment'),
    remote,
    github,
    path,
    number,
    body: body.min(1),
  }),
  z.object({
    op: z.literal('compare'),
    ...comparison,
  }),
  z.object({
    op: z.literal('create'),
    head: sha,
    expectedBaseSha: sha,
    expectedUser: z.string().min(1),
    ...comparison,
    title: z.string().min(1).max(256),
    body,
    draft: z.boolean(),
  }),
]);
export type GitAction = z.infer<typeof GitRequest>;
export const GitReply = z.object({
  error: z.string().optional(),
  path: z.string().optional(),
  paths: z.array(z.string()).optional(),
  branch: z.string().optional(),
  baseSha: sha.optional(),
  remote: z.string().optional(),
  selectedRemote: remote,
  remotes: z
    .array(
      z.object({
        name: z.string(),
        host: z.string(),
        github: github.optional(),
      }),
    )
    .optional(),
  host: z.string().optional(),
  github: z.string().optional(),
  status: z.string().optional(),
  branches: z.string().optional(),
  trees: z.string().optional(),
  worktrees: z
    .array(z.object({ root: z.string(), label: z.string() }))
    .optional(),
  items: z
    .array(
      z.object({
        number: z.number(),
        title: z.string(),
        sha: z.string().optional(),
        url: z.string().optional(),
      }),
    )
    .optional(),
  diff: z.string().optional(),
  truncated: z.boolean().optional(),
  title: z.string().optional(),
  body: z.string().optional(),
  url: z.string().optional(),
  head: z.string().optional(),
  base: z.string().optional(),
  state: z.string().optional(),
  user: z.string().optional(),
  discussion: z.string().optional(),
});
export type GitResult = z.infer<typeof GitReply>;
