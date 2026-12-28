import React from 'react';
import { Button, Input, ValidatedTextInput } from 'ugly-app/client';
import { z } from 'zod';
import {
  FeedbackDraft,
  feedbackMessage,
  type FeedbackData,
} from '../../../shared/harness/feedbackDraft';
import { v } from './theme';

// Only a click sends the reviewed fields. Never include conversation history.
async function submit(request: FeedbackData, studio: boolean) {
  const response = await fetch(
    studio ? '/api/sendStudioFeedback' : '/api/submitFeedbackBot',
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(30000),
      body: JSON.stringify({
        input: studio
          ? request
          : { type: request.type, message: feedbackMessage(request) },
      }),
    },
  );
  if (!response.ok) return false;
  return z
    .object({ result: z.object({ ok: z.literal(true) }) })
    .safeParse(await response.json()).success;
}

export function FeedbackCard({
  id,
  request,
}: {
  id: string;
  request: FeedbackData;
}) {
  const key = request.requestedCli
    ? 'ugly-code:cli-request:' + id + ':' + request.requestedCli
    : 'ugly-code:feedback:' + id;
  const [state, setState] = React.useState<
    'idle' | 'pending' | 'sent' | 'failed' | 'dismissed'
  >(() => {
    try {
      const saved = localStorage.getItem(key);
      if (saved === 'sent' || saved === 'dismissed') return saved;
    } catch {
      /* Private browsing */
    }
    return 'idle';
  });
  const [draft, setDraft] = React.useState(request);
  const [studio, setStudio] = React.useState(!!request.requestedCli);
  const [editing, setEditing] = React.useState(false);
  const busy = state === 'pending';
  const parsed = FeedbackDraft.safeParse(draft);
  function finish(value: 'sent' | 'dismissed') {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* Storage disabled */
    }
    setState(value);
  }
  async function send() {
    if (busy || !parsed.success) return;
    setState('pending');
    if (await submit(parsed.data, studio).catch(() => false)) finish('sent');
    else setState('failed');
  }
  if (state === 'dismissed' || state === 'sent')
    return (
      <div role="status" style={{ color: v('muted') }}>
        {state === 'sent'
          ? 'Feedback sent for review.'
          : 'Feedback draft dismissed.'}
      </div>
    );
  return (
    <div
      data-id="feedback-draft"
      style={{
        background: v('surface'),
        border: '1px solid ' + v('line'),
        borderRadius: 12,
        padding: 14,
        overflowWrap: 'anywhere',
        display: 'grid',
        gap: 10,
      }}
    >
      <div
        style={{ color: v('muted'), fontSize: 13, textTransform: 'capitalize' }}
      >
        {draft.type} · {studio ? 'Ugly Studio' : 'Ugly Code'}
      </div>
      {editing ? (
        <>
          <Input
            data-id="feedback-title"
            label="Title"
            value={draft.title}
            onChange={(title) => {
              setDraft({ ...draft, title });
            }}
          />
          <ValidatedTextInput<string>
            data-id="feedback-description"
            aria-label="Description"
            multiline
            value={draft.description}
            valueToText={(s) => s}
            textToValue={(s) => s}
            onChangeText={(description) => {
              setDraft({ ...draft, description });
            }}
            textStyle={{ minHeight: 100, maxHeight: '40vh' }}
          />
          {draft.requestedCli !== undefined && (
            <Input
              data-id="feedback-command"
              label="Requested CLI"
              value={draft.requestedCli}
              onChange={(requestedCli) => {
                setDraft({ ...draft, requestedCli });
              }}
            />
          )}
          <Button
            data-id="feedback-route"
            aria-label="Change feedback destination"
            onClick={() => {
              setStudio(!studio);
            }}
          >
            Switch to {studio ? 'Ugly Code' : 'Ugly Studio'}
          </Button>
          {!parsed.success && (
            <div role="alert">
              Enter a title up to 120 characters, details up to 1800 characters
              and a valid command name for CLI requests.
            </div>
          )}
        </>
      ) : (
        <>
          <strong>{draft.title}</strong>
          <div style={{ whiteSpace: 'pre-wrap' }}>{draft.description}</div>
          {draft.requestedCli && (
            <div>
              Requested CLI: <code>{draft.requestedCli}</code>
            </div>
          )}
        </>
      )}
      {state === 'failed' && (
        <div role="alert">Could not confirm delivery. Try again.</div>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {editing ? (
          <Button
            data-id="feedback-review"
            aria-label="Review feedback"
            disabled={!parsed.success}
            onClick={() => {
              setEditing(false);
            }}
          >
            Review
          </Button>
        ) : (
          <>
            <Button
              data-id="feedback-send"
              aria-label="Send feedback"
              disabled={busy}
              onClick={() => void send()}
            >
              {busy ? 'Sending…' : 'Send feedback'}
            </Button>
            <Button
              data-id="feedback-edit"
              aria-label="Edit feedback"
              disabled={busy}
              onClick={() => {
                setEditing(true);
              }}
            >
              Edit
            </Button>
          </>
        )}
        <Button
          data-id="feedback-dismiss"
          aria-label="Dismiss feedback"
          disabled={busy}
          onClick={() => {
            finish('dismissed');
          }}
        >
          Dismiss
        </Button>
      </div>
    </div>
  );
}
