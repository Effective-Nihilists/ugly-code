import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from '../../../client/harness/ui/diffModel';

const MODIFY = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,4 +1,4 @@
 one
-two
+TWO
 three
 four
@@ -10,2 +10,3 @@ function x() {
 ten
+eleven
 twelve
diff --git a/b.txt b/b.txt
index 1..2 100644
--- a/b.txt
+++ b/b.txt
@@ -1 +1 @@
-old
+new
`;

describe('parseUnifiedDiff', () => {
  it('parses adds, dels, context and line numbers', () => {
    const files = parseUnifiedDiff(MODIFY);
    expect(files.map((f) => f.path)).toEqual(['src/a.ts', 'b.txt']);
    const a = files[0];
    expect(a.added).toBe(2);
    expect(a.removed).toBe(1);
    expect(a.hunks).toHaveLength(2);
    expect(a.hunks[0].header).toBe('@@ -1,4 +1,4 @@');
    expect(a.hunks[0].lines).toEqual([
      { kind: 'ctx', oldNo: 1, newNo: 1, text: 'one' },
      { kind: 'del', oldNo: 2, text: 'two' },
      { kind: 'add', newNo: 2, text: 'TWO' },
      { kind: 'ctx', oldNo: 3, newNo: 3, text: 'three' },
      { kind: 'ctx', oldNo: 4, newNo: 4, text: 'four' },
    ]);
    expect(a.hunks[1].lines[1]).toEqual({
      kind: 'add',
      newNo: 11,
      text: 'eleven',
    });
    expect(a.hunks[1].lines[2]).toEqual({
      kind: 'ctx',
      oldNo: 11,
      newNo: 12,
      text: 'twelve',
    });
  });

  it('handles a hunk header with omitted counts', () => {
    const [b] = parseUnifiedDiff(MODIFY).slice(1);
    expect(b.hunks[0].lines).toEqual([
      { kind: 'del', oldNo: 1, text: 'old' },
      { kind: 'add', newNo: 1, text: 'new' },
    ]);
  });

  it('marks binary files', () => {
    const files = parseUnifiedDiff(
      'diff --git a/img.png b/img.png\nindex 1..2 100644\nBinary files a/img.png and b/img.png differ\n' +
        'diff --git a/x.bin b/x.bin\nindex 1..2 100644\nGIT binary patch\nliteral 4\nLcmZQz\n\nliteral 0\nHcmV?d00001\n\n' +
        'diff --git a/c.ts b/c.ts\n--- a/c.ts\n+++ b/c.ts\n@@ -1 +1 @@\n-a\n+b\n',
    );
    expect(files.map((f) => [f.path, f.binary, f.hunks.length])).toEqual([
      ['img.png', true, 0],
      ['x.bin', true, 0],
      ['c.ts', false, 1],
    ]);
    expect(files[1].added).toBe(0);
  });

  it('handles a new file and a deleted file', () => {
    const files = parseUnifiedDiff(
      'diff --git a/n.ts b/n.ts\nnew file mode 100644\nindex 0..1\n--- /dev/null\n+++ b/n.ts\n@@ -0,0 +1,2 @@\n+x\n+y\n' +
        'diff --git a/d.ts b/d.ts\ndeleted file mode 100644\nindex 1..0\n--- a/d.ts\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-p\n-q\n',
    );
    expect(files[0]).toMatchObject({
      path: 'n.ts',
      status: 'added',
      added: 2,
      removed: 0,
    });
    expect(files[0].hunks[0].lines[1]).toEqual({
      kind: 'add',
      newNo: 2,
      text: 'y',
    });
    expect(files[1]).toMatchObject({
      path: 'd.ts',
      status: 'deleted',
      added: 0,
      removed: 2,
    });
  });

  it('rename shows the new path', () => {
    const [f] = parseUnifiedDiff(
      'diff --git a/old/name.ts b/new/name.ts\nsimilarity index 90%\nrename from old/name.ts\nrename to new/name.ts\nindex 1..2 100644\n--- a/old/name.ts\n+++ b/new/name.ts\n@@ -1 +1 @@\n-a\n+b\n',
    );
    expect(f).toMatchObject({
      path: 'new/name.ts',
      oldPath: 'old/name.ts',
      status: 'renamed',
    });
    const [pure] = parseUnifiedDiff(
      'diff --git a/a.ts b/b.ts\nsimilarity index 100%\nrename from a.ts\nrename to b.ts\n',
    );
    expect(pure).toMatchObject({ path: 'b.ts', status: 'renamed', hunks: [] });
  });

  it('keeps the no-newline marker on the line it follows', () => {
    const [f] = parseUnifiedDiff(
      'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n\\ No newline at end of file\n+x\n',
    );
    expect(f.hunks[0].lines).toEqual([
      { kind: 'del', oldNo: 1, text: 'x', noNewline: true },
      { kind: 'add', newNo: 1, text: 'x' },
    ]);
    expect(f.added).toBe(1);
    expect(f.removed).toBe(1);
  });

  it('unquotes quoted paths and keeps paths with spaces', () => {
    const files = parseUnifiedDiff(
      'diff --git "a/caf\\303\\251 x.ts" "b/caf\\303\\251 x.ts"\nnew file mode 100644\n--- /dev/null\n+++ "b/caf\\303\\251 x.ts"\n@@ -0,0 +1 @@\n+z\n' +
        'diff --git a/my file.ts b/my file.ts\n--- a/my file.ts\n+++ b/my file.ts\n@@ -1 +1 @@\n-a\n+b\n',
    );
    expect(files.map((f) => f.path)).toEqual(['café x.ts', 'my file.ts']);
  });

  it('treats content lines that look like headers as content', () => {
    const [f] = parseUnifiedDiff(
      'diff --git a/m.md b/m.md\n--- a/m.md\n+++ b/m.md\n@@ -1,2 +1,2 @@\n--- a\n+++ b\n ctx\n',
    );
    expect(f.hunks[0].lines.map((l) => l.kind)).toEqual(['del', 'add', 'ctx']);
  });

  it('returns nothing for empty input and tolerates a truncated tail', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
    expect(
      parseUnifiedDiff(
        'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1,3 +1,3 @@\n a\n-b',
      ),
    ).toHaveLength(1);
  });
});
