// The composer chip's popup: the session's model, reasoning effort and
// ultracode. Models and the effort levels each takes come from the CLI itself
// (Claude Code's supportedModels, Codex's model/list), so nothing here names a
// model. Ultracode is Claude-only and hidden for Codex (spec ruling 6). A pick applies to
// the live session at once and is kept for it (and as the default for new
// sessions) by the proxy.
import React from 'react';
import { Modal, Pressable } from 'ugly-app/client';
import type { ProxyHandle } from '../proxy/proxyClient';
import {
  fitChoice,
  pickerModel,
  type EffortLevel,
  type ModelOption,
  type SessionChoice,
} from '../../../shared/harness/sessionChoice';
import { harnessLabel } from '../../../shared/harness/harnessRoute';
import type { HarnessKind } from '../../../shared/harness/types';
import { claudeCliInfoCached } from '../../studio/agent/claudeCliDetect';
import { SANS, themeVars, useHarnessMode, v } from './theme';

const DEFAULT = 'default';

/** The pick after choosing a model row: the default row clears the model. */
export function withModel(
  c: SessionChoice,
  option: ModelOption,
): SessionChoice {
  const { model: _old, ...rest } = c;
  const next =
    option.value === DEFAULT ? rest : { ...rest, model: option.value };
  return fitChoice(next, option);
}

export interface PickerFrame {
  title: string;
  /** Ultracode is offered (Claude only). */
  ultracode: boolean;
  footer: string;
}

/** The picker's harness-dependent frame: title, ultracode row and footer. */
export function pickerFrame(
  harness: HarnessKind,
  version: string | undefined,
): PickerFrame {
  const codex = harness === 'codex';
  const cli = codex ? 'Codex' : 'Claude Code';
  return {
    title: `${harnessLabel(harness)} model`,
    ultracode: !codex,
    footer: `Kept for this session and used for new ${harnessLabel(harness)} sessions.${
      version !== undefined ? ` ${cli} ${version}.` : ''
    }`,
  };
}

function Chip({
  'data-id': id,
  label,
  on,
  onPress,
}: {
  'data-id': string;
  'label': string;
  'on': boolean;
  'onPress': () => void;
}): React.ReactElement {
  return (
    <Pressable
      data-id={id}
      aria-label={label}
      aria-pressed={on}
      onPress={onPress}
      style={{
        padding: '6px 12px',
        borderRadius: 14,
        fontSize: 13,
        background: on ? v('accent') : v('raised'),
        color: on ? v('accentText') : v('text'),
      }}
    >
      {label}
    </Pressable>
  );
}

