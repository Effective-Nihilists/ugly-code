import React from 'react';
import { Button, Input } from 'ugly-app/client';
import {
  SettingsRequest,
  type SettingRow,
  type SettingControl,
} from '../../../shared/harness/agentSettings';
import { v } from './theme';

type Run = (a: NonNullable<SettingsRequest['action']>) => Promise<boolean>;

export function ServerEditor({
  edit,
  busy,
  run,
}: {
  edit?: string;
  busy: boolean;
  run: Run;
}): React.ReactElement {
  const [open, show] = React.useState(false);
  const [id, name] = React.useState(edit ?? '');
  const [url, set] = React.useState('');
  const a = {
    kind: edit ? ('edit' as const) : ('add' as const),
    id: id.trim(),
    url: url.trim(),
  };
  if (!open)
    return (
      <Button
        data-id={edit ? 'settings-edit-' + edit : 'settings-add'}
        variant={edit ? 'ghost' : 'primary'}
        disabled={busy}
        onClick={() => {
          show(true);
        }}
      >
        {edit ? 'Change URL' : '+ Add server'}
      </Button>
    );
  return (
    <div style={{ display: 'grid', gap: 10, flexBasis: '100%', minWidth: 0 }}>
      {!edit && (
        <Input
          data-id="server-name"
          label="Server name"
          placeholder="project-notes"
          value={id}
          onChange={name}
        />
      )}
      <Input
        data-id="server-url"
        label="HTTPS endpoint"
        placeholder="https://example.com/mcp"
        value={url}
        onChange={set}
      />
      <small>
        Use a trusted server. Use letters, numbers, underscores or hyphens for
        its name. Leave credentials, query parameters and fragments out of the
        URL.
      </small>
      <div>
        <Button
          data-id="server-save"
          disabled={
            busy ||
            !SettingsRequest.safeParse({ section: 'mcp', action: a }).success
          }
          onClick={() => {
            void run(a).then((ok) => {
              if (ok) {
                show(false);
                set('');
                name(edit ?? '');
              }
            });
          }}
        >
          Save
        </Button>
        <Button
          data-id="server-cancel"
          variant="ghost"
          onClick={() => {
            show(false);
          }}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}

function SpendingLimit({
  usd,
  busy,
  run,
}: {
  usd: number | null;
  busy: boolean;
  run: Run;
}) {
  const [value, set] = React.useState(usd === null ? '' : String(usd));
  const amount = value.trim() === '' ? null : Number(value);
  const valid =
    amount === null ||
    (/^\d*\.?\d+$/.test(value.trim()) && Number.isFinite(amount) && amount > 0);
  return (
    <div style={{ flexBasis: '100%', display: 'grid', gap: 8 }}>
      <Input
        data-id="claude-limit"
        label="Limit per Claude process (USD)"
        placeholder="No limit"
        value={value}
        onChange={set}
      />
      <small>
        Applies when this session next starts. Claude counts estimated costs
        since launch or /clear. Asset spending has a separate budget. Leave
        blank to remove this limit.
      </small>
      {!valid && <small role="alert">Enter a positive dollar amount.</small>}
      <div>
        <Button
          data-id="claude-limit-save"
          disabled={busy || !valid || amount === usd}
          onClick={() => {
            void run({ kind: 'claudeLimit', usd: amount });
          }}
        >
          {amount === null ? 'Remove limit' : 'Save limit'}
        </Button>
      </div>
    </div>
  );
}

function PersonalControl({
  control,
  busy,
  run,
}: {
  control: SettingControl;
  busy: boolean;
  run: Run;
}) {
  const [pending, select] = React.useState<SettingControl>();
  const permission = control.kind === 'permission';
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 6,
      }}
    >
      {pending ? (
        <>
          <small style={{ flexBasis: '100%' }}>
            {pending.kind === 'permission'
              ? pending.mode === 'inherit'
                ? 'Remove personal whole-tool rules for ' + pending.id + '?'
                : 'Set the personal rule for all ' +
                  pending.id +
                  ' calls to ' +
                  pending.mode +
                  '?'
              : pending.kind === 'mcpTool'
                ? (pending.enabled ? 'Enable ' : 'Disable ') +
                  pending.tool +
                  ' for future sessions?'
                : pending.enabled
                  ? 'Enable trusted code for future sessions?'
                  : 'Disable for future sessions?'}
          </small>
          <Button
            disabled={busy}
            data-id="setting-confirm"
            onClick={() => {
              void run(pending).then(() => {
                select(undefined);
              });
            }}
          >
            Confirm
          </Button>
          <Button
            disabled={busy}
            variant="ghost"
            data-id="setting-cancel"
            onClick={() => {
              select(undefined);
            }}
          >
            Cancel
          </Button>
        </>
      ) : permission ? (
        (['allow', 'ask', 'deny', 'inherit'] as const).map((mode) => (
          <Button
            key={mode}
            data-id={'setting-permission-' + mode}
            variant="ghost"
            disabled={busy || mode === control.mode}
            onClick={() => {
              select({ ...control, mode });
            }}
          >
            {mode}
          </Button>
        ))
      ) : (
        <Button
          data-id={'setting-' + control.kind}
          variant="secondary"
          disabled={busy}
          onClick={() => {
            select({ ...control, enabled: !control.enabled });
          }}
        >
          {control.enabled ? 'Disable' : 'Enable'}
        </Button>
      )}
    </div>
  );
}

