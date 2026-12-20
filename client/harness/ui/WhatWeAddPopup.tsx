// "What ugly-code adds to Claude": the exact prompt text appended to every session and
// the asset tools it adds, so nothing is hidden from the user.
import React from 'react';
import { Modal } from 'ugly-app/client';
import {
  ASSET_PROMPT,
  ASSET_PROMPT_VERSION,
  ASSET_TOOL_LIST,
} from '../../../shared/harness/assets';
import { MONO, SANS, themeVars, useHarnessMode, v } from './theme';

export function WhatWeAddPopup({
  onClose,
}: {
  onClose: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  return (
    <Modal
      title="What ugly-code adds to Claude"
      onClose={onClose}
      width={460}
      data-id="what-we-add-popup"
    >
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          maxHeight: '75vh',
          overflowY: 'auto',
        }}
      >
        <div style={{ fontSize: 13.5, lineHeight: 1.45, color: v('muted') }}>
          Claude Code works as usual. These lines are added to its instructions
          in every session.
        </div>
        <div
          data-id="what-we-add-prompt"
          style={{
            whiteSpace: 'pre-wrap',
            fontFamily: MONO,
            fontSize: 12.5,
            lineHeight: 1.5,
            background: v('raised'),
            borderRadius: 10,
            padding: '10px 12px',
          }}
        >
          {ASSET_PROMPT}
        </div>
        <div
          data-id="what-we-add-version"
          style={{ fontSize: 12.5, color: v('muted') }}
        >
          {`Prompt version ${String(ASSET_PROMPT_VERSION)}`}
        </div>
        <span style={{ fontSize: 12.5, color: v('muted') }}>Tools</span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {ASSET_TOOL_LIST.map((t) => (
            <div
              key={t.name}
              data-id={`what-we-add-tool-${t.name}`}
              style={{ display: 'flex', flexDirection: 'column', gap: 2 }}
            >
              <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
                <span style={{ fontFamily: MONO, fontSize: 13 }}>{t.name}</span>
                <span style={{ fontSize: 12, color: v('muted') }}>
                  {t.asksFirst === true ? `${t.cost}, asks first` : t.cost}
                </span>
              </div>
              <span style={{ fontSize: 13, lineHeight: 1.4 }}>{t.line}</span>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}
