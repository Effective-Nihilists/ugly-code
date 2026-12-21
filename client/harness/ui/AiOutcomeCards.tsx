// `@ai` comments in chat: the compact card for a sent message, and the outcome rows that
// replace the agent's ai-comments block, each checked against a fresh scan of the files.
import React from 'react';
import { Button } from 'ugly-app/client';
import {
  checkRef,
  outcomeFlag,
  refAbsPath,
  type AiRound,
  type AiSentRef,
  type AiStatus,
} from '../../../shared/harness/aiComments';
import type { AiScan } from '../../../shared/harness/aiCommentSchemas';
import { MONO, v } from './theme';

const PILL_LABEL: Record<AiStatus, string> = {
  done: 'Done',
  answered: 'Answered',
  declined: 'Declined',
  needs_you: 'Needs you',
};

const FLAG_TEXT = {
  'still-in-file': 'Still in the file',
  'comment-removed': 'Comment was removed',
} as const;

export const NO_BLOCK_LINE = 'The reply had no summary block; read it above';

function StatusPill({
  status,
  id,
}: {
  status: AiStatus;
  id: string;
}): React.ReactElement {
  const needs = status === 'needs_you';
  return (
    <span
      data-id={id}
      style={{
        flexShrink: 0,
        padding: '2px 10px',
        borderRadius: 12,
        fontSize: 12.5,
        fontWeight: 500,
        background: needs ? v('accentSoft') : v('raised'),
        color: needs ? v('accent') : v('muted'),
      }}
    >
      {PILL_LABEL[status]}
    </span>
  );
}

export function SentCommentsCard({
  id,
  refs,
  text,
}: {
  id?: string;
  refs: AiSentRef[];
  text: string;
}): React.ReactElement {
  const [full, setFull] = React.useState(false);
  const n = refs.length;
  return (
    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
      <div
        data-id={`ai-sent-${id ?? 'card'}`}
        style={{
          maxWidth: '78%',
          padding: '10px 16px',
          borderRadius: '20px 20px 6px 20px',
          background: v('accentSoft'),
          color: v('text'),
          fontSize: 14,
          lineHeight: 1.5,
          overflowWrap: 'anywhere',
        }}
      >
        <div style={{ fontWeight: 600 }}>
          {`${n} @ai comment${n === 1 ? '' : 's'} sent`}
        </div>
        <ol style={{ margin: '6px 0 0', padding: 0, listStyle: 'none' }}>
          {refs.map((r) => (
            <li key={r.n} data-id={`ai-sent-ref-${r.n}`}>
              <span style={{ fontFamily: MONO, fontSize: 12.5 }}>
                {`${r.path}:${r.line}`}
              </span>{' '}
              {`"${r.body}"`}
            </li>
          ))}
        </ol>
        <Button
          data-id="ai-sent-full"
          variant="ghost"
          aria-label={full ? 'Hide full text' : 'Show full text'}
          onClick={() => {
            setFull((f) => !f);
          }}
          style={{ padding: 0, marginTop: 6, color: v('accent'), fontSize: 13 }}
        >
          {full ? 'Hide full text' : 'Show full text'}
        </Button>
        {full && (
          <div
            data-id="ai-sent-text"
            style={{ whiteSpace: 'pre-wrap', marginTop: 6, fontSize: 13 }}
          >
            {text}
          </div>
        )}
      </div>
    </div>
  );
}

export function OutcomeList({
  round,
  cwd,
  scan,
  fallback,
  onOpenFile,
  onOpenTurn,
}: {
  round: AiRound;
  cwd: string;
  scan: AiScan | null;
  fallback: boolean;
  onOpenFile?: (absPath: string, line: number) => void;
  onOpenTurn?: (turn: number) => void;
}): React.ReactElement {
  const comments = scan?.comments ?? null;
  return (
    <div
      data-id={`ai-outcome-list-${round.userItemId}`}
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {round.refs.map((ref) => {
        const check = checkRef(ref, cwd, comments);
        const entry = fallback ? undefined : round.entries.get(ref.n);
        const flag = entry ? outcomeFlag(entry.status, check) : null;
        const fileResult =
          entry !== undefined
            ? null
            : check === 'gone'
              ? 'Removed'
              : check === 'present'
                ? 'Still in the file'
                : null;
        return (
          <div
            key={ref.n}
            data-id={`ai-outcome-${ref.n}`}
            style={{
              padding: '10px 14px',
              borderRadius: 14,
              background: v('raised'),
              fontSize: 14,
              lineHeight: 1.5,
              overflowWrap: 'anywhere',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  fontFamily: MONO,
                  fontSize: 12.5,
                  minWidth: 0,
                  flex: 1,
                }}
              >
                {`${ref.path}:${ref.line}`}
              </span>
              {entry && (
                <StatusPill
                  status={entry.status}
                  id={`ai-outcome-pill-${ref.n}`}
                />
              )}
            </div>
            <div style={{ color: v('muted') }}>{`"${ref.body}"`}</div>
            {entry && entry.reply !== '' && (
              <div data-id={`ai-outcome-reply-${ref.n}`}>{entry.reply}</div>
            )}
            {flag !== null && (
              <div
                data-id={`ai-outcome-flag-${ref.n}`}
                style={{ fontSize: 13, color: v('muted') }}
              >
                {FLAG_TEXT[flag]}
              </div>
            )}
            {fileResult !== null && (
              <div
                data-id={`ai-outcome-file-${ref.n}`}
                style={{ fontSize: 13, color: v('muted') }}
              >
                {fileResult}
              </div>
            )}
            {(onOpenFile !== undefined || onOpenTurn !== undefined) && (
              <div style={{ display: 'flex', gap: 14, marginTop: 2 }}>
                {onOpenFile && (
                  <Button
                    data-id={`ai-outcome-open-${ref.n}`}
                    variant="ghost"
                    aria-label={`Open ${ref.path} line ${ref.line}`}
                    onClick={() => {
                      onOpenFile(refAbsPath(ref, cwd), ref.line);
                    }}
                    style={{ padding: 0, color: v('accent'), fontSize: 13 }}
                  >
                    Open
                  </Button>
                )}
                {onOpenTurn && (
                  <Button
                    data-id={`ai-outcome-turn-${ref.n}`}
                    variant="ghost"
                    aria-label="Show this turn's diff"
                    onClick={() => {
                      onOpenTurn(round.turn);
                    }}
                    style={{ padding: 0, color: v('accent'), fontSize: 13 }}
                  >
                    Turn diff
                  </Button>
                )}
              </div>
            )}
          </div>
        );
      })}
      {fallback && (
        <div
          data-id={`ai-outcome-nosummary-${round.userItemId}`}
          style={{ fontSize: 13, color: v('muted') }}
        >
          {NO_BLOCK_LINE}
        </div>
      )}
    </div>
  );
}
