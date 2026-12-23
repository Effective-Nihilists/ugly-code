// The framework repairs incomplete inline markup, but synthesizes a separator
// for a trailing pipe row even in the middle of an existing table. Give it a
// newline-terminated table prefix instead. Never change the saved transcript.
function rowWidth(line: string): { columns: number; closed: boolean } {
  const row = line.trim().replace(/\\./g, 'x');
  const closed = row.endsWith('|');
  const pipes = row.split('|').length - 1;
  return {
    columns: pipes + 1 - Number(row.startsWith('|')) - Number(closed),
    closed,
  };
}

const divider = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/;
const richFence =
  /^(?:mermaid|mmd|svg|dot|graphviz|math|latex|katex|tex)(?:\s|$)/i;

/** Return the part ready to paint. Holding the same prefix across token
 * updates also lets React reuse the parsed tree until a whole row arrives. */
export function streamingMarkdown(text: string): string {
  const lines = text.split('\n');
  let fence: { marker: string; start: number; rich: boolean } | undefined;
  let display: { close: string; start: number } | undefined;
  let table = 0;
  let offset = 0;
  let previous = '';
  let previousOffset = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const start = offset;
    offset += line.length + 1;
    const last = i === lines.length - 1;
    const block = line.replace(/^(?: {0,3}>[ \t]?)+/, '');
    if (display) {
      if (block.includes(display.close)) display = undefined;
      continue;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(block.trimEnd());
    if (fence) {
      if (marker && marker[1].startsWith(fence.marker) && !marker[2])
        fence = undefined;
      continue;
    }
    if (marker && !(marker[1].startsWith('`') && marker[2].includes('`'))) {
      fence = {
        marker: marker[1],
        start,
        rich: richFence.test(marker[2].trim()) || last,
      };
      table = 0;
      previous = '';
      continue;
    }

    const row = block.trim();
    if (row === '$$' || row === '\\[' || /^<svg[\s>]/.test(row)) {
      const close = row === '$$' ? '$$' : row === '\\[' ? '\\]' : '</svg>';
      if (!row.slice(1).includes(close) && !row.endsWith('/>'))
        display = { close, start };
      previous = '';
      table = 0;
      continue;
    }
    if (table) {
      if (!row || /^(?:#{1,6}|[-+*]|\d+[.)])\s/.test(row)) table = 0;
      else if (last) {
        const { columns, closed } = rowWidth(row);
        return closed && columns >= table ? text + '\n' : text.slice(0, start);
      } else continue;
    }
    if (
      previous.includes('|') &&
      divider.test(row) &&
      rowWidth(previous).columns === rowWidth(row).columns
    ) {
      table = rowWidth(previous).columns;
      previous = '';
      if (last) return text + '\n';
      continue;
    }
    if (last) {
      // Keep a header and its partial alignment rule out of prose.
      if (previous.startsWith('|') && /^[|:\s-]*$/.test(row))
        return text.slice(0, previousOffset);
      if (/^ {0,3}(?:\||#{1,6}$|[-+*]$|\d+[.)]$|`{1,2}$|~{1,2}$)/.test(block))
        return text.slice(0, start);
    }
    previous = row;
    previousOffset = start;
  }
  // Layout a diagram or formula once, when its real closing fence arrives.
  // Ordinary code continues streaming with the framework's fence repair.
  if (display) return text.slice(0, display.start);
  return fence?.rich ? text.slice(0, fence.start) : text;
}
