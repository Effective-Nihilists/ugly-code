// Short human text for a tool call: what it runs or touches.
export function toolTarget(input: Record<string, unknown>): string {
  for (const k of [
    'command',
    'file_path',
    'path',
    'notebook_path',
    'pattern',
    'url',
    'query',
  ]) {
    const v = input[k];
    if (typeof v === 'string' && v !== '') return v;
  }
  const s = JSON.stringify(input);
  return s.length > 200 ? `${s.slice(0, 200)}...` : s;
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

export function toolVerb(name: string): string {
  if (name === 'Bash') return 'Ran';
  if (EDIT_TOOLS.has(name)) return 'Edited';
  if (name === 'Read') return 'Read';
  if (name === 'Grep' || name === 'Glob') return 'Searched';
  return name;
}

export function approvalTitle(name: string): string {
  if (name === 'Bash') return 'Run this command?';
  if (EDIT_TOOLS.has(name)) return 'Edit this file?';
  return `Allow ${name}?`;
}
