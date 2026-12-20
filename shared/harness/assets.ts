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
