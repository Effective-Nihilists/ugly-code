// The send sheet: pick which @ai comments go, where, and look at the exact message.
// "Put in chat box" only fills a composer. Nothing is sent from here.
import React from 'react';
import { Button, Modal, Pressable, ScrollView } from 'ugly-app/client';
import {
  defaultTicked,
  type AiComment,
  type AiScan,
} from '../../../shared/harness/aiCommentSchemas';
import { aiCommentsMessage } from '../../../shared/harness/aiCommentsMessage';
import {
  commentKey,
  initialTicks,
  inScope,
  phoneTooBig,
  sizeNote,
  targetLabel,
  type AiScope,
} from './aiSendModel';
import type { HarnessKind } from '../../../shared/harness/types';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

export type AiTarget =
  | { kind: 'this' }
  | { kind: 'session'; sessionId: string; cwd: string }
  | { kind: 'new' };

type TargetId = 'this' | 'new' | `s:${string}`;

function Pill({
  'data-id': id,
  label,
  active,
  onPress,
}: {
  'data-id': string;
  'label': string;
  'active': boolean;
  'onPress': () => void;
}): React.ReactElement {
  return (
    <Pressable
      data-id={id}
      aria-label={label}
      aria-pressed={active}
      onPress={onPress}
      style={{
        padding: '5px 12px',
        borderRadius: 999,
        fontSize: 13,
        border: `1px solid ${active ? v('accent') : v('line')}`,
        background: active ? v('accentSoft') : 'transparent',
        color: active ? v('accent') : v('text'),
      }}
    >
      {label}
    </Pressable>
  );
}

