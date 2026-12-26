import React from 'react';
import { Button, useSafeAreaInsets } from 'ugly-app/client';
import {
  presentationOf,
  safeLocation,
  type Presentation,
} from '../../../shared/harness/presentation';
import { resolveInCwd } from '../../../shared/harness/paths';
import { sourceLocation } from '../../../shared/harness/preview';
import type { ProxySnapshot } from '../../../shared/harness/types';
import {
  PresentationContext,
  ViewingContext,
  type Viewing,
} from './presentationContext';
import { RemoteFileContext, useOpenFilePopup } from './FileLink';
import { PresentationFile } from './PresentationFile';
import { ImageHost } from './GeneratedImage';
import './Presentation.css';

interface Active {
  id: string;
  data: Presentation;
  step: number;
  loc: number;
  manual: boolean;
}
interface Props {
  snap: ProxySnapshot;
  children: React.ReactNode;
  remote?: {
    computerId: string;
    sessionId: string;
    open: (path: string, hash?: string) => void;
    resolve: boolean;
  };
}
export function PresentationHost({ snap, children, remote }: Props) {
  const { keyboard } = useSafeAreaInsets();
  const [revision, bump] = React.useReducer((n: number) => n + 1, 0);
  const [active, set] = React.useState<Active | null>(null);
  const [wide, expand] = React.useState(false);
  const [view, setView] = React.useState<Viewing | null>(null);
  const [detached, detach] = React.useState(false);
  const held = React.useRef(false);
  const root = React.useRef<HTMLDivElement>(null);
  const request = React.useRef(0);
  const [notice, note] = React.useState('');
  const positions = React.useRef(new Map<string, { x: number; y: number }>());
  const [hidden, hide] = React.useState(new Set<string>());
  const change = React.useCallback((next: Active | null, manual = true) => {
    request.current++;
    note('');
    held.current = manual;
    bump();
    setView(null);
    detach(false);
    set(next);
    if (!next) expand(false);
  }, []);
  const open = React.useCallback(
    (id: string, data: Presentation, step: number) => {
      change({ id, data, step, loc: 0, manual: false });
    },
    [change],
  );
  // On attach seed the cursor without reopening previous presentations. New
  // completions (including replacements of running items) are the only auto-open.
  React.useEffect(() => {
    held.current = false;
  }, [snap.turn]);
  const seen = React.useRef<Set<string> | null>(null);
  React.useEffect(() => {
    const known = seen.current;
    const ids = known ?? new Set<string>();
    for (const item of snap.items) {
      if (
        item.kind !== 'tool' ||
        item.status !== 'done' ||
        !item.name.startsWith('mcp__ugly_files__') ||
        ids.has(item.id)
      )
        continue;
      ids.add(item.id);
      if (!known || held.current || item.turn < snap.turn) continue;
      const data = presentationOf(item);
      if (data)
        change({ id: item.id, data, step: 0, loc: 0, manual: false }, false);
    }
    seen.current = ids;
  }, [snap.items, snap.turn, change]);
  const cwd = snap.cwd;

  const openFile = React.useCallback(
    (raw: string, hash: string) => {
      const { path, line } = sourceLocation(raw);
      const target = resolveInCwd(path, cwd);
      const go = (file: string) => {
        const ref = /^#L(\d+)(?:C\d+)?(?:-L?(\d+))?$/i.exec(
          hash || raw.slice(path.length),
        );
        const start = line ?? (ref ? Number(ref[1]) : undefined);
        const loc = {
          file,
          ...(start
            ? {
                startLine: start,
                endLine: Number(ref?.[2] ?? start),
                type: 'source' as const,
              }
            : hash
              ? { fragment: hash }
              : {}),
        };
        const title = file.split('/').pop() ?? file;
        change({
          id: 'link:' + file,
          step: 0,
          loc: 0,
          manual: true,
          data: {
            title,
            tour: false,
            steps: [{ title, locations: [loc], explanation: '' }],
          },
        });
      };
      if (remote?.resolve && safeLocation({ file: target }, cwd)) {
        const id = ++request.current;
        held.current = true;
        note('Opening file…');
        void import('../remote/remoteClient')
          .then(async ({ pageRelay }) => {
            const { z } = await import('zod');
            const resolved = await pageRelay().call(
              remote.computerId,
              'resolveChatFile',
              { sessionId: remote.sessionId, payload: { path: target } },
              z.object({ path: z.string() }),
            );
            if (id === request.current) go(resolved.path);
          })
          .catch((e: unknown) => {
            if (id === request.current)
              note(e instanceof Error ? e.message : String(e));
          });
      } else go(target);
    },
    [cwd, remote, change],
  );
  const onRemote = remote
    ? (p: string, h = '') => {
        openFile(p, h);
      }
    : null;
  const step = active?.data.steps[active.step];
  const loc = step?.locations[active?.loc ?? 0];
  const popup = useOpenFilePopup(cwd, loc?.fragment);
  const path = loc ? resolveInCwd(loc.file, cwd) : '';
  const id = active ? active.id + ':' + String(active.step) : '';
  const tour = active?.data.tour;
  const drag = React.useRef<{
    start: number;
    size: number;
    vertical: boolean;
  } | null>(null);
  const resize = (size: number, vertical: boolean) => {
    const el = root.current;
    if (!el) return;
    const total = vertical ? el.clientHeight : el.clientWidth;
    el.style.setProperty(
      vertical ? '--view-h' : '--view-w',
      String(
        Math.max(
          vertical ? 180 : 320,
          Math.min(total - (vertical ? 180 : 290), size),
        ),
      ) + 'px',
    );
  };
  const toggle = () => {
    expand((v) => !v);
  };
  const close = () => {
    change(null);
  };
  const context = React.useMemo(
    () => ({ open, openFile, active: active?.id, step: active?.step ?? 0 }),
    [open, openFile, active],
  );
  const [vertical, stack] = React.useState(false);
  React.useLayoutEffect(() => {
    const el = root.current!;
    const observer = new ResizeObserver(() => {
      stack(el.clientWidth < 760);
    });
    stack(el.clientWidth < 760);
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, []);
  return (
    <PresentationContext.Provider value={context}>
      <div
        ref={root}
        className={
          'uc-presentation' +
          (vertical ? ' stacked' : '') +
          (wide ? ' full' : keyboard.showing ? ' typing' : '')
        }
        data-id="presentation-host"
      >
        <div className="uc-conversation" hidden={wide}>
          <RemoteFileContext.Provider value={onRemote}>
            <ViewingContext.Provider
              value={{
                view: detached ? null : view,
                detach: () => {
                  detach(true);
                },
                sent: () => {
                  detach(false);
                },
              }}
            >
              {notice && <div role="status">{notice}</div>}
              {children}
            </ViewingContext.Provider>
          </RemoteFileContext.Provider>
        </div>
        {active && step && loc && (
          <div
            className="uc-viewer"
            data-id="file-viewer"
            onPointerDownCapture={() => {
              held.current = true;
            }}
            onWheelCapture={() => {
              held.current = true;
            }}
          >
            <div
              className="uc-divider"
              role="separator"
              data-id="file-divider"
              aria-label="Resize viewer"
              aria-orientation={vertical ? 'horizontal' : 'vertical'}
              tabIndex={0}
              title="Drag to resize · Double-click to expand or restore"
              onDoubleClick={toggle}
              onPointerDown={(e) => {
                if (wide || e.button !== 0) return;
                const el = e.currentTarget.parentElement!;
                drag.current = {
                  vertical,
                  start: vertical ? e.clientY : e.clientX,
                  size: vertical ? el.clientHeight : el.clientWidth,
                };
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                const d = drag.current;
                if (d) {
                  const delta = d.vertical
                    ? e.clientY - d.start
                    : d.start - e.clientX;
                  if (Math.abs(delta) > 2) resize(d.size + delta, d.vertical);
                }
              }}
              onLostPointerCapture={() => {
                drag.current = null;
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  toggle();
                  return;
                }
                const el = e.currentTarget.parentElement!;
                const sign = (
                  vertical
                    ? ['ArrowUp', 'ArrowDown']
                    : ['ArrowRight', 'ArrowLeft']
                ).indexOf(e.key);
                if (sign >= 0) {
                  e.preventDefault();
                  resize(
                    (vertical ? el.clientHeight : el.clientWidth) +
                      (sign ? 24 : -24),
                    vertical,
                  );
                }
              }}
            />
            {tour && (
              <div className="uc-wizard">
                <div className="uc-bar">
                  <div className="uc-grow">
                    <small>
                      Step {active.step + 1} of {active.data.steps.length}
                    </small>
                    <strong>{step.title}</strong>
                  </div>
                  <Button
                    variant="ghost"
                    data-id="view-prev"
                    disabled={active.step === 0}
                    onClick={() => {
                      open(active.id, active.data, active.step - 1);
                    }}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="primary"
                    data-id="view-next"
                    disabled={active.step === active.data.steps.length - 1}
                    onClick={() => {
                      open(active.id, active.data, active.step + 1);
                    }}
                  >
                    Next
                  </Button>
                </div>
                {step.locations.length > 1 && (
                  <div className="uc-refs">
                    {step.locations.map((l, i) => (
                      <Button
                        key={i}
                        variant="ghost"
                        data-id={'view-reference-' + String(i)}
                        aria-pressed={active.loc === i}
                        onClick={() => {
                          if (i !== active.loc) change({ ...active, loc: i });
                        }}
                      >
                        {l.file.split('/').pop()}
                        {l.startLine ? ' · ' + String(l.startLine) : ''}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div
              className="uc-bar"
              onDoubleClick={(e) => {
                if (e.target instanceof Element && !e.target.closest('button'))
                  toggle();
              }}
            >
              <span className="uc-grow" title={path}>
                {path.split('/').pop()}
              </span>
              {tour && hidden.has(id) && (
                <Button
                  variant="ghost"
                  data-id="view-restore"
                  onClick={() => {
                    hide((old) => {
                      const next = new Set(old);
                      next.delete(id);
                      return next;
                    });
                  }}
                >
                  Explain
                </Button>
              )}
              {(active.manual || safeLocation(loc, cwd)) && (
                <Button
                  variant="ghost"
                  data-id="view-open"
                  onClick={() => {
                    if (remote) remote.open(path, loc.fragment);
                    else popup(path);
                  }}
                >
                  {remote ? 'Open' : 'Editor'}
                </Button>
              )}
              <Button
                variant="ghost"
                data-id="view-full"
                aria-label={wide ? 'Restore split' : 'Expand viewer'}
                onClick={toggle}
              >
                {wide ? '↙' : '↗'}
              </Button>
              <Button
                variant="ghost"
                data-id="view-close"
                aria-label="Close viewer"
                onClick={close}
              >
                ×
              </Button>
            </div>
            <RemoteFileContext.Provider value={onRemote}>
              <ImageHost.Provider value={remote ?? null}>
                <PresentationFile
                  key={
                    String(revision) +
                    id +
                    ':' +
                    String(active.loc) +
                    ':' +
                    path
                  }
                  cwd={cwd}
                  path={path}
                  loc={loc}
                  manual={active.manual}
                  computer={remote?.computerId}
                  session={remote?.sessionId ?? snap.sessionId}
                  report={setView}
                  identifier={active.id}
                  reference={active.loc + 1}
                  step={tour ? active.step + 1 : 0}
                  title={step.title}
                  explanation={hidden.has(id) ? '' : step.explanation}
                  position={positions.current.get(
                    id + '-' + String(active.loc),
                  )}
                  remember={(point) =>
                    positions.current.set(id + '-' + String(active.loc), point)
                  }
                  dismiss={() => {
                    positions.current.delete(id + '-' + String(active.loc));
                    hide((old) => new Set(old).add(id));
                  }}
                />
              </ImageHost.Provider>
            </RemoteFileContext.Provider>
          </div>
        )}
      </div>
    </PresentationContext.Provider>
  );
}
