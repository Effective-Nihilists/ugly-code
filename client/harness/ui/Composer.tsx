import { goalUsage } from './goalStatus';
import {
  ViewingContext,
  ViewChip,
  attachView,
  splitView,
} from './presentationContext';
import { GoalEditor } from './GoalEditor';
import { WorkingIndicator } from './ChatDock';
import { LEGACY_LINK } from '../remote/linkRecovery';
import { AgentMenu } from './AgentMenu';
import { agentRow } from '../proxy/agentActivity';
import { shownSubagent } from './subagentModel';
import { ReviewLink } from './GitWorkspace';
import {
  AttachButton,
  StagedFiles,
  UserMessage,
  useChatDraft,
} from './ChatFiles';
import { fileMessage, splitFiles } from '../../../shared/harness/chatFiles';
// Message box: Enter adds a line by default, Cmd+Enter (Ctrl+Enter off the Mac) sends, Esc
// interrupts while running, slash autocomplete from the session's commands
// (Enter or Tab picks the highlighted one while the menu is open), prefill from
// the undo flow. The box grows with its text up to MAX_INPUT_PX, then scrolls.
// The Enter preference also applies on a phone with a keyboard.
import { usePreference } from './preferences';
import {
  CodexPermissionSchema,
  type CodexPermission,
} from '../../../shared/harness/codexPermissions';
import React from 'react';
import { ContextGauge } from './ContextGauge';
import { Dictation, type DictationStatus } from './Dictation';
import { Button, Pressable, useAppOptional } from 'ugly-app/client';
import type { HarnessKind, ProxySnapshot } from '../../../shared/harness/types';
import { harnessLabel } from '../../../shared/harness/harnessRoute';
import type { ProxyHandle } from '../proxy/proxyClient';
import { joinAppend, subscribePrefill } from './sessionController';
import { useRouter } from '../../router';
import { choiceSuffix } from '../../../shared/harness/sessionChoice';
import {
  ClaudePermissionSchema,
  type ClaudePermission,
} from '../../../shared/harness/claudePermissions';
import { MenuItem, openAnchoredMenu } from './AnchoredMenu';
import { useCommandChoices } from './useCommandChoices';
import { ChevronDown, ChevronRight, Pencil, Trash2 } from 'lucide-react';
import { ActivitySpinner } from '../../ActivitySpinner';
import { SentMessages, sentMessages } from './SentMessages';
import { ConfirmPopup } from './ConfirmPopup';
import { ModelPicker } from './ModelPicker';
import { MONO, v } from './theme';

/** Tallest the input grows before it scrolls. */
export const MAX_INPUT_PX = 320;

/** Cmd+Enter or Ctrl+Enter: send. Plain or Shift+Enter: a new line. */
export function isSendKey(e: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
}): boolean {
  return e.key === 'Enter' && (e.metaKey || e.ctrlKey);
}

/** The placeholder, naming the send keys for this keyboard; none on a touch screen. */
export function composerPlaceholder(o: {
  mac: boolean;
  touch: boolean;
  sendOnEnter?: boolean;
  harness?: HarnessKind;
}): string {
  const base =
    o.harness === 'codex'
      ? 'Message Codex. Type / for commands.'
      : 'Message Claude. Type / for commands and skills.';
  if (o.touch) return base;
  if (o.sendOnEnter)
    return base + ' Enter to send. Shift+Enter for a new line.';
  return `${base} ${o.mac ? '⌘' : 'Ctrl+'}Enter to send.`;
}

function placeholderHere(harness: HarnessKind, sendOnEnter: boolean): string {
  if (typeof navigator === 'undefined')
    return composerPlaceholder({ mac: true, touch: false, harness });
  const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);
  const touch =
    typeof window !== 'undefined' &&
    window.matchMedia('(pointer: coarse)').matches;
  return composerPlaceholder({ mac, touch, harness, sendOnEnter });
}

/** Suggestions while the text is a single leading `/word` with no space yet. */
export function slashMatches(text: string, commands: string[]): string[] {
  if (!/^\/\S*$/.test(text)) return [];
  const q = text.slice(1).toLowerCase();
  return commands.filter((c) => c.toLowerCase().startsWith(q)).slice(0, 8);
}

// Only show suggestions supplied by the agent.
function nextPrompt(snap: ProxySnapshot): string {
  if (snap.state !== 'idle' || snap.queued.length || snap.pending.length)
    return '';
  return snap.promptSuggestion ?? '';
}

function codexPermissions(snap: ProxySnapshot): string {
  const policy = snap.codexPermissions;
  if (!policy) return 'Codex default';
  const sandbox: Record<string, string> = {
    readOnly: 'Read only',
    workspaceWrite: 'Workspace write',
    dangerFullAccess: 'Full access',
    externalSandbox: 'External sandbox',
  };
  const approval: Record<string, string> = {
    'on-request': 'Ask on request',
    'on-failure': 'Ask on failure',
    'never': 'Never ask',
    'untrusted': 'Ask unless trusted',
    'granular': 'Custom approvals',
  };
  return [
    sandbox[policy.sandbox] ?? policy.sandbox,
    approval[policy.approval] ?? policy.approval,
  ].join(' · ');
}

const permissionLabels: Record<ClaudePermission, string> = {
  default: 'Ask first',
  acceptEdits: 'Accept edits',
  plan: 'Plan only',
  auto: 'Auto',
  dontAsk: 'Deny unapproved',
  bypassPermissions: 'Full access',
};

