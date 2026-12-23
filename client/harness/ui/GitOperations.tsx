import React from 'react';
import { Button, Input, Pressable } from 'ugly-app/client';
import { CheckSquare, Square } from 'lucide-react';
import type { GitOperation } from '../../../shared/harness/gitOperations';
import type { GitResult } from '../../../shared/harness/gitWorkspace';
import { useRouter } from '../../router';
import { CommitModal } from './ChangesView';
import { MenuItem } from './AnchoredMenu';
import { v } from './theme';

const row: React.CSSProperties = {
  display: 'flex',
  gap: 8,
  alignItems: 'center',
  flexWrap: 'wrap',
};
export function GitOperations({
  path,
  info,
  tab,
  run,
  busy,
}: {
  path: string;
  info: GitResult;
  tab: string;
  run: (q: GitOperation) => Promise<string | undefined>;
  busy: boolean;
}) {
  const router = useRouter();
  const [target, setTarget] = React.useState('');
  const [checked, select] = React.useState<string[]>([]);
  const [pending, confirm] = React.useState<{
    request: GitOperation;
    label: string;
  }>();
  const { branch, head } = info;
  const remote = info.selectedRemote ?? info.remote;
  if (!branch || !head) return null;
  const base = { op: 'operate', path, branch, head } as const;
  const files = info.paths ?? [];
  const selected = checked.filter((file) => files.includes(file));
  function commit() {
    const popup = router.openPopup(
      <CommitModal
        cwd={path}
        paths={selected}
        aiCount={0}
        source={{
          commit: async (_: string, paths: string[], message: string) => {
            const error = await run({
              ...base,
              operation: 'commit',
              paths,
              message,
            });
            return { ok: !error, out: error ?? '' };
          },
        }}
        onClose={() => {
          popup.hide();
        }}
        onDone={() => {
          popup.hide();
          select([]);
        }}
      />,
      { mode: 'transient' },
    );
  }
  const button = (
    operation: GitOperation['operation'],
    label: string,
    text: string,
    disabled = false,
  ) => (
    <Button
      data-id={'git-operation-' + operation}
      variant="secondary"
      disabled={disabled || busy}
      onClick={() => {
        confirm({
          label: text,
          request: {
            ...base,
            operation,
            remote,
            target: target.trim() || undefined,
          },
        });
      }}
    >
      {label}
    </Button>
  );
  if (pending)
    return (
      <div style={row}>
        <span>{pending.label}</span>
        <Button
          data-id="git-operation-cancel"
          variant="ghost"
          onClick={() => {
            confirm(undefined);
          }}
        >
          Cancel
        </Button>
        <Button
          data-id="git-operation-confirm"
          disabled={busy}
          onClick={() => {
            confirm(undefined);
            void run(pending.request);
          }}
        >
          Confirm
        </Button>
      </div>
    );
  if (tab === 'Overview' && remote)
    return (
      <div style={row}>
        {button('fetch', 'Fetch', 'Fetch from ' + remote + '?')}
        {button(
          'pull',
          'Pull',
          'Fast-forward ' + branch + ' from ' + remote + '/' + branch + '?',
          !!info.status,
        )}
        {button(
          'push',
          'Push',
          'Push ' + head.slice(0, 10) + ' to ' + remote + '/' + branch + '?',
        )}
      </div>
    );
  if (tab === 'Branches')
    return (
      <div style={row}>
        <div style={{ width: '100%', maxHeight: 160, overflowY: 'auto' }}>
          {info.branches
            ?.split('\n')
            .filter(Boolean)
            .map((line) => {
              const name = line.replace(/^[+* ]? /, '').trim();
              const local =
                !name.startsWith('remotes/') && !line.startsWith('+');
              return (
                <MenuItem
                  key={line}
                  data-id={'git-local-' + name}
                  label={name}
                  trailing={name === branch ? '✓' : null}
                  disabled={!local || !!info.status || name === branch}
                  onPress={() => {
                    setTarget(name);
                  }}
                />
              );
            })}
        </div>
        {info.status ? (
          <span>Commit changes before switching branches.</span>
        ) : (
          <>
            <Input
              data-id="git-target"
              label="Local branch"
              placeholder="e.g. feature/new-header"
              value={target}
              onChange={setTarget}
            />
            {button(
              'switch',
              'Switch',
              'Switch from ' + branch + ' to ' + target + '?',
              !target.trim(),
            )}
            {button(
              'create',
              'Create branch',
              'Create and switch to ' + target + ' from ' + branch + '?',
              !target.trim(),
            )}
          </>
        )}
      </div>
    );
  if (tab === 'Changes' && files.length)
    return (
      <div>
        <div style={row}>
          <strong>Commit whole files</strong>
          <Button
            data-id="git-select-commit"
            disabled={!selected.length || busy}
            onClick={commit}
          >
            Commit selected ({selected.length})
          </Button>
        </div>
        <div style={{ maxHeight: 150, overflowY: 'auto' }}>
          {files.map((file, i) => {
            const active = checked.includes(file);
            return (
              <Pressable
                key={file}
                data-id={`git-commit-path-${i}`}
                aria-label={'Include ' + file}
                aria-pressed={active}
                style={{
                  ...row,
                  padding: '6px 0',
                  fontSize: 13,
                  color: active ? v('accent') : v('text'),
                }}
                onPress={() => {
                  select(
                    active
                      ? checked.filter((p) => p !== file)
                      : [...checked, file],
                  );
                }}
              >
                {active ? <CheckSquare size={15} /> : <Square size={15} />}
                {file}
              </Pressable>
            );
          })}
        </div>
      </div>
    );
  return null;
}
