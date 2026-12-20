import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodeUglyNative } from 'ugly-app/native';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  aiEdit,
  aiInsert,
  aiReadFile,
  aiRemove,
  COMMENT_CHANGED,
  FILE_CHANGED,
  MTIME_MOVED,
  NO_COMMENTS,
  nodeWriteFs,
  TRAILING,
  type WriteFs,
} from '../../../client/harness/index/aiCommentWrite';
import { createInsertedRecord } from '../../../client/harness/index/aiInserted';
import { OUTSIDE_NOTE } from '../../../client/harness/native/editableFile';

let savedNative: unknown;
beforeAll(() => {
  savedNative = (globalThis as { UglyNative?: unknown }).UglyNative;
  (globalThis as { UglyNative?: unknown }).UglyNative = createNodeUglyNative();
});
afterAll(() => {
  (globalThis as { UglyNative?: unknown }).UglyNative = savedNative;
});

const dirs: string[] = [];
function mk(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'ugly-code-aiw-')));
  dirs.push(d);
  execFileSync('git', ['init', '-q'], { cwd: d });
  writeFileSync(join(d, '.gitignore'), 'ignored.ts\n');
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const fs = nodeWriteFs();
const ins = (cwd: string, path: string, over = {}) => ({
  cwd,
  path,
  beforeLine: 2,
  expectLine: 'b();',
  text: 'why',
  ...over,
});