function Tick({
  'data-id': id,
  label,
  on,
  onToggle,
}: {
  'data-id': string;
  'label': string;
  'on': boolean;
  'onToggle': () => void;
}): React.ReactElement {
  return (
    <Pressable
      data-id={id}
      aria-label={label}
      aria-pressed={on}
      onPress={onToggle}
      style={{
        width: 20,
        height: 20,
        flex: 'none',
        borderRadius: 6,
        marginTop: 2,
        border: `1.5px solid ${on ? v('accent') : v('line')}`,
        background: on ? v('accent') : 'transparent',
        color: v('accentText'),
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {on ? (
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          aria-hidden="true"
        >
          <path d="M5 12l5 5 9-10" />
        </svg>
      ) : null}
    </Pressable>
  );
}

export function AiSendSheet(p: {
  scan: AiScan;
  sessionId: string;
  cwd: string;
  filePath?: string;
  phone?: boolean;
  /** Other sessions in the repo, Claude or Codex; [] on the phone. */
  sessions: {
    sessionId: string;
    cwd: string;
    title: string;
    harness?: HarnessKind;
  }[];
  /** `rebuild(cwd)` makes the same message for another folder; null when the text was edited. */
  onPut(
    target: AiTarget,
    text: string,
    rebuild: (cwd: string) => string | null,
  ): void;
  onClose(): void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [scope, setScope] = React.useState<AiScope>('repo');
  const [ticks, setTicks] = React.useState<Set<string>>(() =>
    initialTicks(p.scan),
  );
  const [targetId, setTargetId] = React.useState<TargetId>('this');
  // The user's own wording of the message; null while the text is the generated one.
  const [edited, setEdited] = React.useState<string | null>(null);
  const [editing, setEditing] = React.useState(false);

  const shown = React.useMemo(
    () => p.scan.comments.filter((c) => inScope(c, scope, p.filePath)),
    [p.scan, scope, p.filePath],
  );
  const picked = shown.filter((c) => ticks.has(commentKey(c)));
  const target: AiTarget =
    targetId === 'this'
      ? { kind: 'this' }
      : targetId === 'new'
        ? { kind: 'new' }
        : (() => {
            const s = p.sessions.find((x) => `s:${x.sessionId}` === targetId);
            return s
              ? { kind: 'session', sessionId: s.sessionId, cwd: s.cwd }
              : { kind: 'this' };
          })();
  const targetCwd = target.kind === 'session' ? target.cwd : p.cwd;
  const build = React.useCallback(
    (cwd: string): string =>
      aiCommentsMessage(
        picked.map((c) => ({ absPath: c.absPath, line: c.line, body: c.body })),
        cwd,
      ).text,
    [picked],
  );
  const generated = picked.length === 0 ? '' : build(targetCwd);
  const text = edited ?? generated;
  const note = sizeNote(text);
  const tooBig = p.phone === true && phoneTooBig(text);

  const reset = (): void => {
    setEdited(null);
    setEditing(false);
  };
  const toggle = (c: AiComment): void => {
    reset();
    setTicks((cur) => {
      const next = new Set(cur);
      const k = commentKey(c);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  };

  const muted = { fontSize: 12.5, color: v('muted') } as const;
  return (
    <Modal
      title="Send @ai comments"
      onClose={() => {
        p.onClose();
      }}
      width={620}
      data-id="ai-send-sheet"
    >
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Pill
            data-id="ai-scope-repo"
            label="All in repo"
            active={scope === 'repo'}
            onPress={() => {
              reset();
              setScope('repo');
            }}
          />
          <Pill
            data-id="ai-scope-session"
            label="Files changed in this session"
            active={scope === 'session'}
            onPress={() => {
              reset();
              setScope('session');
            }}
          />
          {p.filePath !== undefined && (
            <Pill
              data-id="ai-scope-file"
              label="This file"
              active={scope === 'file'}
              onPress={() => {
                reset();
                setScope('file');
              }}
            />
          )}
        </div>
        <div
          style={{
            maxHeight: 260,
            display: 'flex',
            flexDirection: 'column',
            border: `1px solid ${v('line')}`,
            borderRadius: 12,
          }}
        >
          <ScrollView data-id="ai-send-list">
            {shown.length === 0 && (
              <div style={{ ...muted, padding: 12 }}>
                No @ai comments in this scope.
              </div>
            )}
            {shown.map((c) => {
              const on = ticks.has(commentKey(c));
              const why = defaultTicked(c)
                ? null
                : c.byAgent
                  ? 'Added by the agent'
                  : 'Written by others';
              return (
                <div
                  key={commentKey(c)}
                  data-id={`ai-send-row-${c.relPath}:${c.line}`}
                  style={{ display: 'flex', gap: 10, padding: '8px 12px' }}
                >
                  <Tick
                    data-id={`ai-tick-${c.relPath}:${c.line}`}
                    label={`Include ${c.relPath}:${c.line}`}
                    on={on}
                    onToggle={() => {
                      toggle(c);
                    }}
                  />
                  <div
                    style={{
                      minWidth: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 2,
                    }}
                  >
                    <span style={{ fontFamily: MONO, fontSize: 12.5 }}>
                      {c.relPath}:{c.line}
                    </span>
                    {why !== null && <span style={muted}>{why}</span>}
                    <span
                      style={{
                        fontSize: 13.5,
                        lineHeight: 1.4,
                        whiteSpace: on ? 'pre-wrap' : 'nowrap',
                        overflow: on ? 'visible' : 'hidden',
                        textOverflow: 'ellipsis',
                        color: on ? v('text') : v('muted'),
                        wordBreak: 'break-word',
                      }}
                    >
                      {c.body}
                    </span>
                  </div>
                </div>
              );
            })}
          </ScrollView>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <Pill
            data-id="ai-target-this"
            label="This session"
            active={targetId === 'this'}
            onPress={() => {
              reset();
              setTargetId('this');
            }}
          />
          {p.phone !== true &&
            p.sessions.map((s) => (
              <Pill
                key={s.sessionId}
                data-id={`ai-target-${s.sessionId}`}
                label={targetLabel(s)}
                active={targetId === `s:${s.sessionId}`}
                onPress={() => {
                  reset();
                  setTargetId(`s:${s.sessionId}`);
                }}
              />
            ))}
          {p.phone !== true && (
            <Pill
              data-id="ai-target-new"
              label="New session"
              active={targetId === 'new'}
              onPress={() => {
                reset();
                setTargetId('new');
              }}
            />
          )}
        </div>
        {editing ? (
          <textarea
            data-id="ai-text-edit"
            aria-label="Message text"
            value={text}
            rows={10}
            onChange={(e) => {
              setEdited(e.target.value);
            }}
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: 10,
              border: `1px solid ${v('line')}`,
              borderRadius: 10,
              background: v('bg'),
              color: v('text'),
              fontFamily: MONO,
              fontSize: 12.5,
              resize: 'vertical',
            }}
          />
        ) : (
          <div
            data-id="ai-text"
            style={{
              maxHeight: 180,
              overflow: 'auto',
              padding: 10,
              border: `1px solid ${v('line')}`,
              borderRadius: 10,
              background: v('raised'),
              fontFamily: MONO,
              fontSize: 12.5,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
            }}
          >
            {text === '' ? 'Tick at least one comment.' : text}
          </div>
        )}
        {note !== null && (
          <div data-id="ai-size-note" style={muted}>
            {note}
          </div>
        )}
        {tooBig && (
          <div data-id="ai-phone-too-big" style={muted}>
            This message is too big to send from the phone. Untick some
            comments.
          </div>
        )}
        <div
          style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}
        >
          <Button
            data-id="ai-edit-text"
            aria-label="Edit text"
            variant="ghost"
            disabled={text === '' || editing}
            onClick={() => {
              setEditing(true);
            }}
          >
            Edit text
          </Button>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button
              data-id="ai-send-cancel"
              aria-label="Cancel"
              variant="ghost"
              onClick={() => {
                p.onClose();
              }}
            >
              Cancel
            </Button>
            <Button
              data-id="ai-put"
              aria-label="Put in chat box"
              variant="primary"
              disabled={text.trim() === '' || tooBig}
              onClick={() => {
                const rebuilt = edited === null;
                p.onPut(target, text, (cwd) => (rebuilt ? build(cwd) : null));
                p.onClose();
              }}
            >
              Put in chat box
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
