import React from 'react';
import { parseMarkdown, type MdastNode } from 'ugly-app/markdown/shared';
import { Pressable } from 'ugly-app/client';
import { harnessQuery } from '../../../shared/harness/harnessRoute';
import { useRouter } from '../../router';
import { rowRepo, unreadCompletion } from './homeModel';
import { useSessionList } from './useSessionList';
import { markSessionsSeen, useSeen } from './useSeen';
import { saveUpdatePosition } from './useStickToBottom';
import './SessionUpdates.css';

// Keep the whole row a single navigation target. A preview never opens
// embedded links, loads images or runs rich output.
function previewNode(node: MdastNode): React.ReactNode {
  if (node.type === 'image' || node.type === 'imageReference') return node.alt;
  if (node.type === 'inlineCode' || node.type === 'code')
    return <code>{node.value}</code>;
  if ('value' in node) return node.value;
  if (!('children' in node)) return ' ';
  const content = node.children.map((child: MdastNode, i: number) => (
    <React.Fragment key={i}>
      {i && ['root', 'list', 'tableRow'].includes(node.type) ? ' · ' : null}
      {previewNode(child)}
    </React.Fragment>
  ));
  switch (node.type) {
    case 'heading':
    case 'strong':
      return <strong>{content}</strong>;
    case 'emphasis':
      return <em>{content}</em>;
    case 'delete':
      return <s>{content}</s>;
    default:
      return content;
  }
}

export interface UpdateRow {
  sessionId: string;
  title: string;
  repo: string;
  status: string;
  unreadAt?: number | undefined;
  updatePreview?: string | undefined;
}

export function LocalSessionUpdates({ sessionId }: { sessionId: string }) {
  const { model, live } = useSessionList();
  const seen = useSeen();
  const router = useRouter();
  const statuses = new Map(live.map((s) => [s.sessionId, s]));
  const rows: UpdateRow[] = [];
  for (const row of model.rows) {
    if (row.sessionId === sessionId) continue;
    const status = statuses.get(row.sessionId);
    const question = row.status === 'needs_you';
    const unreadAt = unreadCompletion(row, status, seen);
    if (!question && unreadAt === undefined) continue;
    rows.push({
      sessionId: row.sessionId,
      title: row.title,
      repo: rowRepo(row),
      status: row.status,
      unreadAt,
      ...(status?.updatePreview ? { updatePreview: status.updatePreview } : {}),
    });
  }
  return (
    <SessionUpdates
      rows={rows}
      markRead={markSessionsSeen}
      onOpen={(id) => {
        const target = model.rows.find((r) => r.sessionId === id);
        if (target)
          router.push('s/:sessionId', {
            sessionId: id,
            cwd: target.cwd,
            fromUpdate: sessionId,
            ...harnessQuery(target.harness),
          });
      }}
    />
  );
}

export function ReturnToSession({ title }: { title: string }) {
  const router = useRouter();
  return (
    <Pressable
      as="button"
      data-id="return-to-session"
      onPress={() => {
        router.back();
      }}
    >
      ‹ Return to {title}
    </Pressable>
  );
}

function Mark({ question }: { question: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={question ? 'su-mark su-question' : 'su-mark'}
    >
      {question ? '?' : '✓'}
    </span>
  );
}

