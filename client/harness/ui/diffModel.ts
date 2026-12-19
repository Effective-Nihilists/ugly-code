// Unified diff (git, `--binary`) -> files, hunks and numbered lines. Pure: the
// Changes view renders from this and never re-reads the raw text.

export interface DiffLine {
  kind: 'ctx' | 'add' | 'del';
  oldNo?: number;
  newNo?: number;
  text: string;
  /** This line is followed by `\ No newline at end of file`. */
  noNewline?: boolean;
}
export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}
export interface DiffFile {
  path: string;
  added: number;
  removed: number;
  binary: boolean;
  hunks: DiffHunk[];
  status: 'modified' | 'added' | 'deleted' | 'renamed';
  oldPath?: string;
}

/** Undo git's C-style quoting ("caf\303\251") of a path token. */
function unquote(s: string): string {
  if (!(s.length >= 2 && s.startsWith('"') && s.endsWith('"'))) return s;
  const bytes: number[] = [];
  const enc = new TextEncoder();
  const body = s.slice(1, -1);
  const simple: Record<string, number> = {
    'n': 10,
    't': 9,
    'r': 13,
    '"': 34,
    '\\': 92,
    'a': 7,
    'b': 8,
    'f': 12,
    'v': 11,
  };
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '\\' && i + 1 < body.length) {
      const oct = /^[0-7]{3}/.exec(body.slice(i + 1));
      if (oct) {
        bytes.push(parseInt(oct[0], 8));
        i += 3;
        continue;
      }
      const n = simple[body[i + 1]] as number | undefined;
      if (n !== undefined) {
        bytes.push(n);
        i += 1;
        continue;
      }
    }
    bytes.push(...enc.encode(c));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** Strip the leading `a/` or `b/` prefix from a (possibly quoted) path token. */
function stripPrefix(token: string, prefix: 'a/' | 'b/'): string {
  const p = unquote(token.replace(/\t.*$/, ''));
  return p.startsWith(prefix) ? p.slice(2) : p;
}

/** Paths from `diff --git a/X b/Y` (only needed when no ---/+++/rename lines follow). */
function paths(rest: string): { a: string; b: string } {
  if (rest.startsWith('"')) {
    const m = /^("(?:[^"\\]|\\.)*") (.+)$/.exec(rest);
    if (m) return { a: stripPrefix(m[1], 'a/'), b: stripPrefix(m[2], 'b/') };
  }
  // Equal paths: "a/X b/X" has an odd-sized middle space.
  if ((rest.length - 5) % 2 === 0) {
    const n = (rest.length - 5) / 2;
    const left = rest.slice(0, 2 + n);
    if (
      left.startsWith('a/') &&
      rest.slice(2 + n, 3 + n + 2) === ' b/' &&
      rest.slice(5 + n) === left.slice(2)
    ) {
      return { a: left.slice(2), b: left.slice(2) };
    }
  }
  const i = rest.lastIndexOf(' b/');
  if (i > 0)
    return {
      a: stripPrefix(rest.slice(0, i), 'a/'),
      b: stripPrefix(rest.slice(i + 1), 'b/'),
    };
  return { a: rest, b: rest };
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseUnifiedDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  if (diff === '') return files;
  const raw = diff.split('\n');
  if (raw[raw.length - 1] === '') raw.pop();

  let file: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let skipBody = false; // inside a binary patch body
  let oldNo = 0;
  let newNo = 0;
  let gitPaths = { a: '', b: '' };

  for (const line of raw) {
    if (line.startsWith('diff --git ')) {
      gitPaths = paths(line.slice('diff --git '.length));
      file = {
        path: gitPaths.b,
        added: 0,
        removed: 0,
        binary: false,
        hunks: [],
        status: 'modified',
      };
      files.push(file);
      hunk = null;
      skipBody = false;
      continue;
    }
    if (file === null || skipBody) continue;

    if (hunk !== null) {
      const c = line[0];
      if (c === '\\') {
        const last = hunk.lines[hunk.lines.length - 1] as DiffLine | undefined;
        if (last) last.noNewline = true;
        continue;
      }
      const hm = line.startsWith('@@') ? HUNK.exec(line) : null;
      if (hm) {
        hunk = { header: line.replace(/^(@@ [^@]*@@).*$/, '$1'), lines: [] };
        file.hunks.push(hunk);
        oldNo = Number(hm[1]);
        newNo = Number(hm[2]);
        continue;
      }
      if (c === '+') {
        hunk.lines.push({ kind: 'add', newNo: newNo++, text: line.slice(1) });
        file.added++;
      } else if (c === '-') {
        hunk.lines.push({ kind: 'del', oldNo: oldNo++, text: line.slice(1) });
        file.removed++;
      } else {
        hunk.lines.push({
          kind: 'ctx',
          oldNo: oldNo++,
          newNo: newNo++,
          text: line.slice(1),
        });
      }
      continue;
    }

    // Header section of a file.
    const hm = HUNK.exec(line);
    if (hm) {
      hunk = { header: line.replace(/^(@@ [^@]*@@).*$/, '$1'), lines: [] };
      file.hunks.push(hunk);
      oldNo = Number(hm[1]);
      newNo = Number(hm[2]);
    } else if (line.startsWith('new file mode')) file.status = 'added';
    else if (line.startsWith('deleted file mode')) file.status = 'deleted';
    else if (line.startsWith('rename from ')) {
      file.status = 'renamed';
      file.oldPath = unquote(line.slice('rename from '.length));
    } else if (line.startsWith('rename to ')) {
      file.path = unquote(line.slice('rename to '.length));
    } else if (
      line.startsWith('Binary files ') ||
      line === 'GIT binary patch'
    ) {
      file.binary = true;
      skipBody = true;
    } else if (line.startsWith('+++ ') && !line.startsWith('+++ /dev/null')) {
      file.path = stripPrefix(line.slice(4), 'b/');
    } else if (
      line.startsWith('--- ') &&
      file.status === 'deleted' &&
      !line.startsWith('--- /dev/null')
    ) {
      file.path = stripPrefix(line.slice(4), 'a/');
    }
  }
  return files;
}
