import { native } from 'ugly-app/native';
import { safeAuthUrl } from '../../../shared/harness/elicitation';
import { SettingsRows } from '../../../shared/harness/agentSettings';
import { pageRelay } from '../remote/remoteClient';
import { ServerEditor, SettingsActions } from './SettingsActions';
import React from 'react';
import { Button, Modal, Input } from 'ugly-app/client';
import type {
  SettingRow,
  Section,
  SettingsRequest,
} from '../../../shared/harness/agentSettings';
import type { HarnessKind } from '../../../shared/harness/types';
import { harnessLabel } from '../../../shared/harness/harnessRoute';
import { listAgentFiles, personalSettings } from '../index/indexClient';
import { openInStudioTab } from '../native/openInStudio';
import { revealInFinder } from '../../studio/native/fsActions';
import { liveAgentSettings, type ProxyHandle } from '../proxy/proxyClient';
import { GlassTabs } from './GlassTabs';
import { v, themeVars, useHarnessMode, SANS } from './theme';

const tabs = [
  { key: 'mcp', label: 'MCP' },
  { key: 'skills', label: 'Skills' },
  { key: 'files', label: 'Files' },
] as const;
const action = {
  color: v('accent'),
  borderRadius: 16,
  flexShrink: 0,
  fontSize: 13,
};

export function AgentSettings({
  handle,
  harness,
  cwd,
  onClose,
}: {
  handle: ProxyHandle;
  harness: HarnessKind;
  cwd: string;
  onClose: () => void;
}): React.ReactElement {
  const [section, select] = React.useState<Section>('mcp');
  return (
    <Modal
      title={harnessLabel(harness) + ' settings'}
      width={520}
      data-id="agent-settings"
      onClose={onClose}
    >
      <AgentSection
        key={section}
        target={{ handle, harness, cwd }}
        section={section}
        select={select}
      />
    </Modal>
  );
}

export interface AgentTarget {
  harness: HarnessKind;
  cwd?: string;
  handle?: ProxyHandle;
  sessionId?: string;
  computerId?: string;
}

