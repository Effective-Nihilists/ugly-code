import React from 'react';
import { ExternalLink } from 'lucide-react';
import type { HarnessKind } from '../../../shared/harness/types';
import { v } from './theme';

const accounts = {
  codex: {
    provider: 'OpenAI',
    url: 'https://chatgpt.com/codex/settings/usage',
  },
  claude: { provider: 'Anthropic', url: 'https://claude.ai/settings/usage' },
};

export function UsageAccountLink({ harness }: { harness: HarnessKind }) {
  const { provider, url } = accounts[harness];
  return (
    <a
      data-id={'usage-account-' + harness}
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      style={{
        display: 'inline-flex',
        alignSelf: 'flex-start',
        alignItems: 'center',
        gap: 6,
        paddingBlock: 6,
        color: v('accent'),
        fontSize: 14,
        textUnderlineOffset: 3,
      }}
    >
      Manage {provider} credits and plan
      <ExternalLink size={14} aria-hidden="true" />
    </a>
  );
}