function ClaudePermissions({
  mode,
  handle,
  onError,
  busy,
}: {
  mode: string;
  handle: ProxyHandle;
  onError: (message: string | null) => void;
  busy: boolean;
}): React.ReactElement {
  const router = useRouter();
  const anchor = React.useRef<HTMLSpanElement>(null);
  const current = ClaudePermissionSchema.safeParse(mode);
  const label = current.success
    ? permissionLabels[current.data]
    : mode || 'Unknown mode';
  const apply = (next: ClaudePermission): void => {
    void handle.setClaudePermission?.(next).catch((e: unknown) => {
      onError(e instanceof Error ? e.message : String(e));
    });
  };
  const open = (): void => {
    onError(null);
    if (busy) {
      onError('Finish or stop the turn first.');
      return;
    }
    openAnchoredMenu(
      router,
      anchor.current,
      (close) => (
        <>
          {ClaudePermissionSchema.options.map((next) => (
            <MenuItem
              key={next}
              data-id={`claude-mode-${next}`}
              label={permissionLabels[next]}
              hint={
                {
                  default: 'Ask before restricted actions',
                  acceptEdits: 'Approve file edits automatically',
                  plan: 'Explore and plan without editing',
                  auto: 'Let Claude assess actions automatically',
                  dontAsk: 'Block actions that need approval',
                  bypassPermissions:
                    'Allow ordinary tools automatically. Safety checks and explicit rules can still ask.',
                }[next]
              }
              aria-pressed={mode === next}
              trailing={mode === next ? '✓' : null}
              {...(next === 'bypassPermissions'
                ? { tone: 'danger' as const }
                : {})}
              onPress={() => {
                close();
                if (mode === next) return;
                if (next !== 'bypassPermissions') {
                  apply(next);
                  return;
                }
                const pop = router.openPopup(
                  <ConfirmPopup
                    title="Give Claude full access?"
                    body="Claude can run commands and change files without approval. Explicit permission rules, safety checks and questions can still prompt you. This affects everyone using this session and becomes the default for future Claude sessions on this computer until you switch back."
                    confirmLabel="Allow and remember"
                    idPrefix="claude-access"
                    onCancel={() => {
                      pop.hide();
                    }}
                    onConfirm={() => {
                      pop.hide();
                      apply(next);
                    }}
                  />,
                  { mode: 'transient' },
                );
              }}
            />
          ))}
        </>
      ),
      { 'data-id': 'claude-permissions-menu', 'align': 'start', 'width': 300 },
    );
  };
  return (
    <span ref={anchor} style={{ display: 'flex', minWidth: 0 }}>
      <Pressable
        data-id="composer-permissions"
        aria-label={`Claude permissions, ${label}`}
        onPress={open}
        style={{
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          padding: '5px 8px',
          borderRadius: 7,
          background: v('raised'),
          color: mode === 'bypassPermissions' ? v('del') : v('muted'),
          minWidth: 0,
        }}
      >
        {label}
      </Pressable>
    </span>
  );
}

function CodexPermissions({
  snap,
  handle,
  running,
  onError,
}: {
  snap: ProxySnapshot;
  handle: ProxyHandle;
  running: boolean;
  onError: (message: string | null) => void;
}): React.ReactElement {
  const router = useRouter();
  const anchor = React.useRef<HTMLSpanElement>(null);
  const configured = codexPermissions(snap);
  const current =
    snap.codexMode ?? (snap.codexFullAccess ? 'full' : 'configured');
  const turn =
    snap.codexTurnMode ?? (snap.codexTurnFullAccess ? 'full' : 'configured');
  const labels = {
    configured: 'Configured',
    readOnly: 'Read only',
    workspaceWrite: 'Workspace write',
    full: 'Full access',
  };
  const hints = {
    configured,
    readOnly: 'Ask before writing files or using the network',
    workspaceWrite: 'Edit this workspace. Ask for broader access',
    full: 'No sandbox or approval prompts',
  };
  const unrestricted = (mode: CodexPermission): boolean =>
    mode === 'full' ||
    (mode === 'configured' &&
      snap.codexPermissions?.sandbox === 'dangerFullAccess');
  const choose = (mode: CodexPermission): void => {
    if (mode === current) return;
    const apply = (): void => {
      const request =
        snap.codexMode && handle.setCodexPermission
          ? handle.setCodexPermission(mode)
          : handle.setCodexFullAccess?.(mode === 'full');
      void request?.catch((e: unknown) => {
        onError(e instanceof Error ? e.message : String(e));
      });
    };
    if (!unrestricted(mode)) {
      apply();
      return;
    }
    const pop = router.openPopup(
      <ConfirmPopup
        title="Give Codex full access?"
        body="Starting with the next regular turn, Codex can modify files outside this project and access the network. This applies to everyone using this session and becomes the default for future Codex sessions on this computer until you switch back."
        confirmLabel="Allow and remember"
        idPrefix="codex-access"
        onCancel={() => {
          pop.hide();
        }}
        onConfirm={() => {
          pop.hide();
          apply();
        }}
      />,
      { mode: 'transient' },
    );
  };
  const label = current === 'configured' ? configured : labels[current];
  return (
    <span ref={anchor} style={{ display: 'flex', minWidth: 0 }}>
      <Pressable
        data-id="composer-permissions"
        aria-label={`Codex permissions, ${label}`}
        aria-pressed={snap.codexFullAccess}
        style={{
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          padding: '5px 8px',
          borderRadius: 7,
          background: v('raised'),
          color: unrestricted(current) ? v('del') : v('muted'),
          minWidth: 0,
          textAlign: 'center',
        }}
        onPress={() => {
          onError(null);
          openAnchoredMenu(
            router,
            anchor.current,
            (close) => (
              <>
                {CodexPermissionSchema.options
                  .filter(
                    (mode) =>
                      (snap.codexMode !== undefined &&
                        handle.setCodexPermission !== undefined) ||
                      mode === 'configured' ||
                      mode === 'full',
                  )
                  .map((mode) => (
                    <MenuItem
                      key={mode}
                      data-id={`codex-mode-${mode}`}
                      label={labels[mode]}
                      hint={hints[mode]}
                      aria-pressed={mode === current}
                      trailing={mode === current ? '✓' : null}
                      {...(unrestricted(mode)
                        ? { tone: 'danger' as const }
                        : {})}
                      onPress={() => {
                        close();
                        choose(mode);
                      }}
                    />
                  ))}
              </>
            ),
            {
              'data-id': 'codex-permissions-menu',
              'align': 'start',
              'width': 300,
            },
          );
        }}
      >
        {running && turn !== current ? 'Next: ' : ''}
        {label}
      </Pressable>
    </span>
  );
}