export function AgentSection({
  target: { harness, cwd, handle, sessionId, computerId },
  section,
  select,
}: {
  target: AgentTarget;
  section: Section;
  select?: (value: Section) => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [query, setQuery] = React.useState('');
  const [rows, setRows] = React.useState<SettingRow[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  const [error, setError] = React.useState('');
  const codex = harness === 'codex';
  const load = React.useCallback(
    async (
      change?: SettingsRequest['change'],
      operation?: SettingsRequest['action'],
    ) => {
      setBusy(true);
      setNotice(
        !codex && operation?.kind === 'authorize'
          ? 'Follow the sign-in instructions in your browser.'
          : '',
      );
      setError('');
      try {
        let result: SettingRow[];
        if (section === 'files') {
          if (!cwd) throw new Error('Missing project');
          result = await listAgentFiles(harness, cwd, false);
        } else if (computerId && sessionId) {
          result = await pageRelay().call(
            computerId,
            'settingsRead',
            { sessionId, payload: { section } },
            SettingsRows,
          );
        } else if (!cwd) {
          result = await personalSettings(harness, {
            section,
            change,
            action: operation,
          });
        } else if (handle?.agentSettings) {
          result = await handle.agentSettings({
            section,
            change,
            action: operation,
          });
        } else if (sessionId) {
          result = await liveAgentSettings(harness, sessionId, {
            section,
            change,
            action: operation,
          });
        } else throw new Error('No active agent');
        const auth = safeAuthUrl(
          result.find((r) => r.authorizationUrl)?.authorizationUrl,
        );
        if (codex && operation?.kind === 'authorize') {
          if (!auth) throw new Error('Authorization unavailable.');
          await native.system.openExternal({ url: auth });
        }
        setRows(result.map(({ authorizationUrl: _, ...row }) => row));
        if (operation)
          setNotice(
            operation.kind === 'claudeLimit'
              ? 'Saved for the next launch of this Claude session.'
              : operation.kind === 'authorize'
                ? codex
                  ? 'Finish signing in in your browser, then refresh.'
                  : 'Claude sign-in complete. Reconnect in your session.'
                : operation.kind === 'style'
                  ? 'Project output style saved · ' + operation.id
                  : operation.kind === 'reload'
                    ? 'Reloaded from disk.'
                    : operation.kind === 'reconnect'
                      ? 'Reconnect requested. Refresh to check the connection.'
                      : operation.kind === 'rule'
                        ? 'Session rule updated · ' + operation.mode
                        : 'Saved. Start a new session to use this change.',
          );
        if (change)
          setNotice(
            codex
              ? 'Saved. Start a new Codex session to pick up the change.'
              : 'Updated in Claude.',
          );
        return true;
      } catch {
        setNotice('');
        if (change || operation)
          setError(
            'Could not confirm the change. Refresh to check the current setting.',
          );
        else if (section === 'skills' && cwd && !computerId) {
          try {
            setRows(await listAgentFiles(harness, cwd, true));
            setNotice(
              'Local skills only. Reopen the session to enable skill controls.',
            );
          } catch {
            setError('Could not load skills.');
          }
        } else
          setError(
            computerId
              ? 'Open a running session on your computer to read these settings.'
              : !cwd
                ? 'Could not load personal settings. Check that the agent is installed.'
                : section === 'files'
                  ? 'Could not read settings files.'
                  : 'Agent controls are unavailable. Try reopening the session.',
          );
        return false;
      } finally {
        setBusy(false);
      }
    },
    [handle, sessionId, harness, cwd, section, computerId],
  );
  React.useEffect(() => {
    setRows([]);
    setQuery('');
    void load();
  }, [load]);
  const visible = rows.filter((row) =>
    [
      row.name,
      row.detail,
      row.status,
      row.path,
      ...(row.tools ?? []),
      ...(row.resources ?? []),
    ]
      .join(' ')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const run = (a: NonNullable<SettingsRequest['action']>) => load(undefined, a);
  const help = computerId
    ? harnessLabel(harness) + ' · Read-only. Make changes on your computer.'
    : section === 'permissions'
      ? codex
        ? 'Review policy sources. Open the configuration to edit rules.'
        : 'Change personal tool rules here. Open the configuration to edit scoped rules.'
      : section === 'plugins'
        ? 'Manage personal plugins and hooks. Only enable code you trust.'
        : section === 'context'
          ? 'Review instructions and memory sources. Select a running Claude session for usage and output styles.'
          : section === 'files'
            ? 'Open configuration and instructions in Studio. Changes may require a new session.'
            : section === 'skills'
              ? codex
                ? 'Choose which skills Codex can use on this computer.'
                : 'Open a personal or project skill in Studio to edit its instructions.'
              : codex
                ? 'Manage configured MCP servers for future Codex sessions.'
                : cwd
                  ? 'Manage MCP connections for this Claude session.'
                  : 'Manage personal Claude servers. Select a running Claude session to turn servers on or off.';
  return (
    <div
      className="uc-agent-controls"
      style={{
        ...themeVars(mode),
        fontFamily: SANS,
        color: v('text'),
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        fontSize: 14,
      }}
    >
      {select && (
        <GlassTabs
          tabs={tabs}
          idPrefix="settings-"
          ariaLabel="Agent settings"
          selected={section}
          onSelect={select}
          disabled={busy}
        />
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div
          style={{
            flex: 1,
            fontSize: 13,
            lineHeight: 1.5,
            color: v('muted'),
          }}
        >
          {help}
        </div>
        <Button
          variant="ghost"
          data-id="settings-refresh"
          style={action}
          disabled={busy}
          onClick={() => {
            void load();
          }}
        >
          Refresh
        </Button>
      </div>
      {!computerId && section === 'mcp' && (codex || !cwd) && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'flex-end',
          }}
        >
          <ServerEditor busy={busy} run={run} />
        </div>
      )}
      {!computerId &&
        cwd &&
        !codex &&
        ['skills', 'plugins', 'context'].includes(section) && (
          <Button
            data-id="settings-reload"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              void run({ kind: 'reload' });
            }}
          >
            Reload {section === 'context' ? 'output styles' : section}
          </Button>
        )}
      {(rows.length > 6 || section === 'skills' || section === 'plugins') && (
        <Input
          data-id="settings-filter"
          placeholder="Filter by name or scope"
          value={query}
          onChange={setQuery}
        />
      )}
      {notice && (
        <div role="status" style={{ color: v('muted') }}>
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" style={{ color: v('del') }}>
          {error}
        </div>
      )}
      <div
        style={{
          overflowY: 'auto',
          maxHeight: select ? '47dvh' : undefined,
          minHeight: 64,
        }}
        aria-busy={busy}
      >
        {!visible.length && !error && (
          <div style={{ padding: '18px 0', color: v('muted') }}>
            {busy
              ? 'Loading…'
              : query
                ? 'No matches.'
                : section === 'mcp'
                  ? 'No configured servers.'
                  : section === 'skills'
                    ? 'No skills found.'
                    : 'No settings files found.'}
          </div>
        )}
        {visible.map((row, index) => {
          const id = row.path ?? row.name;
          const path = row.path;
          const toggle = row.enabled;
          return (
            <div
              key={id + '-' + String(index)}
              style={{
                borderTop: '1px solid ' + v('line'),
                padding: '11px 0',
                display: 'flex',
                gap: 6,
                alignItems: 'center',
                flexWrap: 'wrap',
              }}
            >
              <div
                style={{
                  flex: '1 1 130px',
                  minWidth: 0,
                  overflowWrap: 'anywhere',
                }}
              >
                <div style={{ fontWeight: 600 }}>{row.name}</div>
                <div
                  title={path}
                  style={{
                    fontSize: 12,
                    color: v('muted'),
                    marginTop: 3,
                    overflow: 'hidden',
                    whiteSpace:
                      row.nextLimitUsd === undefined ? 'nowrap' : 'normal',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {row.detail}
                  {path ? ' · ' + path : ''}
                </div>
              </div>
              <SettingsActions
                row={row}
                busy={busy}
                run={run}
                phone={!!computerId}
                personal={!cwd}
              />
              {!computerId && path && (
                <Button
                  data-id={'settings-open-' + row.name}
                  variant="ghost"
                  style={action}
                  aria-label={'Open ' + row.name}
                  onClick={() => {
                    void openInStudioTab(path)
                      .then(async (result) => {
                        if (result === 'unsupported')
                          await revealInFinder(path);
                      })
                      .catch(() => {
                        setError('Could not open ' + path);
                      });
                  }}
                >
                  Open
                </Button>
              )}
              {!computerId && toggle !== undefined && (
                <Button
                  variant="ghost"
                  style={{
                    ...action,
                    background: toggle ? v('accentSoft') : v('raised'),
                    color: toggle ? v('accent') : v('muted'),
                    minWidth: 58,
                  }}
                  data-id={'settings-toggle-' + row.name}
                  aria-label={(toggle ? 'Disable ' : 'Enable ') + row.name}
                  disabled={busy}
                  onClick={() => {
                    void load({ id, enabled: !toggle });
                  }}
                >
                  {toggle ? 'On' : 'Off'}
                </Button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
