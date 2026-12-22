import React from 'react';
import type { ProxyHandle } from '../proxy/proxyClient';
import type { ProxySnapshot } from '../../../shared/harness/types';

const descriptions: Record<string, string> = {
  'voice': 'Start experimental Codex voice chat',
  'environment': 'Attach a trusted executor · name [wss://executor] /path',
  'shell': 'Run a command outside the sandbox after confirmation',
  'review': 'Review uncommitted changes',
  'review branch': 'Compare with a base branch',
  'review commit': 'Review a commit by SHA',
  'review custom': 'Provide your own review instructions',
  'goal': 'Show the goal or set a new objective',
  'compact': 'Compact the conversation',
};
export function useCommandChoices(
  handle: ProxyHandle | null,
  snap: ProxySnapshot,
  text: string,
) {
  const prefix = /^[/$@]\S*$/.test(text) ? text[0] : undefined;
  const [choices, setChoices] = React.useState<
    { name: string; detail: string }[]
  >([]);
  React.useEffect(() => {
    let cancelled = false;
    setChoices([]);
    if (!prefix || !handle) return;
    const request =
      snap.harness === 'codex' && prefix === '$'
        ? handle
            .agentSettings?.({ section: 'skills' })
            .then((rows) => rows.filter((r) => r.enabled !== false))
        : snap.harness === 'claude' && prefix !== '$'
          ? handle.commands?.(prefix === '@')
          : undefined;
    request
      ?.then((rows) => {
        if (!cancelled) setChoices(rows);
      })
      .catch(() => {
        /* Recorded commands remain available. */
      });
    return () => {
      cancelled = true;
    };
  }, [handle, snap.harness, prefix]);
  const commands =
    prefix === '/'
      ? snap.harness === 'codex' && handle?.shell
        ? [
            'shell',
            ...(handle.live ? ['voice', 'environment'] : []),
            ...snap.slashCommands,
          ]
        : snap.slashCommands
      : [];
  return {
    names: [...new Set([...commands, ...choices.map((c) => c.name)])],
    detail: (name: string) =>
      choices.find((c) => c.name === name)?.detail ??
      (snap.harness === 'codex' && prefix === '/'
        ? descriptions[name]
        : undefined),
    prefix: prefix ?? '/',
  };
}
