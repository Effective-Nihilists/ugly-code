// Asset tools: names and copy shared by the proxy, the proxy task and the UI.

/** The in-process MCP server that holds ugly-code's own asset tools. */
export const ASSET_SERVER = 'ugly_assets';
/** Wire names of its tools: mcp__<server>__<tool>. */
export const ASSET_TOOL_PREFIX = `mcp__${ASSET_SERVER}__`;
/** toolName of the spending-limit card (a "choice" pending item, not a real tool). */
export const ASSET_BUDGET_TOOL = 'ugly-code:asset-budget';

/** Tools that run arbitrary code and so still ask, like Bash. */
const ASKING_TOOLS = new Set(['blender_run']);

export function assetToolName(short: string): string {
  return ASSET_TOOL_PREFIX + short;
}

/** One of our asset tools that needs no permission prompt (the budget card is its gate). */
export function isAutoAllowedAssetTool(toolName: string): boolean {
  if (!toolName.startsWith(ASSET_TOOL_PREFIX)) return false;
  return !ASKING_TOOLS.has(toolName.slice(ASSET_TOOL_PREFIX.length));
}

/**
 * Master switch for the `generate_3d_model` tool. OFF while the Meshy account is on the free
 * plan (3D generation fails in production). To turn it back on after upgrading Meshy, change
 * this to `true`: the tool is then registered, allowed, listed in the popup and mentioned in
 * ASSET_PROMPT again. The generation and budget code stays in place either way.
 */
export const ENABLE_3D_GENERATION = false as boolean;

/** Bumped whenever ASSET_PROMPT changes, so the popup can say which text a session got. */
export const ASSET_PROMPT_VERSION = 1;

/** Appended to Claude Code's own system prompt (the claude_code preset) in every session. */
export const ASSET_PROMPT = [
  ENABLE_3D_GENERATION
    ? 'Images, 3D models, sound effects and music for this project come from the ugly_assets tools. Do not draw them by hand in SVG, canvas or CSS; hand-made vector work is only for icons and simple UI shapes.'
    : 'Images, sound effects and music for this project come from the ugly_assets tools. Do not draw them by hand in SVG, canvas or CSS; hand-made vector work is only for icons and simple UI shapes.',
  ENABLE_3D_GENERATION
    ? 'Check the price with quote_asset before large jobs (3D models, long music).'
    : 'Check the price with quote_asset before large jobs (long music).',
  "Save assets under the project's existing asset folder and name files by their content.",
  'If a tool refuses (no budget, cap reached, provider error), tell the user instead of faking the asset.',
].join('\n');

const MODEL3D_ENTRY = {
  name: 'generate_3d_model',
  line: 'Make a 3D model from text or a picture',
  cost: 'paid' as const,
};

/** The tools listed in "What ugly-code adds to Claude". */
export const ASSET_TOOL_LIST: {
  name: string;
  line: string;
  cost: 'paid' | 'free';
  asksFirst?: boolean;
}[] = [
  {
    name: 'generate_image',
    line: 'Make a picture, optionally with references or a transparent background',
    cost: 'paid',
  },
  { name: 'edit_image', line: 'Change an existing picture', cost: 'paid' },
  ...(ENABLE_3D_GENERATION ? [MODEL3D_ENTRY] : []),
  { name: 'generate_sound', line: 'Make a sound effect', cost: 'paid' },
  { name: 'generate_music', line: 'Make a music track', cost: 'paid' },
  { name: 'quote_asset', line: 'Ask what an asset would cost', cost: 'free' },
  {
    name: 'convert_media',
    line: 'Convert pictures, audio and video between formats',
    cost: 'free',
  },
  {
    name: 'inspect_media',
    line: 'Read size, duration and format of a media file',
    cost: 'free',
  },
  {
    name: 'blender_run',
    line: 'Run a Blender script on a model (installed Blender)',
    cost: 'free',
    asksFirst: true,
  },
];
