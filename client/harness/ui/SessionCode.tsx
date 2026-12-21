import React from 'react';
import { Button, Pressable } from 'ugly-app/client';
import { repoName } from '../../../shared/harness/paths';
import { useRouter } from '../../router';
import { CodeView } from './CodeView';
import { CodeTree } from './CodeTree';
import { CommitModal, commitPaths } from './ChangesView';
import { aiCountFor } from './changesAnchor';
import { localChangesSource } from './sources';
import { GlassTabs } from './GlassTabs';
import { MONO, v } from './theme';
import { reviewQuery, type SessionReposInfo } from '../index/indexClient';
import { RevisionSource, revisionSource } from './RevisionSource';
import { message, useCodeReview, type Revision } from './useCodeReview';
import { sourceChanges, type FilePatch, reviewedCommit } from './sourceChanges';

const item: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  textAlign: 'left',
  width: '100%',
  padding: '8px 10px',
  borderRadius: 9,
  gap: 8,
  boxSizing: 'border-box',
  color: v('text'),
};
function Picker({
  id,
  value,
  items,
  onChange,
  placeholder,
}: {
  id: string;
  value: string;
  items: { value: string; text: string }[];
  onChange: (s: string) => void;
  placeholder?: string;
}): React.ReactElement {
  const [expanded, setExpanded] = React.useState(false);
  const current = items.find((i) => i.value === value);
  return (
    <div
      style={{
        background: v('surface'),
        border: '1px solid ' + v('line'),
        borderRadius: 9,
        marginBottom: 4,
      }}
    >
      <Pressable
        data-id={id}
        aria-label={placeholder ?? 'Choose worktree for ' + value}
        aria-expanded={expanded}
        style={{ ...item, padding: '6px 10px' }}
        onPress={() => {
          setExpanded((x) => !x);
        }}
      >
        <span className="fill">{current?.text ?? placeholder}</span>
        <span>{expanded ? '▴' : '▾'}</span>
      </Pressable>
      {expanded && (
        <div style={{ maxHeight: 220, overflow: 'auto' }}>
          {items.map((i) => (
            <Pressable
              key={i.value}
              data-id={'choose-' + i.value}
              aria-label={i.value}
              aria-pressed={i.value === value}
              style={item}
              onPress={() => {
                setExpanded(false);
                onChange(i.value);
              }}
            >
              <div className="fill">
                {i.text}
                <div className="minor">{i.value}</div>
              </div>
            </Pressable>
          ))}
        </div>
      )}
    </div>
  );
}
const style = `
.session-code{display:flex;flex:1;min-height:0;background:var(--h-surface);border-top:1px solid var(--h-line);font-size:13px}
.session-code .rail{width:clamp(268px,27%,340px);overflow:auto;background:var(--h-bg);border-right:1px solid var(--h-line)}
.session-code .pane{display:flex;flex-direction:column;min-width:0;min-height:0;flex:1}
.session-code .lineup{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.session-code .toolbar{padding:10px 14px;border-bottom:1px solid var(--h-line)}
.session-code .history{background:var(--h-surface);padding:10px;max-height:45%;overflow:auto;border-bottom:1px solid var(--h-line)}
.session-code .minor{font-size:12px;color:var(--h-muted);overflow-wrap:anywhere}
.session-code .fill{flex:1;min-width:0;overflow-wrap:anywhere}
.session-code [role=button]:hover{background:var(--h-raised)}
.session-code [role=button][aria-pressed=true]{background:var(--h-accentSoft);color:var(--h-accent)!important;box-shadow:inset 3px 0 var(--h-accent)}
.session-code .project{padding:10px;border-bottom:1px solid var(--h-line)}
.session-code .empty{padding:18px;color:var(--h-muted)}
.session-code .patch{overflow:auto;white-space:pre;font:12.5px/1.7 ui-monospace,monospace;flex:1}
.session-code .patch>div{padding:0 14px;min-width:max-content;min-height:1.7em}
`;