export function ModelPicker({
  handle,
  harness = 'claude',
  choice,
  model,
  modelPending,
  cliVersion,
  onClose,
}: {
  handle: ProxyHandle;
  /** The session's agent; absent: Claude. */
  harness?: HarnessKind;
  choice: SessionChoice;
  /** The model the CLI reports it runs ('' before it says). */
  model: string;
  /** Why the picked model is not the running one (unset when it is). */
  modelPending?: string;
  /** The CLI version the session runs. */
  cliVersion?: string;
  onClose: () => void;
}): React.ReactElement {
  const mode = useHarnessMode();
  const [options, setOptions] = React.useState<ModelOption[] | null>(null);
  const [current, setCurrent] = React.useState<SessionChoice>(choice);
  const [pending, setPending] = React.useState<string | undefined>(
    modelPending,
  );
  const [note, setNote] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    let live = true;
    handle
      .models()
      .then((o) => {
        if (live) setOptions(o);
      })
      .catch((e: unknown) => {
        if (live) setNote(e instanceof Error ? e.message : String(e));
      });
    return () => {
      live = false;
    };
  }, [handle]);

  const apply = (next: SessionChoice): void => {
    // One pick at a time: the next one builds on what this one returns.
    if (busy) return;
    setBusy(true);
    setNote(null);
    handle
      .setChoice(next)
      .then((r) => {
        // The CLI took a new model: it runs the pick now.
        if (r.choice.model !== current.model) setPending(undefined);
        setCurrent(r.choice);
        if (r.refused !== undefined) setNote(r.refused);
      })
      .catch((e: unknown) => {
        setNote(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const selected = options
    ? pickerModel(current, model, pending !== undefined, options)
    : null;
  const option = options?.find((o) => o.value === selected);
  const levels: EffortLevel[] = option?.effortLevels ?? [];
  // The version this session runs, else (Claude) the one new sessions would start.
  const version =
    cliVersion ??
    (harness === 'claude' ? claudeCliInfoCached()?.version : undefined);
  const frame = pickerFrame(harness, version);

  return (
    <Modal
      title={frame.title}
      onClose={onClose}
      width={380}
      data-id="model-picker"
    >
      <div
        style={{
          ...themeVars(mode),
          fontFamily: SANS,
          color: v('text'),
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
          opacity: busy ? 0.7 : 1,
        }}
      >
        {options === null && note === null && (
          <div style={{ color: v('muted'), fontSize: 13.5 }}>
            Loading models...
          </div>
        )}
        {options !== null && (
          <div
            aria-label="Model"
            style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
          >
            {options.map((o) => {
              const on = o.value === selected;
              return (
                <Pressable
                  key={o.value}
                  data-id={`model-option-${o.value}`}
                  aria-label={o.displayName}
                  aria-pressed={on}
                  onPress={() => {
                    if (!on) apply(withModel(current, o));
                  }}
                  style={{
                    padding: '9px 12px',
                    borderRadius: 12,
                    background: on ? v('accentSoft') : 'transparent',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  <span style={{ fontWeight: 600, fontSize: 14 }}>
                    {o.displayName}
                  </span>
                  {o.description !== undefined && (
                    <span style={{ fontSize: 12.5, color: v('muted') }}>
                      {o.description}
                    </span>
                  )}
                </Pressable>
              );
            })}
          </div>
        )}
        {levels.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <span style={{ fontSize: 12.5, color: v('muted') }}>Effort</span>
            <div
              data-id="effort-options"
              style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}
            >
              <Chip
                data-id="effort-default"
                label="Default"
                on={current.effort === undefined}
                onPress={() => {
                  const { effort: _e, ...rest } = current;
                  apply(rest);
                }}
              />
              {levels.map((l) => (
                <Chip
                  key={l}
                  data-id={`effort-${l}`}
                  label={l}
                  on={current.effort === l}
                  onPress={() => {
                    apply({ ...current, effort: l });
                  }}
                />
              ))}
            </div>
          </div>
        )}
        {options !== null && frame.ultracode && (
          <Pressable
            data-id="ultracode-toggle"
            aria-label="Ultracode"
            aria-pressed={current.ultracode === true}
            onPress={() => {
              apply({ ...current, ultracode: current.ultracode !== true });
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              padding: '4px 0',
            }}
          >
            <span style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
              <span style={{ fontWeight: 600, fontSize: 14 }}>Ultracode</span>
              <span style={{ fontSize: 12.5, color: v('muted') }}>
                Lets Claude plan and run multi-agent workflows.
              </span>
            </span>
            <span
              aria-hidden="true"
              style={{
                width: 38,
                height: 22,
                borderRadius: 11,
                background:
                  current.ultracode === true ? v('accent') : v('line'),
                position: 'relative',
                flexShrink: 0,
              }}
            >
              <span
                style={{
                  position: 'absolute',
                  top: 3,
                  left: current.ultracode === true ? 19 : 3,
                  width: 16,
                  height: 16,
                  borderRadius: 8,
                  background: v('surface'),
                }}
              />
            </span>
          </Pressable>
        )}
        {pending !== undefined && (
          <div
            data-id="model-picker-pending"
            style={{ fontSize: 13, color: v('muted'), lineHeight: 1.4 }}
          >
            {pending}
          </div>
        )}
        {note !== null && (
          <div
            data-id="model-picker-note"
            style={{ fontSize: 13, color: v('del'), lineHeight: 1.4 }}
          >
            {note}
          </div>
        )}
        <div style={{ fontSize: 12, color: v('muted') }}>{frame.footer}</div>
      </div>
    </Modal>
  );
}
