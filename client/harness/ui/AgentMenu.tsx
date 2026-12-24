import React from 'react';
import { Bot } from 'lucide-react';
import { Pressable } from 'ugly-app/client';
import { Link, useRouter } from '../../router';
import { harnessQuery } from '../../../shared/harness/harnessRoute';
import type { AgentRow, SessionRow } from '../../../shared/harness/types';
import { MenuItem, openAnchoredMenu } from './AnchoredMenu';
import { statusLabel } from './subagentModel';
import { v } from './theme';

export function AgentMenu({
  computerId,
  agents,
  session,
  currentAgent,
  onOpen,
}: {
  computerId?: string;
  agents: AgentRow[];
  session?: SessionRow;
  currentAgent?: string | undefined;
  onOpen: (id: string) => void;
}) {
  const router = useRouter();
  const anchor = React.useRef<HTMLSpanElement>(null);
  if (!agents.length) return null;
  const prefix = session
    ? 'panel-agent-' + session.sessionId
    : 'composer-agent';
  const active = agents.filter((a) => a.status === 'running').length;
  return (
    <span
      ref={anchor}
      style={{
        display: 'inline-flex',
        flexShrink: 0,
        ...(session
          ? ({ position: 'absolute', left: 8, bottom: 4 } as const)
          : {}),
      }}
    >
      <Pressable
        as="button"
        data-id={prefix + '-menu'}
        aria-haspopup="menu"
        aria-label={
          'Show agents' +
          (session ? ' for ' + session.title : '') +
          ', ' +
          String(agents.length) +
          ' total, ' +
          String(active) +
          ' running'
        }
        style={{
          display: 'grid',
          placeItems: 'center',
          width: session ? 24 : 30,
          height: session ? 24 : 32,
          color: active || currentAgent ? v('accent') : v('muted'),
          padding: 0,
          border: 0,
          background: 'transparent',
          cursor: 'pointer',
        }}
        onPress={() => {
          openAnchoredMenu(
            router,
            anchor.current,
            (close) => (
              <>
                <div
                  style={{
                    fontSize: 12,
                    color: v('muted'),
                    padding: '6px 10px',
                  }}
                >
                  Agents · {active} running
                </div>
                {agents.map((a) => {
                  const id = prefix + '-' + a.id;
                  const select = () => {
                    close();
                    onOpen(a.id);
                  };
                  return session ? (
                    <Link
                      key={id}
                      {...(computerId
                        ? {
                            to: ':computerId/:sessionId' as const,
                            params: {
                              computerId,
                              sessionId: session.sessionId,
                              agent: a.id,
                            },
                          }
                        : {
                            to: 's/:sessionId' as const,
                            params: {
                              sessionId: session.sessionId,
                              cwd: session.cwd,
                              ...harnessQuery(session.harness),
                              agent: a.id,
                            },
                          })}
                      data-id={id}
                      aria-current={currentAgent === a.id ? 'page' : undefined}
                      onClick={select}
                      style={{
                        display: 'flex',
                        gap: 8,
                        padding: '9px 10px',
                        borderRadius: 8,
                        fontSize: 13,
                        color: v('text'),
                        textDecoration: 'none',
                        background:
                          currentAgent === a.id ? v('accentSoft') : undefined,
                      }}
                    >
                      <span
                        style={{
                          flex: 1,
                          minWidth: 0,
                          overflowWrap: 'anywhere',
                        }}
                      >
                        {a.description}
                      </span>
                      <span
                        style={{
                          color:
                            a.status === 'running' ? v('accent') : v('muted'),
                        }}
                      >
                        {statusLabel(a.status)}
                      </span>
                    </Link>
                  ) : (
                    <MenuItem
                      key={id}
                      data-id={id}
                      label={a.description}
                      trailing={statusLabel(a.status)}
                      onPress={select}
                    />
                  );
                })}
              </>
            ),
            {
              'data-id': prefix + '-list',
              'width': 320,
              'align': session ? 'start' : 'end',
            },
          );
        }}
      >
        <Bot size={session ? 15 : 17} aria-hidden="true" />
      </Pressable>
    </span>
  );
}