type Props = React.ComponentProps<typeof CodeView> & {
  sessionId: string;
  repos: SessionReposInfo | null;
  written: string[];
  running: boolean;
  refresh: number;
  onRefresh: () => void;
};
interface Pick {
  root: string;
  path: string;
}
export function SessionCode(props: Props): React.ReactElement {
  const { cwd, active, sessionId, compact, openAt } = props;
  const router = useRouter();
  const model = useCodeReview(
    cwd,
    sessionId,
    props.repos,
    props.written,
    active,
    props.refresh,
  );
  const { revision, lists, history, full } = model;
  const [pick, setPick] = React.useState<Pick | null>(null);
  const [all, setAll] = React.useState(false);
  const [raw, setRaw] = React.useState(false);
  const [dirty, setDirty] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  const [browse, setBrowse] = React.useState(true);
  const [jump, setJump] = React.useState({ index: 0, nonce: 0, line: 0 });
  const [only, setOnly] = React.useState<string[]>([]);

  const historical = React.useMemo(
    () => (revision ? revisionSource(revision) : undefined),
    [revision],
  );
  const first = lists.find((l) => l.files.length > 0);
  // Pin the automatically opened file too. A refresh must not change the
  // document beneath a live editor when the first entry in git status changes.
  React.useEffect(() => {
    if (!pick && first)
      setPick({ root: first.root, path: first.files[0].file.path });
  }, [pick, first]);
  const chosen = pick;
  const abs = chosen ? chosen.root + '/' + chosen.path : '';
  const actual = abs;
  const list = lists.find((l) => l.root === chosen?.root);
  const patch = list?.files.find((p) => p.file.path === chosen?.path);
  const marks = React.useMemo(() => sourceChanges(patch?.file), [patch]);
  const deleted = !dirty && patch?.file.status === 'deleted';
  React.useEffect(() => {
    if (!dirty) setNotice('');
  }, [dirty]);
  const guard = () => {
    if (dirty) {
      setNotice('Save your edits before switching files or revisions.');
      return false;
    }
    setNotice('');
    return true;
  };
  const reset = (next: Pick | null, line = 0) => {
    setPick(next);

    setJump((j) => ({ index: 0, nonce: j.nonce + 1, line }));
  };
  const open = (root: string, path: string) => {
    if (!guard()) return;
    reset({ root, path });
    setBrowse(false);
  };
  const changeRevision = (next: Revision | null) => {
    if (!guard()) return;
    setOnly([]);
    model.setRevision(next);
    reset(null);
    setAll(false);
    setRaw(false);
    setBrowse(true);
  };
  const seenNonce = React.useRef<number | undefined>(undefined);
  React.useEffect(() => {
    if (
      !active ||
      !openAt ||
      openAt.nonce === seenNonce.current ||
      !model.projects ||
      dirty
    )
      return;
    seenNonce.current = openAt.nonce;
    const project = model.selected.find((p) =>
      p.trees.some((t) => openAt.path.startsWith(t.root + '/')),
    );
    const root =
      project?.trees.find((t) => openAt.path.startsWith(t.root + '/'))?.root ??
      cwd;
    if (project) model.choose(project.root, root);
    model.setRevision(null);
    setRaw(false);
    setBrowse(false);
    reset({ root, path: openAt.path.slice(root.length + 1) }, openAt.line);
  }, [active, openAt, model.projects, dirty]);
  const showCommit = (root: string, checked: FilePatch[]) => {
    const paths = commitPaths(checked.map((f) => f.file));
    const source = localChangesSource(sessionId, cwd);
    if (!guard() || props.running) return;
    const popup = router.openPopup(
      <CommitModal
        source={reviewedCommit(source, checked)}
        paths={paths}
        cwd={root}
        aiCount={aiCountFor(paths, root, props.ai?.scan ?? null)}
        onClose={() => {
          popup.hide();
        }}
        onDone={(output) => {
          popup.hide();
          setOnly([]);
          model.clearPatches();
          reset(null);
          // HEAD may already have moved if another process committed too.
          const prefix = /^\[[^\]\n]*?\b([0-9a-f]{4,64})\] /m.exec(output)?.[1];
          void reviewQuery({ kind: 'log', cwd: root, skip: 0 })
            .then((r) => {
              const row = r.commits.find(
                (c) => prefix !== undefined && c.sha.startsWith(prefix),
              );
              if (row)
                model.remember({
                  ...row,
                  root: model.selected.find((p) => p.at === root)?.root ?? root,
                });
            })
            .catch((e: unknown) => {
              setNotice(message(e));
            })
            .finally(props.onRefresh);
        }}
      />,
      { mode: 'transient' },
    );
  };
  if (model.projects === null && !model.error)
    return <div style={{ padding: 18 }}>Finding session files…</div>;
  if (!model.projects?.length)
    return (
      <>
        <div style={{ color: v('muted'), padding: 6 }}>{model.error}</div>
        <CodeView {...props} />
      </>
    );
  const same = (r: Revision) =>
    revision?.sha === r.sha && revision.root === r.root;
  const pending = lists.reduce((n, l) => n + l.files.length, 0);
  const assigned = model.selected.filter((p) =>
    revision ? p.root === revision.root : p.relevant,
  );
  const other = model.selected.filter((p) => !assigned.includes(p));
  const rail = (
    <div
      className="rail"
      data-id="code-files"
      style={compact ? { width: '100%' } : undefined}
    >
      <div className="history">
        <div className="lineup">
          <strong className="fill">
            {full ? 'Full history' : 'Session commits'}
          </strong>
          <Pressable
            style={{ color: v('accent'), fontSize: 12.5, padding: 6 }}
            data-id="history-toggle"
            aria-label={full ? 'Session only' : 'Full history'}
            onPress={() => {
              if (!guard()) return;
              if (full && revision) changeRevision(null);
              model.setFull(!full);
            }}
          >
            {full ? 'Session only' : 'Full history'}
          </Pressable>
        </div>
        <Pressable
          data-id="uncommitted"
          aria-label="Uncommitted changes"
          aria-pressed={!revision}
          style={item}
          onPress={() => {
            changeRevision(null);
          }}
        >
          <span>◌</span>
          <span className="fill">Uncommitted changes</span>
          {!revision && !model.loading && pending}
        </Pressable>
        {history.map((row) => (
          <Pressable
            key={row.root + row.sha}
            data-id={'commit-' + row.sha}
            aria-label={row.subject}
            aria-pressed={same(row)}
            style={item}
            onPress={() => {
              changeRevision(same(row) ? null : row);
            }}
          >
            <span>⑂</span>
            <div className="fill">
              {row.subject}
              <div className="minor">
                {repoName(row.root)} · {row.sha.slice(0, 7)} ·{' '}
                {new Date(row.date).toLocaleDateString()}
              </div>
            </div>
          </Pressable>
        ))}
        {!history.length && (
          <div className="minor" style={{ padding: 8 }}>
            {full
              ? 'No commits found.'
              : 'No commits recorded in this session.'}
          </div>
        )}
        {full && model.more && (
          <Button
            data-id="history-more"
            variant="ghost"
            onClick={model.loadMore}
          >
            Load older commits
          </Button>
        )}
      </div>
      <div className="toolbar">
        <GlassTabs
          data-id="code-files-scope"
          idPrefix="code-scope-"
          ariaLabel="Files"
          height={34}
          tabs={[
            { key: 'changed', label: 'Changed' },
            { key: 'all', label: 'All files' },
          ]}
          selected={all ? 'all' : 'changed'}
          onSelect={(k) => {
            setAll(k === 'all');
          }}
        />
      </div>
      {assigned.map((p) => {
        const root = revision ? p.root : p.at;
        const result = lists.find((l) => l.root === root);
        const rows = result?.files ?? [];
        const checked = rows.filter((f) =>
          only.includes(root + '/' + f.file.path),
        );
        return (
          <div key={p.root} className="project">
            <div className="lineup">
              <strong className="fill">{repoName(p.root)}</strong>
              {!revision && !all && checked.length > 0 && (
                <Button
                  data-id={'commit-open-' + p.root}
                  disabled={
                    props.running || dirty || model.loading || result?.truncated
                  }
                  onClick={() => {
                    showCommit(root, checked);
                  }}
                >
                  Commit {checked.length}…
                </Button>
              )}
            </div>
            {revision ? (
              <div className="minor">
                {revision.sha.slice(0, 7)} · Read only
              </div>
            ) : (
              <div data-id={'worktree-' + p.root} style={{ margin: '6px 0' }}>
                <Picker
                  id={'worktree-picker-' + p.root}
                  items={p.trees.map((t) => ({
                    value: t.root,
                    text: t.label + (t.root === p.active ? ' · Session' : ''),
                  }))}
                  value={root}
                  onChange={(at) => {
                    if (!guard()) return;
                    setOnly([]);
                    model.choose(p.root, at);
                    reset(null);
                    setRaw(false);
                  }}
                />
                <div className="minor">{root}</div>
              </div>
            )}
            {result?.error && <div className="minor">{result.error}</div>}
            {result?.truncated && (
              <div className="minor">Diff incomplete (2 MB limit).</div>
            )}
            {all ? (
              <CodeTree
                key={root}
                root={root}
                selected={actual}
                files={historical}
                onPick={(path) => {
                  open(root, path.slice(root.length + 1));
                }}
              />
            ) : (
              <>
                {!model.loading && !rows.length && !result?.error && (
                  <div className="minor">No changes</div>
                )}
                {rows.map(({ file }) => {
                  const path = root + '/' + file.path;
                  const selected = only.includes(path);
                  return (
                    <div key={path} className="lineup">
                      {!revision && (
                        <Pressable
                          data-id={'include-' + path}
                          aria-label={'Include ' + file.path + ' in commit'}
                          aria-pressed={selected}
                          style={{
                            color: v('accent'),
                            fontSize: 18,
                            padding: 6,
                          }}
                          onPress={() => {
                            setOnly((prev) =>
                              selected
                                ? prev.filter((x) => x !== path)
                                : [...prev, path],
                            );
                          }}
                        >
                          {selected ? '☑' : '☐'}
                        </Pressable>
                      )}
                      <div className="fill">
                        <Pressable
                          data-id={'code-file-' + path}
                          aria-label={'Open ' + file.path}
                          aria-pressed={actual === path}
                          style={item}
                          onPress={() => {
                            open(root, file.path);
                          }}
                        >
                          <div className="fill">
                            <div>{repoName(file.path)}</div>
                            <div className="minor">
                              {file.path.includes('/')
                                ? file.path.slice(0, file.path.lastIndexOf('/'))
                                : ''}
                            </div>
                          </div>
                          <span
                            style={{
                              color: v(
                                file.status === 'deleted'
                                  ? 'del'
                                  : file.status === 'added'
                                    ? 'ok'
                                    : 'muted',
                              ),
                            }}
                          >
                            {file.status[0].toUpperCase()}
                          </span>
                        </Pressable>
                      </div>
                    </div>
                  );
                })}
              </>
            )}
          </div>
        );
      })}
      {!revision && other.length > 0 && (
        <div className="project">
          <Picker
            id="other-repos"
            placeholder="Browse another repo…"
            value=""
            items={[
              ...other.map((p) => ({ text: repoName(p.root), value: p.root })),
            ]}
            onChange={(root) => {
              if (!root || !guard()) return;

              model.choose(root, root);
              setAll(true);
            }}
          />
        </div>
      )}
      {!revision && !all && pending > 0 && (
        <div className="minor toolbar">
          {props.running
            ? 'Commit when the agent finishes.'
            : 'Check files to commit together in one repository.'}
        </div>
      )}
    </div>
  );
  const index = jump.index < marks.jumps.length ? jump.index : 0;
  const move = (direction: number) => {
    const next = (index + direction + marks.jumps.length) % marks.jumps.length;
    setJump((j) => ({ index: next, nonce: j.nonce + 1, line: 0 }));
  };
  const line = jump.line || marks.jumps[index] || 1;
  const gitView = raw || deleted;
  const ready = chosen && (!revision || chosen.root === revision.root);
  return (
    <div className="session-code" data-id="session-code">
      <style>{style}</style>
      {(!compact || browse) && rail}
      <div
        className="pane"
        style={compact && browse ? { display: 'none' } : undefined}
      >
        <div className="lineup toolbar">
          {compact && (
            <Button
              variant="ghost"
              data-id="code-files-toggle"
              onClick={() => {
                if (!guard()) return;
                setBrowse(true);
              }}
            >
              Files
            </Button>
          )}
          <div className="fill">
            <strong>
              {revision ? revision.subject : 'Uncommitted changes'}
            </strong>
            <div className="minor">
              {revision
                ? repoName(revision.root) +
                  ' · ' +
                  revision.sha.slice(0, 7) +
                  ' · Read only'
                : chosen?.root}
            </div>
          </div>
          {revision ? (
            <Button
              data-id="back-to-pending"
              variant="ghost"
              onClick={() => {
                changeRevision(null);
              }}
            >
              Back to uncommitted
            </Button>
          ) : (
            <Button
              data-id="code-refresh"
              variant="ghost"
              onClick={props.onRefresh}
            >
              Refresh
            </Button>
          )}
        </div>
        {(model.error || notice || model.loading) && (
          <div className="toolbar minor">
            {model.error || notice || 'Reading changes…'}
          </div>
        )}
        {ready ? (
          <>
            <div className="lineup toolbar">
              <span className="fill" style={{ fontFamily: MONO, fontSize: 12 }}>
                {revision || gitView
                  ? chosen.path
                  : patch?.file.status === 'added'
                    ? 'New file'
                    : patch
                      ? 'Modified'
                      : 'Unchanged'}
              </span>
              {marks.jumps.length > 0 && !gitView && (
                <>
                  <Button
                    data-id="previous-change"
                    aria-label="Previous change"
                    variant="ghost"
                    onClick={() => {
                      move(-1);
                    }}
                  >
                    ↑
                  </Button>
                  {index + 1} of {marks.jumps.length}
                  <Button
                    data-id="next-change"
                    aria-label="Next change"
                    variant="ghost"
                    onClick={() => {
                      move(1);
                    }}
                  >
                    ↓
                  </Button>
                </>
              )}
              {deleted ? (
                <span>Deleted</span>
              ) : (
                <div style={{ width: 184 }}>
                  <GlassTabs
                    data-id="code-format"
                    idPrefix="format-"
                    ariaLabel="File display"
                    height={32}
                    tabs={[
                      { key: 'source', label: 'Source' },
                      { key: 'git', label: 'Git diff' },
                    ]}
                    selected={raw ? 'git' : 'source'}
                    onSelect={(k) => {
                      if (k === 'git' && !guard()) return;
                      setRaw(k === 'git');
                    }}
                  />
                </div>
              )}
            </div>
            {gitView && (
              <div
                className="patch"
                data-id="git-patch"
                key={abs + (revision?.sha ?? '')}
              >
                {(patch?.raw ?? 'No changes for this file.')
                  .split('\n')
                  .map((l, k) => (
                    <div
                      key={k}
                      style={{
                        background: l.startsWith('+')
                          ? 'color-mix(in srgb,var(--h-ok) 12%,transparent)'
                          : l.startsWith('-')
                            ? 'color-mix(in srgb,var(--h-del) 11%,transparent)'
                            : l.startsWith('@@')
                              ? v('accentSoft')
                              : undefined,
                      }}
                    >
                      {l}
                    </div>
                  ))}
              </div>
            )}
            {!deleted && (
              <div
                className="pane"
                style={raw ? { display: 'none' } : undefined}
              >
                {revision ? (
                  <RevisionSource
                    key={revision.sha + abs}
                    revision={revision}
                    path={abs}
                    changes={marks}
                    line={line}
                    nonce={jump.nonce}
                  />
                ) : (
                  <CodeView
                    {...props}
                    key={chosen.root}
                    compact={false}
                    active={active && !raw}
                    cwd={chosen.root}
                    openAt={{ path: abs, line, nonce: jump.nonce }}
                    review={{
                      changes: marks,
                      path: abs,
                      onDirty: setDirty,
                      onSave: props.onRefresh,
                      onNavigate: (path) => {
                        if (path.startsWith(chosen.root + '/') && path !== abs)
                          setPick({
                            root: chosen.root,
                            path: path.slice(chosen.root.length + 1),
                          });
                      },
                    }}
                  />
                )}
              </div>
            )}
            {patch && (
              <div className="toolbar lineup">
                <span style={{ color: v('ok') }}>+{patch.file.added}</span>
                <span style={{ color: v('del') }}>−{patch.file.removed}</span>
                {!gitView && patch.file.removed > 0 && (
                  <Button
                    variant="ghost"
                    data-id="show-removed"
                    onClick={() => {
                      if (guard()) setRaw(true);
                    }}
                  >
                    Show removed lines
                  </Button>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="empty">
            {model.loading
              ? 'Loading files…'
              : pending
                ? 'Choose a file.'
                : 'No changes to show. Select a commit or browse All files.'}
          </div>
        )}
      </div>
    </div>
  );
}
