// Short human text for a tool call: what it runs or touches.
import {
  ASSET_TOOL_PREFIX,
  assetToolName,
} from '../../../shared/harness/assets';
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

/** "mcp__ugly_assets__generate_image" -> "Generate image". */
export function assetToolTitle(name: string): string | null {
  if (!name.startsWith(ASSET_TOOL_PREFIX)) return null;
  const words = name.slice(ASSET_TOOL_PREFIX.length).replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function toolVerb(name: string): string {
  const asset = assetToolTitle(name);
  if (asset !== null) return asset;
  if (name === 'Bash') return 'Ran';
  if (EDIT_TOOLS.has(name)) return 'Edited';
  if (name === 'Read') return 'Read';
  if (name === 'Grep' || name === 'Glob') return 'Searched';
  return name;
}

export function approvalTitle(name: string): string {
  if (name === 'Bash') return 'Run this command?';
  if (EDIT_TOOLS.has(name)) return 'Edit this file?';
  if (name === assetToolName('blender_run')) return 'Run this Blender script?';
  const asset = assetToolTitle(name);
  if (asset !== null) return `${asset}?`;
  return `Allow ${name}?`;
}

export function waiting(askedAt: number, now: number): string {
  const min = Math.floor((now - askedAt) / 60_000);
  return min < 1 ? 'waiting now' : `waiting ${min} min`;
}