export function SettingsActions({
  row,
  busy,
  run,
  phone,
  personal,
}: {
  row: SettingRow;
  busy: boolean;
  run: Run;
  phone: boolean;
  personal: boolean;
}): React.ReactElement {
  const [confirm, ask] = React.useState(false);
  const id = row.name;
  return (
    <>
      {!phone && !personal && row.nextLimitUsd !== undefined && (
        <SpendingLimit
          key={String(row.nextLimitUsd)}
          usd={row.nextLimitUsd}
          busy={busy}
          run={run}
        />
      )}
      {row.status && (
        <span
          style={{
            fontSize: 13,
            color: row.status === 'connected' ? v('ok') : v('muted'),
          }}
        >
          {row.status}
        </span>
      )}
      {!phone && !!row.toolControls?.length && (
        <details style={{ flexBasis: '100%', padding: '6px 12px' }}>
          <summary style={{ color: v('accent'), cursor: 'pointer' }}>
            Manage tool access
          </summary>
          {row.toolControls.map((c) => (
            <div
              key={c.tool + c.version}
              style={{
                display: 'flex',
                gap: 8,
                alignItems: 'center',
                justifyContent: 'space-between',
                overflowWrap: 'anywhere',
              }}
            >
              <span>{c.tool}</span>
              <PersonalControl control={c} busy={busy} run={run} />
            </div>
          ))}
        </details>
      )}
      {!phone && row.control && (
        <PersonalControl
          key={row.control.id + row.control.version}
          control={row.control}
          run={run}
          busy={busy}
        />
      )}
      {!phone && row.authorize && (
        <Button
          data-id={'settings-authorize-' + id}
          disabled={busy}
          onClick={() => {
            void run({ kind: 'authorize', id });
          }}
        >
          Authorize
        </Button>
      )}
      {!phone && row.reconnect && (
        <Button
          data-id={'settings-reconnect-' + id}
          variant="secondary"
          disabled={busy}
          onClick={() => {
            void run({ kind: 'reconnect', id });
          }}
        >
          {personal ? 'Test' : 'Reconnect'}
        </Button>
      )}
      {(
        [
          ['tools', row.tools],
          ['resources', row.resources],
        ] as const
      ).map(([label, items]) =>
        items?.length ? (
          <details
            key={label}
            style={{
              flexBasis: '100%',
              overflowWrap: 'anywhere',
              lineHeight: 1.5,
              padding: '6px 12px',
            }}
          >
            <summary style={{ color: v('accent'), cursor: 'pointer' }}>
              {items.length} {label}
            </summary>
            {items.map((item, i) => (
              <div key={i} style={{ marginTop: 8 }}>
                {item}
              </div>
            ))}
          </details>
        ) : null,
      )}
      {!phone &&
        [row.editable, row.removable, row.rule, row.styles].some(Boolean) && (
          <details style={{ flexBasis: '100%' }}>
            <summary
              style={{
                color: v('accent'),
                cursor: 'pointer',
                padding: '6px 12px',
              }}
            >
              {row.styles ? 'Choose project output style' : 'Manage'}
            </summary>
            {row.styles && (
              <div>
                {row.styles.map((style) => (
                  <Button
                    key={style}
                    data-id={'settings-style-' + style}
                    disabled={busy}
                    variant="ghost"
                    onClick={() => {
                      void run({ kind: 'style', id: style });
                    }}
                  >
                    {style}
                  </Button>
                ))}
              </div>
            )}
            {row.rule && (
              <div>
                Permission mode for this session{' '}
                {(['inherit', 'default', 'auto'] as const).map((mode) => (
                  <Button
                    key={mode}
                    data-id={'settings-rule-' + id + '-' + mode}
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      void run({ kind: 'rule', id, mode });
                    }}
                  >
                    {mode}
                  </Button>
                ))}
              </div>
            )}
            {row.editable && <ServerEditor edit={id} busy={busy} run={run} />}
            {[row.removable, row.editable].some(Boolean) && (
              <Button
                variant="ghost"
                disabled={busy}
                data-id={'settings-remove-' + id}
                onClick={() => {
                  if (confirm) void run({ kind: 'remove', id });
                  else ask(true);
                }}
              >
                {confirm ? 'Confirm removal of ' + id : 'Remove server'}
              </Button>
            )}
            {confirm && (
              <Button
                variant="ghost"
                data-id={'settings-keep-' + id}
                onClick={() => {
                  ask(false);
                }}
              >
                Cancel
              </Button>
            )}
          </details>
        )}
    </>
  );
}
