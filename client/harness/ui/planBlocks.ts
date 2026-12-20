// Plan review helpers: split a plan into tappable top-level blocks, quote a block into the
// feedback box, and build the denial message. Pure, so they are unit tested.

export const PLAN_DRAFT_KEY = (toolUseId: string): string =>
  `ugly-code:plan-feedback:${toolUseId}`;

export const KEEP_PLANNING =
  'The user did not approve this plan. Keep planning.';

/** The denial message for "Send for revision": the trimmed text, or keep planning when empty. */
export function revisionMessage(text: string): string {
  const t = text.trim();
  return t === '' ? KEEP_PLANNING : t;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}#{1,6}(\s|$)/;
const LIST_ITEM = /^ {0,3}(?:[-*+]|\d+[.)])(\s|$)/;
const QUOTE = /^ {0,3}>/;

/**
 * Top-level blocks of a markdown plan: each heading, each list item (with its indented
 * continuation lines), each paragraph, each block quote run, and each fenced code block
 * (kept whole, blank lines included).
 */
export function planBlocks(markdown: string): string[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let cur: string[] = [];
  let kind: 'para' | 'item' | 'quote' | null = null;
  const flush = (): void => {
    if (cur.length > 0) out.push(cur.join('\n').trimEnd());
    cur = [];
    kind = null;
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const mark = fence[1];
      const ch = mark[0];
      const block = [line];
      i++;
      while (i < lines.length) {
        block.push(lines[i]);
        const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[i]);
        i++;
        if (close?.[1].startsWith(ch) && close[1].length >= mark.length) break;
      }
      out.push(block.join('\n').trimEnd());
      continue;
    }
    i++;
    if (line.trim() === '') {
      flush();
    } else if (HEADING.test(line)) {
      flush();
      out.push(line.trimEnd());
    } else if (LIST_ITEM.test(line)) {
      flush();
      cur = [line];
      kind = 'item';
    } else if (QUOTE.test(line)) {
      if (kind !== 'quote') flush();
      cur.push(line);
      kind = 'quote';
    } else if (kind === 'item' && /^\s/.test(line)) {
      cur.push(line);
    } else {
      if (kind !== 'para') flush();
      cur.push(line);
      kind = 'para';
    }
  }
  flush();
  return out.filter((b) => b !== '');
}

/** The block as a markdown quote: every line prefixed "> " (blank lines ">"), then a blank line. */
export function quoteBlock(block: string): string {
  return (
    block
      .split('\n')
      .map((l) => (l === '' ? '>' : `> ${l}`))
      .join('\n') + '\n\n'
  );
}

/** Append a quote to the box, separated by a blank line unless the box already ends with one. */
export function appendQuote(box: string, block: string): string {
  const q = quoteBlock(block);
  if (box === '' || box.endsWith('\n\n')) return box + q;
  return box + (box.endsWith('\n') ? '\n' : '\n\n') + q;
}

/**
 * Whether a click on a plan block should toggle its Quote pill: not when the click landed on
 * a link, and not when the user has text selected (a drag-select ends in a click too).
 */
export function shouldToggleQuote(
  target: { closest: (selector: string) => unknown } | null,
  selectedText: string,
): boolean {
  if (selectedText !== '') return false;
  return target?.closest('a') == null;
}
