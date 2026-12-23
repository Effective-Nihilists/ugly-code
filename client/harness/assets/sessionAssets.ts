// Builds the session "assets" rail: files the session created or edited,
// from tool-call paths plus `git status --porcelain` output.
// Pure POSIX string logic (no node:path) so it runs in the browser and Node.
import { isInside, normalize } from '../../../shared/harness/paths';
import type { ChatItem } from '../../../shared/harness/types';

export { isInside, normalize };

export type AssetKind =
  | 'image'
  | 'markdown'
  | 'html'
  | 'csv'
  | 'pdf'
  | 'video'
  | 'audio'
  | 'model3d'
  | 'code'
  | 'other';

export interface Asset {
  path: string;
  kind: AssetKind;
  change: 'new' | 'edited';
  insideRepo: boolean;
  turn: number;
}

const KIND_BY_EXT: Record<string, AssetKind> = {
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  avif: 'image',
  bmp: 'image',
  ico: 'image',
  md: 'markdown',
  markdown: 'markdown',
  html: 'html',
  htm: 'html',
  csv: 'csv',
  pdf: 'pdf',
  mp4: 'video',
  mov: 'video',
  m4v: 'video',
  webm: 'video',
  mp3: 'audio',
  wav: 'audio',
  ogg: 'audio',
  m4a: 'audio',
  flac: 'audio',
  aac: 'audio',
  ugm: 'model3d',
  glb: 'model3d',
  gltf: 'model3d',
  ts: 'code',
  tsx: 'code',
  js: 'code',
  jsx: 'code',
  mjs: 'code',
  cjs: 'code',
  py: 'code',
  go: 'code',
  rs: 'code',
  rb: 'code',
  java: 'code',
  css: 'code',
  json: 'code',
  sh: 'code',
};

export function assetKind(path: string): AssetKind {
  const base = path.slice(path.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return 'other';
  return KIND_BY_EXT[base.slice(dot + 1).toLowerCase()] ?? 'other';
}

/** Undo git's C-style quoting (octal escapes are UTF-8 bytes). */
function unquote(raw: string): string {
  if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const s = raw.slice(1, -1);
  const bytes: number[] = [];
  const enc = new TextEncoder();
  const named: Partial<Record<string, number>> = {
    'n': 10,
    't': 9,
    'r': 13,
    'a': 7,
    'b': 8,
    'f': 12,
    'v': 11,
    '"': 34,
    '\\': 92,
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (ch !== '\\') {
      bytes.push(...enc.encode(ch));
      continue;
    }
    const oct = /^[0-7]{3}/.exec(s.slice(i + 1));
    if (oct) {
      bytes.push(parseInt(oct[0], 8));
      i += 3;
      continue;
    }
    const n = named[s.charAt(i + 1)];
    if (n !== undefined) {
      bytes.push(n);
      i += 1;
    } else bytes.push(92);
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

interface PorcelainEntry {
  rel: string;
  change: 'new' | 'edited';
}

function parsePorcelain(text: string): PorcelainEntry[] {
  const out: PorcelainEntry[] = [];
  for (const line of text.split('\n')) {
    if (line.length < 4) continue;
    const xy = line.slice(0, 2);
    let rest = line.slice(3);
    if (xy.includes('D')) continue;
    if (xy.includes('R') || xy.includes('C')) {
      const arrow = rest.indexOf(' -> ');
      if (arrow >= 0) rest = rest.slice(arrow + 4);
    }
    const rel = unquote(rest);
    if (!rel || rel.endsWith('/')) continue; // untracked directory entry
    const isNew = xy === '??' || xy.startsWith('A');
    out.push({ rel, change: isNew ? 'new' : 'edited' });
  }
  return out;
}

/** A file new or edited since the session's first snapshot (absolute path). */
export interface ChangedFile {
  path: string;
  change: 'new' | 'edited';
}

/** Assets from `git status --porcelain` text (paths relative to `cwd`, the repo root). */
export function collectAssets(
  items: ChatItem[],
  porcelainSinceStart: string,
  cwd: string,
): Asset[] {
  const root = normalize(cwd);
  const changes = parsePorcelain(porcelainSinceStart).map((e) => ({
    path: e.rel.startsWith('/') ? e.rel : `${root}/${e.rel}`,
    change: e.change,
  }));
  return collectAssetsFrom(items, changes, cwd);
}

/** Tool-call paths plus files changed since the first snapshot. */
export function collectAssetsFrom(
  items: ChatItem[],
  changes: ChangedFile[],
  cwd: string,
): Asset[] {
  let maxTurn = 0;
  const seen: { path: string; turn: number }[] = [];
  for (const it of items) {
    if (it.turn > maxTurn) maxTurn = it.turn;
    if (it.kind === 'tool' || it.kind === 'turnEnd') {
      for (const p of it.paths)
        seen.push({ path: normalize(p), turn: it.turn });
    }
  }
  const root = normalize(cwd);
  const porcelain = new Map<string, 'new' | 'edited'>();
  for (const e of changes) porcelain.set(normalize(e.path), e.change);
  const toolPaths = new Set(seen.map((s) => s.path));
  for (const abs of porcelain.keys()) {
    if (!toolPaths.has(abs)) seen.push({ path: abs, turn: maxTurn });
  }
  // De-duplicate by path: highest turn wins, later-seen wins ties.
  const best = new Map<string, { turn: number; seq: number }>();
  seen.forEach((s, seq) => {
    const cur = best.get(s.path);
    if (!cur || s.turn >= cur.turn) best.set(s.path, { turn: s.turn, seq });
  });
  return [...best.entries()]
    .sort((a, b) => b[1].turn - a[1].turn || b[1].seq - a[1].seq)
    .map(([path, { turn }]) => ({
      path,
      kind: assetKind(path),
      change:
        porcelain.get(path) === 'new' ? ('new' as const) : ('edited' as const),
      insideRepo: isInside(path, root),
      turn,
    }));
}

/** In a folder of repos (cwd is not a repo), a file is "in a repo" only when one of the session's repos holds it. */
export function markRepoAssets(assets: Asset[], repoRoots: string[]): Asset[] {
  return assets.map((a) => {
    const inside = repoRoots.some((r) => isInside(a.path, r));
    return inside === a.insideRepo ? a : { ...a, insideRepo: inside };
  });
}
