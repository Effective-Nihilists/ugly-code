// `git log` output for the Pick-a-commit scope. Fields are separated by the ASCII
// unit separator and records by the record separator, which cannot appear in a
// subject or author name the way "|" or a newline can.
export const COMMIT_LOG_FORMAT = '%H%x1f%s%x1f%aN%x1f%aI%x1e';

export interface CommitInfo {
  sha: string;
  subject: string;
  author: string;
  date: string;
}

export function parseCommitLog(out: string): CommitInfo[] {
  const rows: CommitInfo[] = [];
  for (const rec of out.split('\x1e')) {
    const parts = rec.replace(/^\n+/, '').split('\x1f');
    if (parts.length !== 4) continue;
    const [sha, subject, author, date] = parts;
    if (!/^[0-9a-f]{7,64}$/i.test(sha)) continue;
    rows.push({ sha, subject, author, date });
  }
  return rows;
}