describe('aiInsert', () => {
  it('inserts above the line and returns its line', async () => {
    const d = mk();
    const p = join(d, 'a.ts');
    writeFileSync(p, 'a();\n  b();\nc();\n');
    const rec = createInsertedRecord();
    const r = await aiInsert(fs, ins(d, p, { expectLine: '  b();' }), rec);
    expect(r).toEqual({ ok: true, line: 2 });
    expect(readFileSync(p, 'utf8')).toBe('a();\n  // @ai why\n  b();\nc();\n');
    expect(rec.has(p, 'why')).toBe(true);
    expect(readdirSync(d).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('expectLine mismatch refuses', async () => {
    const d = mk();
    const p = join(d, 'a.ts');
    writeFileSync(p, 'a();\nb();\n');
    const r = await aiInsert(
      fs,
      ins(d, p, { expectLine: 'zzz' }),
      createInsertedRecord(),
    );
    expect(r).toEqual({ ok: false, error: FILE_CHANGED });
    expect(readFileSync(p, 'utf8')).toBe('a();\nb();\n');
  });

  it('mtime change between read and rename refuses', async () => {
    const d = mk();
    const p = join(d, 'a.ts');
    writeFileSync(p, 'a();\nb();\n');
    let n = 0;
    const moving: WriteFs = {
      ...fs,
      stat: async (x) => {
        const s = await fs.stat(x);
        n += 1;
        return n >= 2 ? { ...s, mtimeMs: s.mtimeMs + 5000 } : s;
      },
    };
    const r = await aiInsert(moving, ins(d, p), createInsertedRecord());
    expect(r).toEqual({ ok: false, error: MTIME_MOVED });
    expect(readFileSync(p, 'utf8')).toBe('a();\nb();\n');
    expect(readdirSync(d).filter((x) => x.endsWith('.tmp'))).toEqual([]);
  });

  it('insert into a crlf file writes crlf', async () => {
    const d = mk();
    const p = join(d, 'a.ts');
    writeFileSync(p, 'a();\r\nb();\r\n');
    const r = await aiInsert(fs, ins(d, p), createInsertedRecord());
    expect(r.ok).toBe(true);
    expect(readFileSync(p, 'utf8')).toBe('a();\r\n// @ai why\r\nb();\r\n');
  });

  it('a symlink out of the folder is refused', async () => {
    const d = mk();
    const out = mk();
    writeFileSync(join(out, 'x.ts'), 'a();\nb();\n');
    symlinkSync(join(out, 'x.ts'), join(d, 'link.ts'));
    const r = await aiInsert(
      fs,
      ins(d, join(d, 'link.ts')),
      createInsertedRecord(),
    );
    expect(r).toEqual({ ok: false, error: OUTSIDE_NOTE });
    expect(readFileSync(join(out, 'x.ts'), 'utf8')).toBe('a();\nb();\n');
  });

  it('a gitignored file is refused', async () => {
    const d = mk();
    const p = join(d, 'ignored.ts');
    writeFileSync(p, 'a();\nb();\n');
    const r = await aiInsert(fs, ins(d, p), createInsertedRecord());
    expect(r.ok).toBe(false);
    expect(readFileSync(p, 'utf8')).toBe('a();\nb();\n');
  });

  it('a folder that is not a git repo is not ignored', async () => {
    const d = realpathSync(mkdtempSync(join(tmpdir(), 'ugly-code-aiw-')));
    dirs.push(d);
    const p = join(d, 'a.ts');
    writeFileSync(p, 'a();\nb();\n');
    expect((await aiInsert(fs, ins(d, p), createInsertedRecord())).ok).toBe(
      true,
    );
  });

  it('package.json returns askInChat', async () => {
    const d = mk();
    const p = join(d, 'package.json');
    writeFileSync(p, '{\n"a": 1\n}\n');
    const r = await aiInsert(
      fs,
      ins(d, p, { expectLine: '"a": 1' }),
      createInsertedRecord(),
    );
    expect(r).toMatchObject({ ok: false, askInChat: true });
  });

  it('an unknown style asks, or uses the given opener', async () => {
    const d = mk();
    const p = join(d, 'a.weird');
    writeFileSync(p, 'a\nb();\n');
    const rec = createInsertedRecord();
    expect(await aiInsert(fs, ins(d, p), rec)).toEqual({
      ok: false,
      error: 'How do comments start in this file?',
    });
    const r = await aiInsert(fs, ins(d, p, { opener: '#' }), rec);
    expect(r.ok).toBe(true);
    expect(readFileSync(p, 'utf8')).toBe('a\n# @ai why\nb();\n');
  });

  it('a BOM file is refused', async () => {
    const d = mk();
    const p = join(d, 'a.ts');
    writeFileSync(p, '\ufeffa();\nb();\n');
    const r = await aiInsert(fs, ins(d, p), createInsertedRecord());
    expect(r.ok).toBe(false);
  });

  it('over 2 MB is refused', async () => {
    const d = mk();
    const p = join(d, 'a.ts');
    writeFileSync(p, 'a();\nb();\n' + 'x'.repeat(2 * 1024 * 1024));
    const r = await aiInsert(fs, ins(d, p), createInsertedRecord());
    expect(r.ok).toBe(false);
  });

  it('the file mode is kept', async () => {
    const d = mk();
    const p = join(d, 'run.sh');
    writeFileSync(p, 'a\nb();\n');
    chmodSync(p, 0o755);
    expect((await aiInsert(fs, ins(d, p), createInsertedRecord())).ok).toBe(
      true,
    );
    expect(statSync(p).mode & 0o777).toBe(0o755);
  });
});

describe('aiEdit and aiRemove', () => {
  it('edit and remove work, and refuse when the comment lines changed', async () => {
    const d = mk();
    const p = join(d, 'a.ts');
    writeFileSync(p, 'a();\n// @ai old\nb();\n');
    const rec = createInsertedRecord();
    const at = { cwd: d, path: p, line: 2, rawLines: ['// @ai old'] };
    expect(
      await aiEdit(fs, { ...at, rawLines: ['// @ai nope'], text: 'x' }, rec),
    ).toEqual({
      ok: false,
      error: COMMENT_CHANGED,
    });
    expect(await aiRemove(fs, { ...at, rawLines: ['// @ai nope'] })).toEqual({
      ok: false,
      error: COMMENT_CHANGED,
    });
    expect(await aiEdit(fs, { ...at, text: 'new' }, rec)).toEqual({
      ok: true,
      line: 2,
    });
    expect(readFileSync(p, 'utf8')).toBe('a();\n// @ai new\nb();\n');
    expect(rec.has(p, 'new')).toBe(true);
    expect(await aiRemove(fs, { ...at, rawLines: ['// @ai new'] })).toEqual({
      ok: true,
      line: 2,
    });
    expect(readFileSync(p, 'utf8')).toBe('a();\nb();\n');
  });
});

describe('aiEdit and aiRemove refuse what is not a whole comment', () => {
  it('a trailing match (code before the opener) is left in the file', async () => {
    const d = mk();
    const p = join(d, 'a.test.ts');
    const text =
      "it('t', () => {\n  expect(findAiComments('x(); // @ai why')).toHaveLength(1);\n});\n";
    writeFileSync(p, text);
    const raw = [
      "  expect(findAiComments('x(); // @ai why')).toHaveLength(1);",
    ];
    const at = { cwd: d, path: p, line: 2, rawLines: raw };
    expect(await aiRemove(fs, at)).toEqual({
      ok: false,
      error: TRAILING,
    });
    expect(
      await aiEdit(fs, { ...at, text: 'changed' }, createInsertedRecord()),
    ).toEqual({ ok: false, error: TRAILING });
    expect(readFileSync(p, 'utf8')).toBe(text);
  });
  it('a file that cannot hold comments offers Ask in chat', async () => {
    const d = mk();
    const json = join(d, 'package.json');
    const jtext = '{\n  "scripts": { "x": "echo hi # @ai later" }\n}\n';
    writeFileSync(json, jtext);
    const jat = {
      cwd: d,
      path: json,
      line: 2,
      rawLines: ['  "scripts": { "x": "echo hi # @ai later" }'],
    };
    expect(await aiRemove(fs, jat)).toEqual({
      ok: false,
      error: NO_COMMENTS,
      askInChat: true,
    });
    expect(readFileSync(json, 'utf8')).toBe(jtext);
    const csv = join(d, 'rows.csv');
    writeFileSync(csv, 'a,b\n# @ai fix this row\n1,2\n');
    const cat = {
      cwd: d,
      path: csv,
      line: 2,
      rawLines: ['# @ai fix this row'],
    };
    expect(await aiRemove(fs, cat)).toEqual({
      ok: false,
      error: NO_COMMENTS,
      askInChat: true,
    });
    expect(
      await aiEdit(fs, { ...cat, text: 'x' }, createInsertedRecord()),
    ).toEqual({ ok: false, error: NO_COMMENTS, askInChat: true });
    expect(readFileSync(csv, 'utf8')).toBe('a,b\n# @ai fix this row\n1,2\n');
  });
});

describe('aiReadFile', () => {
  it('caps at maxBytes and refuses binary', async () => {
    const d = mk();
    const p = join(d, 'a.txt');
    writeFileSync(p, 'one\ntwo\nthree\n');
    const small = await aiReadFile(fs, { cwd: d, path: p, maxBytes: 9 });
    expect(small).toMatchObject({ ok: true, text: 'one\ntwo\n' });
    const full = await aiReadFile(fs, { cwd: d, path: p, maxBytes: 100 });
    expect(full).toMatchObject({ ok: true, text: 'one\ntwo\nthree\n' });
    const b = join(d, 'b.bin');
    writeFileSync(b, Buffer.from([1, 0, 2]));
    expect((await aiReadFile(fs, { cwd: d, path: b, maxBytes: 100 })).ok).toBe(
      false,
    );
    const o = join(mk(), 'x.txt');
    writeFileSync(o, 'hi');
    expect(await aiReadFile(fs, { cwd: d, path: o, maxBytes: 100 })).toEqual({
      ok: false,
      error: OUTSIDE_NOTE,
    });
  });
});
