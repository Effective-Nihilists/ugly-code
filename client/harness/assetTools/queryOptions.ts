// The query options ugly-code adds to every session: the asset tools and the prompt
// that tells Claude to use them. The preset keeps Claude Code's own prompt intact.
import { ASSET_PROMPT } from '../../../shared/harness/assets';
import type { ExtraQueryOptions } from '../proxy/SessionProxy';

export function assetQueryOptions(
  o: Required<Pick<ExtraQueryOptions, 'mcpServers' | 'allowedTools'>>,
): ExtraQueryOptions {
  return {
    mcpServers: o.mcpServers,
    allowedTools: o.allowedTools,
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      append: ASSET_PROMPT,
    },
  };
}
