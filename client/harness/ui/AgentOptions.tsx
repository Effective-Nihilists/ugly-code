import React from 'react';
import { Pressable } from 'ugly-app/client';
import type { HarnessKind } from '../../../shared/harness/types';
import { harnessLabel } from '../../../shared/harness/harnessRoute';
import { AgentSection, type AgentTarget } from './AgentSettings';
import { useRouter } from '../../router';
import { openAnchoredMenu, MenuItem } from './AnchoredMenu';
import { GlassTabs } from './GlassTabs';
import { useSessionList } from './useSessionList';

export const agentSections = [
  {
    name: 'Permissions',
    key: 'permissions',
    description:
      'Inspect approval rules, policies and the Claude session spending limit.',
  },
  {
    name: 'MCP',
    key: 'mcp',
    description: 'Manage Model Context Protocol servers and connections.',
  },
  {
    name: 'Skills',
    key: 'skills',
    description: 'Browse and manage installed skills and instructions.',
  },
  {
    name: 'Plugins & hooks',
    key: 'plugins',
    description: 'Browse installed plugins and event hooks.',
  },
  {
    name: 'Context & memory',
    key: 'context',
    description: 'Inspect instructions, memory sources and context usage.',
  },
] as const;

export function AgentOptions({
  section,
  target,
  choose,
}: {
  section: (typeof agentSections)[number]['key'];
  target: AgentTarget;
  choose: (t: AgentTarget) => void;
}): React.ReactElement {
  const { model } = useSessionList();
  const router = useRouter();
  const anchor = React.useRef<HTMLDivElement>(null);
  const { harness, cwd, sessionId } = target;
  const sessions = model.rows.filter(
    (row) => row.harness === harness && row.status !== 'not_running',
  );
  const current = sessions.find((row) => row.sessionId === sessionId);

  return (
    <>
      <div className="uc-agent-scope">
        <GlassTabs
          showTrack
          tabs={
            [
              { key: 'codex', label: 'Codex' },
              { key: 'claude', label: 'Claude' },
            ] as const
          }
          selected={harness}
          idPrefix="settings-agent-"
          ariaLabel="Agent"
          onSelect={(next: HarnessKind) => {
            if (next !== harness) choose({ harness: next });
          }}
        />
        <div ref={anchor} className="uc-scope-anchor">
          <Pressable
            as="button"
            data-id="settings-scope"
            aria-label="Choose settings scope"
            aria-haspopup="menu"
            onPress={() => {
              openAnchoredMenu(
                router,
                anchor.current,
                (close) => {
                  const pick = (next: AgentTarget) => {
                    close();
                    choose(next);
                  };
                  return (
                    <>
                      <MenuItem
                        data-id="settings-personal"
                        label="Personal settings"
                        aria-pressed={!cwd}
                        trailing={!cwd ? '✓' : null}
                        onPress={() => {
                          pick({ harness });
                        }}
                      />
                      {sessions.map((row) => (
                        <MenuItem
                          key={row.sessionId}
                          data-id={'settings-session-' + row.sessionId}
                          label={row.title}
                          hint={row.cwd}
                          aria-pressed={row.sessionId === sessionId}
                          trailing={row.sessionId === sessionId ? '✓' : null}
                          onPress={() => {
                            pick({
                              harness,
                              sessionId: row.sessionId,
                              cwd: row.cwd,
                            });
                          }}
                        />
                      ))}
                      {!sessions.length && (
                        <MenuItem
                          disabled
                          data-id="settings-no-sessions"
                          label={
                            'No running ' + harnessLabel(harness) + ' sessions.'
                          }
                          onPress={close}
                        />
                      )}
                    </>
                  );
                },
                {
                  'data-id': 'settings-scope-menu',
                  'align': 'start',
                  'width': anchor.current?.clientWidth ?? 320,
                },
              );
            }}
          >
            <span>{cwd ? (current?.title ?? cwd) : 'Personal settings'}</span>
            <span aria-hidden="true">▾</span>
          </Pressable>
        </div>
        {cwd && <p>{cwd}</p>}
      </div>
      <AgentSection
        key={JSON.stringify([section, harness, cwd, sessionId])}
        section={section}
        target={target}
      />
    </>
  );
}
