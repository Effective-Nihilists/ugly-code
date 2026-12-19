// Read-only JSON tree: colour-coded values, objects and arrays fold open and shut.
// The top two levels start open; big containers show their first 200 children and a
// "Show more" button.
import React from 'react';
import { Pressable } from 'ugly-app/client';
import { MONO, v } from './theme';

const CHUNK = 200;
const OPEN_DEPTH = 2;

const COLOR = {
  key: 'var(--h-json-key)',
  string: 'var(--h-json-string)',
  number: 'var(--h-json-number)',
  literal: 'var(--h-json-literal)',
};

/** Palette for the tree, as CSS variables (light and dark). */
export function jsonTreeVars(dark: boolean): React.CSSProperties {
  const c = dark
    ? {
        key: '#9CC3FF',
        string: '#8FD6A8',
        number: '#F5B97A',
        literal: '#D8A6FF',
      }
    : {
        key: '#1F55B8',
        string: '#157A3A',
        number: '#A1430A',
        literal: '#7A35B5',
      };
  // CSS custom properties are not in CSSProperties' keys; build the object, then return it.
  const vars: Record<string, string> = {
    '--h-json-key': c.key,
    '--h-json-string': c.string,
    '--h-json-number': c.number,
    '--h-json-literal': c.literal,
  };
  return vars;
}

function Scalar({ value }: { value: unknown }): React.ReactElement {
  if (typeof value === 'string')
    return (
      <span
        style={{
          color: COLOR.string,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
        }}
      >
        {JSON.stringify(value)}
      </span>
    );
  if (typeof value === 'number')
    return <span style={{ color: COLOR.number }}>{String(value)}</span>;
  return (
    <span style={{ color: COLOR.literal }}>
      {value === null ? 'null' : JSON.stringify(value)}
    </span>
  );
}

function isContainer(
  value: unknown,
): value is Record<string, unknown> | unknown[] {
  return typeof value === 'object' && value !== null;
}

function Node({
  name,
  value,
  depth,
  path,
}: {
  name: string | null;
  value: unknown;
  depth: number;
  path: string;
}): React.ReactElement {
  const [open, setOpen] = React.useState(depth < OPEN_DEPTH);
  const [shown, setShown] = React.useState(CHUNK);
  const label =
    name === null ? null : (
      <span style={{ color: COLOR.key }}>{`${name}: `}</span>
    );
  if (!isContainer(value)) {
    return (
      <div style={{ paddingLeft: 18 }}>
        {label}
        <Scalar value={value} />
      </div>
    );
  }
  const arr = Array.isArray(value);
  const entries: [string, unknown][] = arr
    ? value.map((x, i) => [String(i), x])
    : Object.entries(value);
  const [l, r] = arr ? ['[', ']'] : ['{', '}'];
  const summary = arr
    ? `${entries.length} item${entries.length === 1 ? '' : 's'}`
    : `${entries.length} key${entries.length === 1 ? '' : 's'}`;
  return (
    <div>
      <Pressable
        data-id={`json-toggle-${path}`}
        aria-label={`${open ? 'Collapse' : 'Expand'} ${name ?? 'root'}`}
        aria-expanded={open}
        onPress={() => {
          setOpen((o) => !o);
        }}
        style={{
          display: 'flex',
          alignItems: 'baseline',
          gap: 4,
          textAlign: 'left',
          color: v('text'),
        }}
      >
        <span
          style={{
            width: 14,
            flexShrink: 0,
            color: v('muted'),
            userSelect: 'none',
          }}
        >
          {open ? '▾' : '▸'}
        </span>
        <span>
          {label}
          {l}
          {!open && (
            <span style={{ color: v('muted') }}>{` ${summary} ${r}`}</span>
          )}
        </span>
      </Pressable>
      {open && (
        <div
          style={{
            paddingLeft: 14,
            borderLeft: `1px solid ${v('line')}`,
            marginLeft: 6,
          }}
        >
          {entries.slice(0, shown).map(([k, x]) => (
            <Node
              key={k}
              name={arr ? null : JSON.stringify(k)}
              value={x}
              depth={depth + 1}
              path={`${path}.${k}`}
            />
          ))}
          {entries.length > shown && (
            <Pressable
              data-id={`json-more-${path}`}
              aria-label={`Show more of ${name ?? 'root'}`}
              onPress={() => {
                setShown((n) => n + CHUNK);
              }}
              style={{ paddingLeft: 18, color: v('accent'), textAlign: 'left' }}
            >
              {`Show ${Math.min(CHUNK, entries.length - shown)} more`}
            </Pressable>
          )}
        </div>
      )}
      {open && <div style={{ paddingLeft: 18 }}>{r}</div>}
    </div>
  );
}

export function JsonTree({ value }: { value: unknown }): React.ReactElement {
  return (
    <div
      data-id="json-tree"
      style={{
        fontFamily: MONO,
        fontSize: 12.5,
        lineHeight: 1.65,
        color: v('text'),
      }}
    >
      <Node name={null} value={value} depth={0} path="root" />
    </div>
  );
}