export function SessionUpdates({
  rows,
  onOpen,
  markRead,
}: {
  rows: UpdateRow[];
  onOpen: (id: string) => void;
  markRead: (marks: { sessionId: string; at: number }[]) => Promise<void>;
}) {
  const questions = rows.filter((r) => r.status === 'needs_you');
  const finished = rows
    .filter(
      (r) =>
        r.unreadAt !== undefined &&
        (r.status === 'idle' || r.status === 'not_running'),
    )
    .sort((a, b) => (b.unreadAt ?? 0) - (a.unreadAt ?? 0));
  const dialog = React.useRef<HTMLDialogElement>(null);
  const anchor = React.useRef<HTMLSpanElement>(null);
  const [open, setOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const q = questions.length,
    d = finished.length;
  const label = [
    q ? String(q) + (q === 1 ? ' question' : ' questions') : '',
    d ? String(d) + ' finished' : '',
  ]
    .filter(Boolean)
    .join(', ');
  function show() {
    setFailed(false);
    setOpen(true);
  }
  React.useLayoutEffect(() => {
    const el = dialog.current;
    const button = anchor.current;
    if (!open || !el || !button) return;
    const place = () => {
      const rect = button.getBoundingClientRect();
      el.style.setProperty(
        '--su-right',
        String(
          Math.max(
            10,
            Math.min(window.innerWidth - 366, window.innerWidth - rect.right),
          ),
        ) + 'px',
      );
      el.style.setProperty(
        '--su-bottom',
        String(
          Math.min(
            window.innerHeight * 0.55,
            Math.max(
              10,
              window.innerHeight -
                (button.closest('[data-composer-box]')?.getBoundingClientRect()
                  .top ?? rect.top) +
                8,
            ),
          ),
        ) + 'px',
      );
    };
    el.showModal();
    el.scrollTop = 0;
    place();
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
    };
  }, [open]);
  const entry = (row: UpdateRow) => {
    const question = row.status === 'needs_you';
    return (
      <Pressable
        as="button"
        key={row.sessionId}
        data-id={'update-' + row.sessionId}
        onPress={() => {
          dialog.current?.close();
          saveUpdatePosition();
          onOpen(row.sessionId);
        }}
      >
        <Mark question={question} />
        <span className="su-copy">
          <strong>{row.title}</strong>
          <small>{row.repo}</small>
          {row.updatePreview && (
            <span className="su-preview">
              {previewNode(
                parseMarkdown(row.updatePreview, { streaming: true }),
              )}
            </span>
          )}
        </span>
        <span aria-hidden="true">›</span>
      </Pressable>
    );
  };
  return (
    <>
      <span ref={anchor} className="su-anchor" hidden={!label}>
        <Pressable
          as="button"
          data-id="session-updates"
          aria-label={'Other sessions, ' + label}
          aria-haspopup="dialog"
          aria-expanded={open}
          onPress={show}
        >
          {q > 0 && (
            <span className="su-count">
              <Mark question />
              {q}
              <span className="su-word">
                {q === 1 ? 'question' : 'questions'}
              </span>
            </span>
          )}
          {d > 0 && (
            <span className="su-count">
              <Mark question={false} />
              {d}
              <span className="su-word">finished</span>
            </span>
          )}
        </Pressable>
      </span>
      <dialog
        ref={dialog}
        data-id="session-updates-dialog"
        className="su-dialog"
        aria-label="Other sessions"
        onClose={() => {
          setOpen(false);
        }}
        onClick={(e) => {
          if (e.target !== e.currentTarget) return;
          const r = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            e.currentTarget.close();
        }}
      >
        {open && (
          <>
            <div className="su-head">
              <h2>Other sessions</h2>
              <Pressable
                as="button"
                aria-label="Close updates"
                data-id="close-updates"
                onPress={() => {
                  dialog.current?.close();
                }}
              >
                ×
              </Pressable>
            </div>
            {q > 0 && (
              <>
                <h3>Waiting for you</h3>
                {questions.map(entry)}
              </>
            )}
            {d > 0 && (
              <>
                <div className="su-head">
                  <h3>Finished</h3>
                  <Pressable
                    as="button"
                    data-id="updates-mark-read"
                    disabled={saving}
                    onPress={() => {
                      setSaving(true);
                      setFailed(false);
                      void markRead(
                        finished.map((r) => ({
                          sessionId: r.sessionId,
                          at: r.unreadAt!,
                        })),
                      )
                        .catch(() => {
                          setFailed(true);
                        })
                        .finally(() => {
                          setSaving(false);
                        });
                    }}
                  >
                    {saving ? 'Saving…' : 'Mark finished as read'}
                  </Pressable>
                </div>
                {finished.map(entry)}
              </>
            )}
            {failed && (
              <p role="alert">Could not save read status. Try again.</p>
            )}
            {!label && <p>You’re caught up.</p>}
            {q > 0 && (
              <footer>Questions stay here until you answer them.</footer>
            )}
          </>
        )}
      </dialog>
    </>
  );
}
