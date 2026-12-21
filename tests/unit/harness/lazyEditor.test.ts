// The session page must not pull CodeMirror into its bundle: the Code tab and the file
// popup reach the editor only through LazyFileEditor. And every common file type gets a
// grammar from @codemirror/language-data.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { grammarFor } from '../../../client/studio/components/editorLanguage';
import { languageForPath } from '../../../client/studio/components/editorLsp';

const root = join(__dirname, '../../..');

/** Every `import ... from 'x'` statement whose source matches, and whether it carries a value. */
function valueImports(src: string, from: RegExp): string[] {
  const out: string[] = [];
  const re = /import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  for (const m of src.matchAll(re)) {
    const [stmt, clause = '', mod = ''] = m;
    if (!from.test(mod)) continue;
    if (/^type\s/.test(clause)) continue;
    const braced = /^\{([\s\S]*)\}$/.exec(clause.trim());
    const allTypes =
      braced !== null &&
      braced[1]!
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .every((s) => s.startsWith('type '));
    if (!allTypes) out.push(stmt);
  }
  // A side-effect import (`import 'x'`) or a dynamic import also loads the module.
  for (const m of src.matchAll(/import\s*\(?\s*['"]([^'"]+)['"]/g))
    if (from.test(m[1]!)) out.push(m[0]);
  return out;
}

const EDITOR = /@codemirror\/|CodeMirrorFileEditor/;

describe('the session page does not bundle CodeMirror', () => {
  for (const file of [
    'client/harness/ui/CodeView.tsx',
    'client/harness/ui/FileEditorPopup.tsx',
  ])
    it(`${file} imports no CodeMirror value`, () => {
      const src = readFileSync(join(root, file), 'utf8');
      expect(valueImports(src, EDITOR)).toEqual([]);
    });

  it('the check catches a value import', () => {
    expect(
      valueImports(
        "import {\n  CodeMirrorFileEditor,\n  type CmEditorHandle,\n} from '../x/CodeMirrorFileEditor';",
        EDITOR,
      ),
    ).toHaveLength(1);
    expect(
      valueImports(
        "import type { Extension } from '@codemirror/state';\nimport { type A } from '@codemirror/view';",
        EDITOR,
      ),
    ).toEqual([]);
  });

  // The language server glue (lsp-client, lint) loads with the editor, not the page.
  const LSP_GLUE =
    /@codemirror\/|CodeMirrorFileEditor|editorLspSession|harnessWorkspace|crossFileRename|sanitizeDocs|dompurify/;
  for (const file of [
    'client/harness/ui/CodeView.tsx',
    'client/harness/ui/FileEditorPopup.tsx',
    'client/harness/ui/LspStatusChip.tsx',
    'client/harness/lsp/lspTaskClient.ts',
  ])
    it(`${file} imports no language server glue`, () => {
      const src = readFileSync(join(root, file), 'utf8');
      expect(valueImports(src, LSP_GLUE)).toEqual([]);
    });

  it('useEditorLsp loads the LSP session with a dynamic import only', () => {
    const src = readFileSync(
      join(root, 'client/harness/lsp/useEditorLsp.ts'),
      'utf8',
    );
    expect(src).toMatch(/import\(\s*['"]\.\/editorLspSession['"]\s*\)/);
    expect(valueImports(src.replace(/import\(/g, 'load('), LSP_GLUE)).toEqual(
      [],
    );
  });

  it('LazyFileEditor loads the editor with a dynamic import', () => {
    const src = readFileSync(
      join(root, 'client/harness/ui/LazyFileEditor.tsx'),
      'utf8',
    );
    expect(src).toMatch(
      /import\(\s*['"]\.\.\/\.\.\/studio\/components\/CodeMirrorFileEditor['"]\s*\)/,
    );
    expect(valueImports(src.replace(/import\(/g, 'load('), EDITOR)).toEqual([]);
  });
});

describe('grammarFor', () => {
  it.each([
    ['/p/src/Program.cs', 'C#'],
    ['/p/.github/workflows/ci.yaml', 'YAML'],
    ['/p/main.go', 'Go'],
    ['/p/src/lib.rs', 'Rust'],
    ['/p/Dockerfile', 'Dockerfile'],
  ])('%s matches %s', (path, name) => {
    expect(grammarFor(path)?.name).toBe(name);
  });

  it('returns null for an unknown file', () => {
    expect(grammarFor('/p/notes.zzqq')).toBeNull();
  });

  it('keeps the hand-picked languages on the synchronous path', () => {
    for (const p of ['a.ts', 'a.js', 'a.py', 'a.css', 'a.html', 'a.md'])
      expect(languageForPath(p)).not.toBeNull();
  });
});
