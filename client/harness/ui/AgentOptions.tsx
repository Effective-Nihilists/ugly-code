import React from 'react';
import { Pressable } from 'ugly-app/client';
import type { HarnessKind } from '../../../shared/harness/types';
import { harnessLabel } from '../../../shared/harness/harnessRoute';
import { AgentSection, type AgentTarget } from './AgentSettings';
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
  const [expanded, expand] = React.useState(false);
  const { harness, cwd, sessionId } = target;
  const sessions = model.rows.filter(
    (row) => row.harness === harness && row.status !== 'not_running',
  );
  const current = sessions.find((row) => row.sessionId === sessionId);
  const pick = (next: AgentTarget) => {
    expand(false);
    choose(next);
  };
  return (
    <>
      <div className="uc-agent-scope">
        <GlassTabs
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
            if (next !== harness) pick({ harness: next });
          }}
        />
        <Pressable
          as="button"
          data-id="settings-scope"
          aria-label="Choose settings scope"
          aria-expanded={expanded}
          onPress={() => {
            expand(!expanded);
          }}
        >
          <span>{cwd ? (current?.title ?? cwd) : 'Personal settings'}</span>
          <span aria-hidden="true">{expanded ? '▴' : '▾'}</span>
        </Pressable>
        {expanded && (
          <div className="uc-agent-list">
            <Pressable
              as="button"
              data-id="settings-personal"
              aria-pressed={!cwd}
              onPress={() => {
                pick({ harness });
              }}
            >
              Personal settings
            </Pressable>
            {sessions.map((row) => (
              <Pressable
                as="button"
                key={row.sessionId}
                aria-pressed={row.sessionId === sessionId}
                data-id={'settings-session-' + row.sessionId}
                onPress={() => {
                  pick({ harness, sessionId: row.sessionId, cwd: row.cwd });
                }}
              >
                <span>{row.title}</span>
                <small>{row.cwd}</small>
              </Pressable>
            ))}
            {!sessions.length && (
              <p>No running {harnessLabel(harness)} sessions.</p>
            )}
          </div>
        )}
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
