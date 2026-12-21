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
}

export function AgentSection({
  target: { harness, cwd, handle, sessionId },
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
    async (change?: SettingsRequest['change']) => {
      setBusy(true);
      setNotice('');
      setError('');
      try {
        let result: SettingRow[];
        if (section === 'files') {
          if (!cwd) throw new Error('Missing project');
          result = await listAgentFiles(harness, cwd, false);
        } else if (!cwd) {
          result = await personalSettings(harness, { section, change });
        } else if (!codex && section === 'skills') {
          result = await listAgentFiles(harness, cwd, true);
        } else if (handle?.agentSettings) {
          result = await handle.agentSettings({ section, change });
        } else if (sessionId) {
          result = await liveAgentSettings(harness, sessionId, {
            section,
            change,
          });
        } else throw new Error('No active agent');
        setRows(result);
        if (change)
          setNotice(
            codex
              ? 'Saved. Start a new Codex session to pick up the change.'
              : 'Updated in Claude.',
          );
      } catch {
        if (change)
          setError(
            'Could not confirm the change. Refresh to check the current setting.',
          );
        else if (section === 'skills' && codex && cwd) {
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
            !cwd
              ? 'Could not load personal settings. Check that the agent is installed.'
              : section === 'files'
                ? 'Could not read settings files.'
                : 'MCP controls are unavailable. Try reopening the session.',
          );
      } finally {
        setBusy(false);
      }
    },
    [handle, sessionId, harness, cwd, section, codex],
  );
  React.useEffect(() => {
    setRows([]);
    setQuery('');
    void load();
  }, [load]);
  const visible = rows.filter((row) =>
    (row.name + ' ' + row.detail)
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const help =
    section === 'files'
      ? 'Open configuration and instructions in Studio. Changes may require a new session.'
      : section === 'skills'
        ? codex
          ? 'Choose which skills Codex can use on this computer.'
          : 'Open a personal or project skill in Studio to edit its instructions.'
        : codex
          ? 'Manage configured MCP servers for future Codex sessions.'
          : cwd
            ? 'Manage MCP connections for this Claude session.'
            : 'Open your Claude configuration in Studio. Select a running Claude session to turn servers on or off.';
  return (
    <div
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
      {rows.length > 6 && (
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
        {visible.map((row) => {
          const id = row.path ?? row.name;
          const path = row.path;
          const toggle = row.enabled;
          return (
            <div
              key={id}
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
                    whiteSpace: 'nowrap',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {row.detail}
                  {path ? ' · ' + path : ''}
                </div>
              </div>
              {path && (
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
              {toggle !== undefined && (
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