function SendIcon(): React.ReactElement {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M10 17V3m-6 6 6-6 6 6" />
    </svg>
  );
}

// A live session can re-render many times during these three seconds. Keep
// the timer tied to the dictated draft while using the latest send handler.
function VoiceCountdown({
  onSend,
  onCancel,
}: {
  onSend: () => void;
  onCancel: () => void;
}) {
  const [seconds, setSeconds] = React.useState(3);
  const actions = React.useRef({ onSend, onCancel });
  React.useLayoutEffect(() => {
    actions.current = { onSend, onCancel };
  });
  React.useLayoutEffect(() => {
    let remaining = 3;
    const timer = window.setInterval(() => {
      remaining--;
      if (remaining > 0) setSeconds(remaining);
      else {
        window.clearInterval(timer);
        if (document.hidden) actions.current.onCancel();
        else actions.current.onSend();
      }
    }, 1000);
    const cancel = () => {
      window.clearInterval(timer);
      actions.current.onCancel();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', cancel);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', cancel);
    };
  }, []);
  return (
    <div
      data-id="dictation-countdown"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        borderRadius: 8,
        paddingLeft: 12,
        background: v('accentSoft'),
        color: v('accent'),
        fontSize: 13,
        fontVariantNumeric: 'tabular-nums',
      }}
    >
      <span role="status">Sending in {seconds}s</span>
      <Button
        data-id="dictation-cancel"
        variant="ghost"
        style={{ minHeight: 40, color: 'inherit', fontWeight: 600 }}
        onClick={onCancel}
      >
        Cancel
      </Button>
    </div>
  );
}

