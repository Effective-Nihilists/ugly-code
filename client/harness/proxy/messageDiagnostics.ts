/** Per session, at most one diagnostic per wire kind. Never retain event bodies. */
export function messageDiagnostics(provider: 'codex' | 'claude') {
  const seen = new Set<string>();
  return (
    kind: string,
    version: string | undefined,
    turn: number,
    payload: unknown,
  ) => {
    if (seen.size >= 40 || /reasoning|thinking|hookPrompt/i.test(kind)) return;
    const event = /^[a-zA-Z][a-zA-Z0-9_./-]{0,95}$/.test(kind)
      ? kind
      : 'unrecognized';
    if (seen.has(event)) return;
    seen.add(event);
    const bytes = new TextEncoder().encode(JSON.stringify(payload)).length;
    console.warn('[chat-adapter]', {
      provider,
      version,
      event,
      turn,
      bytes,
      outcome: 'unmapped',
    });
  };
}
