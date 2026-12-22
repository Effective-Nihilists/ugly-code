// A broadcast can reach several desktop links sharing the same task. Keep
// the result per relay call, including failures that may have sent already.
export function createSessionSender<T>(send: (text: string) => Promise<T>) {
  const recent = new Map<string, Promise<T>>();
  return (text: string, callId?: string): Promise<T> => {
    if (!callId) return send(text);
    const prior = recent.get(callId);
    if (prior) return prior;
    const result = Promise.resolve().then(() => send(text));
    recent.set(callId, result);
    if (recent.size > 128) {
      const oldest = recent.keys().next();
      if (!oldest.done) recent.delete(oldest.value);
    }
    return result;
  };
}
