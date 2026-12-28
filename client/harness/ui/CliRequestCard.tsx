import React from 'react';
import { Button } from 'ugly-app/client';
import { z } from 'zod';
import type { CliRequestData } from '../../../shared/harness/cliRequest';
import { v } from './theme';

// Send only the visible request. The agent has no feedback credentials or
// submission callback, and replaying a conversation never submits anything.
async function submit(request: CliRequestData) {
  const response = await fetch('/api/submitFeedbackBot', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(30000),
    body: JSON.stringify({
      input: {
        type: 'feature',
        message:
          'Add ' +
          request.command +
          ' to Studio CLI tools\n\n' +
          request.reason,
      },
    }),
  });
  if (!response.ok) return false;
  return z
    .object({ result: z.object({ ok: z.literal(true) }) })
    .safeParse(await response.json()).success;
}

export function CliRequestCard({
  id,
  request,
}: {
  id: string;
  request: CliRequestData;
}) {
  const key = 'ugly-code:cli-request:' + id + ':' + request.command;
  const [state, setState] = React.useState<
    'idle' | 'pending' | 'sent' | 'failed'
  >(() => {
    try {
      if (localStorage.getItem(key) === 'sent') return 'sent';
    } catch {
      /* Private browsing */
    }
    return 'idle';
  });
  async function send() {
    if (state === 'pending' || state === 'sent') return;
    setState('pending');
    if (!(await submit(request).catch(() => false))) {
      setState('failed');
      return;
    }
    try {
      localStorage.setItem(key, 'sent');
    } catch {
      /* Storage disabled */
    }
    setState('sent');
  }
  return (
    <div
      data-id="cli-request"
      style={{
        background: v('surface'),
        border: '1px solid ' + v('line'),
        borderRadius: 12,
        padding: 14,
        overflowWrap: 'anywhere',
      }}
    >
      <strong>
        Add <code>{request.command}</code> to Studio CLI tools
      </strong>
      <div style={{ margin: '8px 0', whiteSpace: 'pre-wrap' }}>
        {request.reason}
      </div>
      <div role="status" style={{ color: v('muted'), fontSize: 13 }}>
        {state === 'sent'
          ? 'Feedback sent for review.'
          : state === 'failed'
            ? 'Could not confirm delivery. Try again.'
            : 'Send this suggestion to the team for review. Nothing will be installed.'}
      </div>
      {state !== 'sent' && (
        <Button
          data-id="cli-send"
          aria-label="Send feedback"
          style={{ marginTop: 10 }}
          disabled={state === 'pending'}
          onClick={() => void send()}
        >
          {state === 'pending' ? 'Sending…' : 'Send feedback'}
        </Button>
      )}
    </div>
  );
}