export function Composer({
  attachPreview,
  onStopped,
  onPauseLink,
  listedAgents,
  onOpenAgent,
  updates,
  computerId,
  startAndSend,
  sessionId,
  snap,
  handle,
  onSent,
  canPickModel = false,
  inset = 32,
}: {
  attachPreview?: React.Ref<(file: File) => void>;
  onStopped?: () => void;
  onPauseLink?: () => void;
  onOpenAgent?: (id: string) => void;
  listedAgents?: import('../../../shared/harness/types').AgentRow[] | undefined;
  updates?: React.ReactNode;
  computerId?: string;
  sessionId: string;
  snap: ProxySnapshot;
  handle: ProxyHandle | null;
  startAndSend?: (text: string) => Promise<void>;
  /** After a message was accepted (sent or queued). */
  onSent?: () => void;
  /** The model chip opens the picker (the computer); off, it only shows the model (the phone). */
  canPickModel?: boolean;
  /** Side padding: matches the message list's, so both share one column. */
  inset?: number | string;
}): React.ReactElement {
  const menuAgents = React.useMemo(() => {
    const rows = new Map(listedAgents?.map((a) => [a.id, a]));
    for (const item of [...snap.items, ...(snap.nestedAgents ?? [])])
      if (item.kind === 'subagent')
        rows.set(item.id, agentRow(shownSubagent(item, snap.state)));
    return [...rows.values()];
  }, [listedAgents, snap.items, snap.nestedAgents, snap.state]);
  const router = useRouter();

  const [active, setActive] = React.useState(0);
  const [menuOpen, setMenuOpen] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const socket = useAppOptional()?.uglyBotSocket;
  const waveform = React.useRef<SVGSVGElement>(null);
  const [goalExpanded, setGoalExpanded] = React.useState(true);
  const [dictating, setDictating] = React.useState<DictationStatus>(null);
  const draft = useChatDraft(snap.sessionId || sessionId, computerId, setError);
  React.useImperativeHandle(attachPreview, () => draft.upload, [draft.upload]);
  const { text, setText, files } = draft;
  // A queue event can arrive before the command acknowledgement. Keep
  // the selected row in place until the send or delete call settles.
  const [operation, setOperation] = React.useState<{
    index: number;
    queue: string[];
    kind: 'send' | 'delete';
  } | null>(null);
  const shownQueue = operation?.queue ?? snap.queued;
  const [receipt, setReceipt] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (!receipt) return;
    const timer = window.setTimeout(() => {
      setReceipt(null);
    }, 4000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [receipt]);
  const ref = React.useRef<HTMLTextAreaElement>(null);
  const composerRef = React.useRef<HTMLDivElement>(null);
  const running = snap.state === 'running' || snap.state === 'needs_you';
  const sendOnEnter = usePreference('enter') === 'Send';
  const showSuggestions = usePreference('suggestions') === 'On';
  const [shortHint, setShortHint] = React.useState(false);
  const placeholder = React.useMemo(
    () => placeholderHere(snap.harness, sendOnEnter),
    [snap.harness, sendOnEnter],
  );

  // Freeze the list while browsing so live turns cannot shift the cursor.
  interface Entry {
    text: string;
    files: typeof files;
  }
  const recall = React.useRef<{
    session: string;
    original: Entry;
    messages: ReturnType<typeof sentMessages>;
    index: number;
    shown: Entry;
  } | null>(null);
  const session = snap.sessionId || sessionId;
  React.useLayoutEffect(() => {
    const r = recall.current;
    if (
      r &&
      (r.session !== session ||
        r.shown.text !== text ||
        r.shown.files !== files)
    ) {
      recall.current = null;
    }
  }, [session, text, files]);
  const measure = React.useRef<(() => void) | null>(null);
  // Measuring the live textarea at auto height briefly expands the chat,
  // clamping its scrollTop and making it look like the reader scrolled up.
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const mirror = el.cloneNode(false) as HTMLTextAreaElement;
    mirror.removeAttribute('data-id');
    mirror.removeAttribute('aria-label');
    mirror.setAttribute('aria-hidden', 'true');
    mirror.tabIndex = -1;
    Object.assign(mirror.style, {
      position: 'fixed',
      top: '0',
      left: '0',
      visibility: 'hidden',
      height: 'auto',
      overflow: 'hidden',
      pointerEvents: 'none',
    });
    el.after(mirror);
    // The session pane already excludes Studio's title bar and safe areas.
    // Its height also changes when the phone keyboard opens.
    const pane =
      composerRef.current?.closest('.chat-dock')?.parentElement ??
      composerRef.current?.parentElement;
    const resize = (editing = false) => {
      if (!el.clientWidth) return;
      // Chromium scrolls just enough for the caret and clips the bottom of
      // the last line. Keep that line visible through a resize too, unless
      // the user moved the caret or scrolled back to read earlier text.
      const follow =
        el.selectionStart === el.value.length &&
        (editing || el.scrollHeight - el.clientHeight - el.scrollTop <= 1);
      // Don't let the shortcut guide consume five lines of a narrow split.
      const narrow = el.clientWidth < 220;
      setShortHint(narrow);
      mirror.placeholder = narrow ? '' : el.placeholder;
      mirror.style.width = String(el.clientWidth) + 'px';
      mirror.value = el.value;
      const height = mirror.scrollHeight;
      const cap = pane
        ? Math.min(
            MAX_INPUT_PX,
            Math.max(45, Math.floor(pane.clientHeight * 0.4)),
          )
        : MAX_INPUT_PX;
      el.style.height = String(Math.min(height, cap)) + 'px';
      el.style.overflowY = height > cap ? 'auto' : 'hidden';
      if (follow && height > cap) el.scrollTop = el.scrollHeight;
    };
    resize();
    const observer = new ResizeObserver(() => {
      resize();
    });
    observer.observe(el);
    if (pane) observer.observe(pane);
    measure.current = () => {
      resize(true);
    };
    return () => {
      observer.disconnect();
      measure.current = null;
      mirror.remove();
    };
  }, []);
  React.useLayoutEffect(() => {
    measure.current?.();
  }, [text]);
  React.useEffect(
    () =>
      subscribePrefill(sessionId, (t, mode) => {
        const restored = splitFiles(splitView(t).text);
        if (restored.files.length)
          draft.setFiles((cur) =>
            mode === 'append' ? [...cur, ...restored.files] : restored.files,
          );
        setText((cur) =>
          mode === 'append' ? joinAppend(cur, restored.text) : restored.text,
        );
        ref.current?.focus();
      }),
    [sessionId],
  );

  const [dismissed, setDismissed] = React.useState<number | null>(null);
  const suggestion =
    showSuggestions && !files.length && text === '' && dismissed !== snap.turn
      ? nextPrompt(snap)
      : '';
  const acceptSuggestion = (): void => {
    setText(suggestion);
    setDismissed(snap.turn);
    ref.current?.focus();
  };
  const commands = useCommandChoices(handle, snap, text);
  const matches = menuOpen
    ? slashMatches(text.replace(/^[$@]/, '/'), commands.names)
    : [];

  const [starting, setStarting] = React.useState(false);
  const [pendingVoice, setPendingVoice] = React.useState<{
    text: string;
    files: typeof files;
    session: string;
    computer: string | undefined;
  } | null>(null);
  const cancelVoice = () => {
    setPendingVoice(null);
  };
  const voiceReady =
    pendingVoice !== null &&
    pendingVoice.text === text &&
    pendingVoice.files === files &&
    pendingVoice.session === (snap.sessionId || sessionId) &&
    pendingVoice.computer === computerId &&
    !draft.blocked &&
    !starting &&
    snap.state !== 'error' &&
    dictating !== 'Listening… Release to transcribe';
  React.useLayoutEffect(() => {
    if (pendingVoice && !voiceReady) setPendingVoice(null);
  }, [pendingVoice, voiceReady]);
  const viewing = React.useContext(ViewingContext);
  const send = (): void => {
    cancelVoice();
    if (draft.blocked || dictating) return;
    if (files.length && text.trim().startsWith('/')) {
      setError('Send attachments separately from slash commands.');
      return;
    }
    const t = fileMessage(text, snap.sessionId || sessionId, files);
    if (t === '' || starting) return;
    if (
      snap.harness === 'codex' &&
      handle?.shell &&
      /^\/shell(?:\s|$)/.test(t)
    ) {
      const command = t.slice(6).trim();
      if (!command) {
        setError('Add a command after /shell.');
        return;
      }
      const shell = handle.shell.bind(handle);
      const pop = router.openPopup(
        <ConfirmPopup
          title="Run with full computer access?"
          body={
            'This command runs outside the Codex sandbox in ' +
            snap.cwd +
            '\n\n' +
            command
          }
          confirmLabel="Run once"
          idPrefix="shell-command"
          onCancel={() => {
            pop.hide();
          }}
          onConfirm={() => {
            pop.hide();
            setStarting(true);
            shell(command)
              .then(() => {
                setText((cur) => (cur.trim() === t ? '' : cur));
              })
              .catch((e: unknown) => {
                setError(e instanceof Error ? e.message : String(e));
              })
              .finally(() => {
                setStarting(false);
              });
          }}
        />,
        { mode: 'transient' },
      );
      return;
    }
    const message = attachView(t, viewing?.view ?? null);
    const request = handle ? handle.send(message) : startAndSend?.(message);
    if (!request) return;
    viewing?.sent();
    if (!handle) setStarting(true);
    setText('');
    draft.setFiles([]);
    setError(null);
    request
      .then(() => {
        onSent?.();
      })
      .catch((e: unknown) => {
        draft.restore([t]);
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        setStarting(false);
      });
  };

  // Use the normal command path without submitting or clearing the user's draft.
  const [compacting, setCompacting] = React.useState(false);
  const compactQueued = snap.queued.some((q) => q.trim() === '/compact');
  // The command resolves when accepted, before the compaction finishes.
  const [compactActive, setCompactActive] = React.useState(false);
  React.useEffect(() => {
    if (compactQueued || compacting) setCompactActive(true);
    else if (!running) setCompactActive(false);
  }, [compactQueued, compacting, running]);
  const compact = (): void => {
    if (!handle || compacting) return;
    const queued = running || snap.queued.length > 0;
    const pop = router.openPopup(
      <ConfirmPopup
        idPrefix="compact-context"
        title="Compact context?"
        body={`${harnessLabel(snap.harness)} will summarize earlier messages to free up context. Some details may be lost.${queued ? ' The command will wait for the current work and queued messages to finish.' : ''}`}
        confirmLabel={queued ? 'Queue compaction' : 'Compact'}
        confirmVariant="primary"
        onCancel={() => {
          pop.hide();
        }}
        onConfirm={() => {
          pop.hide();
          setCompacting(true);
          setError(null);
          setReceipt(null);
          void handle
            .send('/compact')
            .then((result) => {
              setReceipt(
                result.queued
                  ? 'Context compaction queued'
                  : 'Context compaction requested',
              );
            })
            .catch((e: unknown) => {
              setError(e instanceof Error ? e.message : String(e));
            })
            .finally(() => {
              setCompacting(false);
            });
        }}
      />,
      { mode: 'transient' },
    );
  };

  // Stopping hands any queued messages back to the box instead of sending them.
  const [stopping, setStopping] = React.useState<'waiting' | 'delayed'>();
  const stopGeneration = React.useRef(0);
  React.useLayoutEffect(() => {
    setStopping(undefined);
    return () => {
      stopGeneration.current += 1;
    };
  }, [running, snap.turn, handle]);
  React.useEffect(() => {
    if (stopping !== 'waiting') return;
    const timer = window.setTimeout(() => {
      console.warn('[chat] interrupt still waiting for turn completion', {
        sessionId,
        turn: snap.turn,
      });
      setStopping('delayed');
    }, 5000);
    return () => {
      window.clearTimeout(timer);
    };
  }, [stopping, sessionId, snap.turn]);
  const stopSession = () => {
    if (!handle || !onStopped) return;
    const generation = stopGeneration.current;
    const popup = router.openPopup(
      <ConfirmPopup
        idPrefix="stop-unresponsive"
        title="Stop session?"
        body="End the agent process for this session. You can reopen the saved conversation. Unsaved work may be lost."
        confirmLabel="Stop session"
        confirmVariant="error"
        onCancel={() => {
          popup.hide();
        }}
        onConfirm={() => {
          popup.hide();
          if (generation !== stopGeneration.current) return;
          setStopping('waiting');
          void handle
            .stop()
            .then(onStopped)
            .catch((err: unknown) => {
              setStopping('delayed');
              setError(err instanceof Error ? err.message : String(err));
            });
        }}
      />,
      { mode: 'transient' },
    );
  };
  const stop = (): void => {
    if (stopping === 'waiting') return;
    if (running && handle) {
      setStopping('waiting');
      setError(null);
    }
    const generation = stopGeneration.current;
    cancelVoice();
    handle
      ?.interrupt(snap.state === 'idle' ? snap.cursor : undefined)
      .then((back) => {
        if (back.length > 0) draft.restore(back);
      })
      .catch((err: unknown) => {
        if (generation !== stopGeneration.current) return;
        if (running) setStopping('delayed');
        console.warn('[chat] interrupt failed', { sessionId, turn: snap.turn });
        setError(err instanceof Error ? err.message : String(err));
      });
  };

  const pick = (cmd: string): void => {
    setText(`${commands.prefix}${cmd} `);
    setActive(0);
    ref.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.nativeEvent.isComposing) return;
    // Cmd/Ctrl+Enter sends what is typed, even with the slash menu open.
    if (isSendKey(e)) {
      e.preventDefault();
      send();
      return;
    }
    if (
      suggestion &&
      e.key === 'Tab' &&
      !e.shiftKey &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      e.preventDefault();
      acceptSuggestion();
      return;
    }
    if (suggestion && e.key === 'Escape') {
      e.preventDefault();
      setDismissed(snap.turn);
      return;
    }
    if (matches.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const d = e.key === 'ArrowDown' ? 1 : -1;
        setActive((a) => (a + d + matches.length) % matches.length);
        return;
      }
      // While the menu is open, Enter or Tab picks the highlighted command.
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        pick(matches[Math.min(active, matches.length - 1)]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMenuOpen(false);
        return;
      }
    }
    if (
      (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
      !e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.shiftKey &&
      !dictating &&
      !draft.blocked
    ) {
      const { selectionStart, selectionEnd } = e.currentTarget;
      if (selectionStart !== selectionEnd) return;
      const older = e.key === 'ArrowUp';
      if (older ? selectionStart !== 0 : selectionEnd !== text.length) return;
      if (!older && !recall.current) return;
      const original = { text, files };
      const cursor = recall.current ?? {
        session,
        original,
        messages: sentMessages(snap.items),
        index: -1,
        shown: original,
      };
      const index = cursor.index + (older ? 1 : -1);
      if (index >= cursor.messages.length) return;
      e.preventDefault();
      cancelVoice();
      const shown =
        index < 0
          ? cursor.original
          : splitFiles(splitView(cursor.messages[index].text).text);
      recall.current = index < 0 ? null : { ...cursor, index, shown };
      setMenuOpen(false);
      setText(shown.text);
      draft.setFiles(shown.files);
      return;
    }
    if (e.key === 'Escape' && running) {
      e.preventDefault();
      stop();
      return;
    }
    if (sendOnEnter && e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      send();
    }
  };

  return (
    <div
      ref={composerRef}
      data-id="composer"
      style={{
        paddingInline: inset,
        paddingBlock: '0 var(--h-composer-gap, 28px)',
        maxWidth: 760,
        width: '100%',
        margin: '0 auto var(--h-pad-bottom, 0px)',
        flexShrink: 0,
        boxSizing: 'border-box',
        position: 'relative',
      }}
    >
      <ViewChip />
      {snap.goal && handle && (
        <div
          data-id="goal-panel"
          style={{
            background: v('accentSoft'),
            borderRadius: 16,
            padding: '4px 8px',
            marginBottom: 10,
            fontSize: 13,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center' }}>
            <Pressable
              data-id="goal-toggle"
              aria-label={goalExpanded ? 'Collapse goal' : 'Expand goal'}
              aria-expanded={goalExpanded}
              onPress={() => {
                setGoalExpanded(!goalExpanded);
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                flex: 1,
                gap: 8,
                padding: '8px',
                fontWeight: 600,
                color: v('accent'),
              }}
            >
              {goalExpanded ? (
                <ChevronDown size={16} />
              ) : (
                <ChevronRight size={16} />
              )}
              Goal
              <span style={{ fontWeight: 400, color: v('muted') }}>
                {goalUsage(snap)}
              </span>
            </Pressable>
            <Button
              data-id="goal-edit"
              aria-label="Edit goal"
              variant="ghost"
              onClick={() => {
                if (!snap.goal) return;
                const popup = router.openPopup(
                  <GoalEditor
                    objective={snap.goal}
                    codex={snap.harness === 'codex'}
                    queued={
                      snap.harness === 'claude' &&
                      (running || snap.queued.length > 0)
                    }
                    save={(command) => handle.send(command)}
                    close={() => {
                      popup.hide();
                    }}
                  />,
                  { mode: 'transient' },
                );
              }}
            >
              <Pencil size={16} aria-hidden="true" />
            </Button>
          </div>
          {goalExpanded && (
            <div
              style={{
                maxHeight: 'min(18dvh, 120px)',
                overflowY: 'auto',
                overflowWrap: 'anywhere',
                whiteSpace: 'pre-wrap',
                padding: '0 8px 6px',
                lineHeight: 1.45,
              }}
            >
              {snap.goal}
            </div>
          )}
        </div>
      )}
      <ReviewLink
        computerId={computerId}
        session={sessionId}
        actual={snap.sessionId}
        items={snap.items}
      />
      {matches.length > 0 && (
        <div
          role="listbox"
          aria-label="Slash commands"
          data-id="slash-menu"
          style={{
            position: 'absolute',
            left: inset,
            right: inset,
            bottom: '100%',
            maxHeight: '40vh',
            overflowY: 'auto',
            marginBottom: -36,
            background: v('surface'),
            borderRadius: 7,
            boxShadow: 'var(--h-shadow)',
            border: `1px solid ${v('line')}`,
            padding: 6,
            display: 'flex',
            flexDirection: 'column',
            zIndex: 5,
          }}
        >
          {matches.map((c, i) => (
            <Pressable
              key={c}
              data-id={`slash-${c}`}
              aria-label={`Command ${c}`}
              onPress={() => {
                pick(c);
              }}
              style={{
                padding: '8px 12px',
                borderRadius: 10,
                fontFamily: MONO,
                fontSize: 13,
                background: i === active ? v('accentSoft') : 'transparent',
                color: v('text'),
              }}
            >
              {commands.prefix}
              {c}
              {commands.detail(c) && (
                <span
                  style={{
                    fontFamily: 'var(--app-font-body)',
                    marginLeft: 10,
                    color: v('muted'),
                  }}
                >
                  {commands.detail(c)}
                </span>
              )}
            </Pressable>
          ))}
        </div>
      )}
      {receipt && (
        <div
          role="status"
          data-id="queue-receipt"
          style={{
            color: v('muted'),
            fontSize: 13,
            textAlign: 'right',
            marginBottom: 6,
          }}
        >
          {receipt}
        </div>
      )}
      {shownQueue.length > 0 && (
        <div
          data-id="composer-queued"
          aria-live="polite"
          style={{
            marginBottom: 10,
            padding: '8px 12px',
            borderRadius: 14,
            background: v('surface'),
            border: `1px solid ${v('line')}`,
            fontSize: 13,
          }}
        >
          <div style={{ color: v('muted'), fontWeight: 600, marginBottom: 4 }}>
            Queued ({shownQueue.length}) ·{' '}
            {running
              ? 'Sends after this turn'
              : 'Sends before your next message'}
            {handle && snap.cursor && snap.state === 'idle' && (
              <Button data-id="queue-restore" variant="ghost" onClick={stop}>
                Move to composer
              </Button>
            )}
          </div>
          <div style={{ overflowY: 'auto', maxHeight: 'min(24vh, 200px)' }}>
            {shownQueue.map((q, i) => {
              const claude = snap.harness === 'claude';
              const token = claude && i !== 0 ? undefined : snap.steerToken;
              const action = running ? 'Interrupt & send' : 'Send now';
              return (
                <div
                  key={i}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 8,
                    padding: '6px 0',
                    borderTop: i ? `1px solid ${v('line')}` : undefined,
                  }}
                >
                  <span
                    style={{
                      flex: 1,
                      minWidth: 0,
                      color: v('text'),
                      whiteSpace: 'pre-wrap',
                      overflowWrap: 'anywhere',
                    }}
                  >
                    <UserMessage text={q} />
                  </span>
                  {operation?.index === i ? (
                    <span
                      role="status"
                      data-id="queue-busy"
                      aria-label={
                        operation.kind === 'send'
                          ? 'Sending queued message'
                          : 'Deleting queued message'
                      }
                      style={{ padding: 8 }}
                    >
                      <ActivitySpinner size={16} />
                    </span>
                  ) : (
                    <>
                      {handle?.editQueue && (
                        <Button
                          data-id={`delete-queue-${i}`}
                          variant="ghost"
                          aria-label={`Delete queued message ${i + 1}`}
                          disabled={!!operation}
                          style={{
                            flexShrink: 0,
                            color: v('muted'),
                            width: 36,
                            height: 36,
                            padding: 0,
                          }}
                          onClick={() => {
                            setError(null);
                            setReceipt(null);
                            setOperation({
                              index: i,
                              queue: shownQueue,
                              kind: 'delete',
                            });
                            void handle
                              .editQueue?.({
                                index: i,
                                expected: shownQueue,
                                change: { remove: true },
                              })
                              .catch((e: unknown) => {
                                setError(
                                  e instanceof Error ? e.message : String(e),
                                );
                              })
                              .finally(() => {
                                setOperation(null);
                              });
                          }}
                        >
                          <Trash2 size={16} />
                        </Button>
                      )}
                      {!operation &&
                        handle?.steerQueued &&
                        token &&
                        (claude ||
                          !['/review', '/compact'].includes(q.trim())) && (
                          <Button
                            data-id={`queue-send-${i}`}
                            aria-label={
                              claude
                                ? action
                                : `Send queued message ${i + 1} now`
                            }
                            variant="ghost"
                            style={{
                              flexShrink: 0,
                              color: v('accent'),
                              width: claude ? 'auto' : 36,
                              height: 36,
                              padding: claude ? '0 8px' : 0,
                              background: v('accentSoft'),
                              borderRadius: 8,
                            }}
                            onClick={() => {
                              setError(null);
                              setReceipt(null);
                              setOperation({
                                index: i,
                                queue: shownQueue,
                                kind: 'send',
                              });
                              void handle
                                .steerQueued?.(i, token)
                                .then(() => {
                                  setReceipt(
                                    claude
                                      ? running
                                        ? 'Interrupt requested. Sending next.'
                                        : 'Sending queued message…'
                                      : 'Sent to the current turn',
                                  );
                                })
                                .catch((e: unknown) => {
                                  setError(
                                    e instanceof Error ? e.message : String(e),
                                  );
                                })
                                .finally(() => {
                                  setOperation(null);
                                });
                            }}
                          >
                            {claude ? action : <SendIcon />}
                          </Button>
                        )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
      <div
        data-composer-box=""
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault();
        }}
        onDrop={(e) => {
          if (e.dataTransfer.files.length) {
            e.preventDefault();
            draft.add(e.dataTransfer.files);
          }
        }}
        onPaste={(e) => {
          if (e.clipboardData.files.length) {
            e.preventDefault();
            draft.add(e.clipboardData.files);
          }
        }}
        style={{
          borderRadius: 14,
          background: 'color-mix(in srgb, var(--h-surface) 91%, transparent)',
          boxShadow: 'var(--h-shadow)',
          border: `1px solid ${v('line')}`,
          padding: '14px clamp(8px,2vw,14px) 10px clamp(8px,2vw,20px)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <StagedFiles draft={draft} claude={snap.harness === 'claude'} />
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
          <div
            style={{
              position: 'relative',
              flex: 1,
              minWidth: 0,
              display: 'flex',
            }}
          >
            {dictating && (
              <div
                role="status"
                style={{
                  position: 'absolute',
                  inset: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center',
                  color: v('muted'),
                  fontSize: 12,
                }}
              >
                {dictating !== 'Transcribing…' && (
                  <svg
                    ref={waveform}
                    data-id="voice-waveform"
                    aria-hidden="true"
                    width="100%"
                    height="26"
                    viewBox="0 0 240 26"
                    preserveAspectRatio="none"
                    fill={v('accent')}
                  >
                    {Array.from({ length: 60 }, (_, i) => (
                      <rect
                        key={i}
                        x={4 * i}
                        y={12}
                        width="2.5"
                        height={2}
                        rx={1.25}
                      />
                    ))}
                  </svg>
                )}
                {dictating}
              </div>
            )}
            <textarea
              ref={ref}
              readOnly={!!dictating}
              data-id="composer-input"
              aria-label={`Message ${harnessLabel(snap.harness)}`}
              rows={2}
              value={text}
              placeholder={
                suggestion ||
                (shortHint
                  ? `Message ${harnessLabel(snap.harness)}`
                  : placeholder)
              }
              onChange={(e) => {
                setText(e.target.value);
                setActive(0);
                setMenuOpen(true);
              }}
              onKeyDown={onKeyDown}
              style={{
                visibility: dictating ? 'hidden' : 'visible',
                width: '100%',
                minWidth: 0,
                background: 'transparent',
                border: 0,
                color: v('text'),
                fontSize: 15,
                resize: 'none',
                outline: 'none',
                fontFamily: 'inherit',
                lineHeight: 1.5,
                padding: 0,
                boxSizing: 'border-box',
                maxHeight: MAX_INPUT_PX,
              }}
            />
          </div>
          {onOpenAgent && (
            <AgentMenu agents={menuAgents} onOpen={onOpenAgent} />
          )}
          {handle &&
            (snap.harness === 'codex' ||
              snap.slashCommands.includes('compact')) &&
            snap.turn > 0 &&
            snap.state !== 'error' && (
              <ContextGauge
                usage={snap.usage}
                busy={compacting || compactQueued || (compactActive && running)}
                onCompact={compact}
              />
            )}
          {suggestion && (
            <Pressable
              data-id="accept-suggestion"
              aria-label={`Use suggested prompt: ${suggestion}`}
              onPress={acceptSuggestion}
              style={{
                color: v('accent'),
                background: v('raised'),
                padding: '4px 9px',
                borderRadius: 10,
                fontSize: 12,
                whiteSpace: 'nowrap',
              }}
            >
              Use ↹
            </Pressable>
          )}
        </div>
        {running && stopping && (
          <div
            role="status"
            data-id="composer-stopping"
            style={{ fontSize: 13, color: v('muted') }}
          >
            {stopping === 'waiting'
              ? 'Stopping turn…'
              : 'Still waiting for the agent to stop.'}
            {stopping === 'delayed' && onStopped && (
              <Button
                variant="ghost"
                data-id="composer-stop-session"
                onClick={stopSession}
              >
                Stop session…
              </Button>
            )}
          </div>
        )}
        {error !== null && (
          <div
            data-id="composer-error"
            style={{ color: v('del'), fontSize: 13, overflowWrap: 'anywhere' }}
          >
            {error}
            {onPauseLink && error === LEGACY_LINK && (
              <Pressable
                as="button"
                data-id="pause-desktop-link"
                onPress={onPauseLink}
                style={{
                  display: 'block',
                  padding: 8,
                  color: v('accent'),
                  background: 'transparent',
                  border: 0,
                  cursor: 'pointer',
                }}
              >
                Pause this phone session for 6½ minutes
              </Pressable>
            )}
          </div>
        )}
        {voiceReady && !dictating && (
          <VoiceCountdown onSend={send} onCancel={cancelVoice} />
        )}
        <div
          className="h-composer-actions"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'clamp(4px,1vw,8px)',
            fontSize: 13,
            color: v('muted'),
          }}
        >
          <SentMessages
            items={snap.items}
            select={(message) => {
              cancelVoice();
              draft.restore([message]);
              ref.current?.focus();
            }}
          />
          <AttachButton
            add={draft.add}
            attachDesktop={draft.attachDesktop}
            computerId={computerId}
            session={snap.sessionId || sessionId}
            cwd={snap.cwd}
            reference={(path) => {
              setText((cur) => joinAppend(cur, '@' + JSON.stringify(path)));
              ref.current?.focus();
            }}
          />
          {(() => {
            // The model the CLI reports it runs; a pick it did not take is
            // flagged here and explained in the picker.
            const label = [
              !handle
                ? starting
                  ? 'Starting…'
                  : 'Starts on send'
                : snap.model !== ''
                  ? snap.model
                  : 'Default model',
              ...choiceSuffix(snap.choice, snap.harness),
              ...(snap.modelPending !== undefined ? ['pick not applied'] : []),
            ].join(' · ');
            const chip = {
              minWidth: 0,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              padding: '6px 12px',
              borderRadius: 7,
              background: v('raised'),
              color: v('muted'),
              fontSize: 13,
            } as const;
            return canPickModel && handle ? (
              <Pressable
                data-id="composer-model"
                aria-label={`Model: ${label}. Change model${snap.harness === 'codex' ? ' or effort' : ', effort or ultracode'}`}
                onPress={() => {
                  const pop = router.openPopup(
                    <ModelPicker
                      handle={handle}
                      harness={snap.harness}
                      choice={snap.choice ?? {}}
                      model={snap.model}
                      {...(snap.modelPending !== undefined
                        ? { modelPending: snap.modelPending }
                        : {})}
                      {...(snap.cliVersion !== undefined
                        ? { cliVersion: snap.cliVersion }
                        : {})}
                      onClose={() => {
                        pop.hide();
                      }}
                    />,
                    { mode: 'transient' },
                  );
                }}
                style={chip}
              >
                {label}
              </Pressable>
            ) : (
              <span data-id="composer-model" style={chip}>
                {label}
              </span>
            );
          })()}
          {canPickModel &&
            snap.harness === 'claude' &&
            handle?.setClaudePermission &&
            snap.claudePermission !== undefined && (
              <ClaudePermissions
                mode={snap.claudePermission}
                busy={running || snap.queued.length > 0}
                handle={handle}
                onError={setError}
              />
            )}
          {canPickModel &&
            snap.harness === 'codex' &&
            snap.codexFullAccess !== undefined &&
            handle?.setCodexFullAccess && (
              <CodexPermissions
                snap={snap}
                handle={handle}
                running={running}
                onError={setError}
              />
            )}
          <span style={{ flexGrow: 1 }} />
          {updates}
          {socket && (
            <Dictation
              key={snap.sessionId || sessionId}
              socket={socket}
              onError={setError}
              waveform={waveform}
              onStatus={setDictating}
              onText={(spoken) => {
                const append = (cur: string) =>
                  cur && !/\s$/.test(cur) ? cur + ' ' + spoken : cur + spoken;
                setText(append);
                setPendingVoice({
                  text: append(text),
                  files,
                  session: snap.sessionId || sessionId,
                  computer: computerId,
                });
                setMenuOpen(false);
              }}
            />
          )}
          <div className="turn-actions">
            <WorkingIndicator snap={snap} />
            {running && (
              <Button
                data-id="composer-stop"
                aria-label={stopping === 'waiting' ? 'Stopping turn' : 'Stop'}
                disabled={stopping === 'waiting'}
                variant="ghost"
                style={{
                  flexShrink: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  padding: 0,
                  width: 40,
                  height: 40,
                  borderRadius: 7,
                  border: `1px solid ${v('line')}`,
                }}
                onClick={stop}
              >
                <svg
                  aria-hidden="true"
                  width="14"
                  height="14"
                  viewBox="0 0 14 14"
                  style={{ display: 'block' }}
                >
                  <rect
                    x="1"
                    y="1"
                    width="12"
                    height="12"
                    rx="2"
                    fill="currentColor"
                  />
                </svg>
              </Button>
            )}
          </div>
          <Button
            data-id="composer-send"
            aria-label="Send"
            variant="primary"
            disabled={
              starting ||
              !!dictating ||
              draft.blocked ||
              (!files.length && text.trim() === '')
            }
            style={{
              flexShrink: 0,
              width: 40,
              height: 40,
              borderRadius: 7,
              background: v('accent'),
              color: v('accentText'),
              padding: 0,
            }}
            onClick={send}
          >
            <SendIcon />
          </Button>
        </div>
      </div>
    </div>
  );
}
