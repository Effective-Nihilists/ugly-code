import { randomUUID } from 'node:crypto';
import { OutputRequest } from '../../../shared/harness/richOutput';
import { installOutputStore } from '../toolOutput';

// Lives only as long as this local task. References are random capabilities,
// never file names or URLs. Older entries can be regenerated from history.
export function startOutputStore(limit = 64 * 1024 * 1024) {
  const bodies = new Map<string, Buffer>();
  let bytes = 0;
  installOutputStore((value, encoding) => {
    if (!value || value.length > 14 * 1024 * 1024) return undefined;
    const data = Buffer.from(value, encoding);
    if (!data.length || data.length > Math.min(limit, 10 * 1024 * 1024))
      return undefined;
    while (bytes + data.length > limit) {
      const first = bodies.entries().next().value;
      if (!first) break;
      bytes -= first[1].length;
      bodies.delete(first[0]);
    }
    const ref = randomUUID();
    bodies.set(ref, data);
    bytes += data.length;
    return ref;
  });
  return (payload: unknown) => {
    const { ref, offset } = OutputRequest.parse(payload);
    const body = bodies.get(ref);
    if (!body || offset >= body.length)
      throw new Error('Output expired. Reopen the session to reload it.');
    return {
      data: body.toString('base64', offset, offset + 60 * 1024),
      size: body.length,
    };
  };
}
