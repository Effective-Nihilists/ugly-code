import { homedir } from 'node:os';
import { z } from 'zod';
import {
  GitSearchRequest,
  GitSearchReply,
  type GitSearchResult,
} from '../../../shared/harness/gitSearch';
import { GitError, run } from './gitRun';

const rows = z.array(z.object({ full_name: z.string(), private: z.boolean() }));

// A blank query only reads the account's accessible repositories. Explicit
// searches can also find public repositories that the user doesn't own.
export async function gitSearch(raw: unknown): Promise<GitSearchResult> {
  const parsed = GitSearchRequest.safeParse(raw);
  if (!parsed.success)
    return { error: 'Enter a repository name or owner/repository.' };
  const { query } = parsed.data;
  const [owner, name] = query.includes('/') ? query.split('/') : ['', query];
  const terms = [
    name && name + ' in:name',
    owner && 'user:' + owner,
    'fork:true',
  ]
    .filter(Boolean)
    .join(' ');
  const endpoint = query
    ? 'search/repositories?per_page=30&q=' + encodeURIComponent(terms)
    : 'user/repos?sort=updated&per_page=30';
  try {
    const result: unknown = JSON.parse(
      await run(homedir(), 'gh', [
        'api',
        '--hostname',
        'github.com',
        '--method',
        'GET',
        endpoint,
      ]),
    );
    const repos = query
      ? z.object({ items: rows }).parse(result).items
      : rows.parse(result);
    return GitSearchReply.parse({
      items: repos.map((r) => ({ name: r.full_name, private: r.private })),
    });
  } catch (error) {
    if (error instanceof GitError) return { error: error.message };
    return {
      error:
        'Could not load repositories. Check gh auth status on this computer or paste the URL directly.',
    };
  }
}
