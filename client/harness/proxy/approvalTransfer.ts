import { randomUUID } from 'node:crypto';
import {
  ApprovalRequest,
  partSize,
  maxReview,
} from '../../../shared/harness/approvalReview';
import type { PendingApproval } from '../../../shared/harness/types';

// Owned by one session task. Only a complete, sequential transfer gives the
// phone a receipt. Recheck the entire request before accepting an answer.
export function approvalTransfer(
  lookup: (id: string) => PendingApproval | undefined,
) {
  const active = new Map<
    string,
    {
      id: string;
      askedAt: number;
      json: string;
      offset: number;
      expires: number;
    }
  >();
  function chunk(raw: unknown) {
    const { approvalId: id, askedAt, token } = ApprovalRequest.parse(raw);
    const now = Date.now();
    for (const [key, t] of active) if (t.expires <= now) active.delete(key);
    let t = token ? active.get(token) : undefined;
    if (!token) {
      const approval = lookup(id);
      if (approval?.askedAt !== askedAt || approval.incomplete)
        throw new Error('This request is no longer pending.');
      const json = JSON.stringify({ ...approval, canAlwaysAllow: false });
      if (json.length > maxReview)
        throw new Error('Request too large. Review on the computer.');
      t = { id, askedAt, json, offset: 0, expires: 0 };
    }
    if (t?.id !== id || t.askedAt !== askedAt || t.offset >= t.json.length)
      throw new Error('This review expired. Reload the request.');
    if (token) active.delete(token);
    const text = t.json.slice(t.offset, t.offset + partSize);
    t.offset += text.length;
    t.expires = now + 15 * 60_000;
    const next = randomUUID();
    if (active.size >= 16) active.delete(active.keys().next().value ?? '');
    active.set(next, t);
    return { text, done: t.offset === t.json.length, token: next };
  }
  function verify(id: string, token?: string) {
    const current = lookup(id);
    if (!current || current.incomplete)
      throw new Error('This request is no longer pending.');
    if (!token && Buffer.byteLength(JSON.stringify(current)) <= 2000) return;
    const json = JSON.stringify({ ...current, canAlwaysAllow: false });
    const t = token ? active.get(token) : undefined;
    if (
      !t ||
      t.expires <= Date.now() ||
      t.offset !== t.json.length ||
      t.id !== id ||
      t.json !== json
    )
      throw new Error('Review the full current request before allowing it.');
  }
  return { chunk, verify };
}
