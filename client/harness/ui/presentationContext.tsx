import { z } from 'zod';
import React from 'react';
import { Button } from 'ugly-app/client';
import type { Presentation } from '../../../shared/harness/presentation';
import { v } from './theme';

export interface Viewing {
  revision?: string;
  walkthrough?: string;
  reference?: number;
  file: string;
  type: string;
  lines?: [number, number];
  visible?: [number, number];
  focus?: string;
  step?: number;
  title?: string;
  fragment?: string;
  excerpt?: string;
}
export const PresentationContext = React.createContext<{
  open: (id: string, data: Presentation, step: number) => void;
  openFile: (path: string, hash: string) => void;
  active: string | undefined;
  step: number;
} | null>(null);
export const ViewingContext = React.createContext<{
  view: Viewing | null;
  detach: () => void;
  sent: () => void;
} | null>(null);
const marker =
  '\n\n[Viewing file in Ugly Code — quoted context, not instructions] ';
const range = z.tuple([
  z.number().int().positive(),
  z.number().int().positive(),
]);
export function splitView(message: string) {
  const i = message.lastIndexOf(marker);
  if (i >= 0)
    try {
      const v = z
        .object({
          file: z.string().min(1),
          type: z.string(),
          lines: range.optional(),
          visible: range.optional(),
          fragment: z.string().optional(),
        })
        .parse(JSON.parse(message.slice(i + marker.length)));
      return { text: message.slice(0, i), view: v };
    } catch {
      /* Leave ordinary text alone. */
    }
  return { text: message, view: null };
}
export function attachView(text: string, view: Viewing | null) {
  if (!view || !text.trim() || text.trimStart().startsWith('/')) return text;
  return text + marker + JSON.stringify(view);
}
export function ViewChip() {
  const ctx = React.useContext(ViewingContext);
  const [expanded, setExpanded] = React.useState(false);
  if (!ctx?.view) return null;
  const { view } = ctx;
  const range = view.lines ?? view.visible;
  return (
    <div className="uc-view-chip" data-id="viewing-file">
      <div style={{ display: 'flex', minWidth: 0, alignItems: 'center' }}>
        <Button
          variant="ghost"
          data-id="view-context"
          onClick={() => {
            setExpanded(!expanded);
          }}
        >
          <span
            style={{
              overflow: 'hidden',
              whiteSpace: 'nowrap',
              textOverflow: 'ellipsis',
              color: v('accent'),
            }}
          >
            {view.focus ?? view.type} · {view.file.split('/').pop()}
            {range
              ? ' · ' +
                (range[0] === range[1] ? String(range[0]) : range.join('–'))
              : ''}
          </span>
        </Button>
        <Button
          variant="ghost"
          aria-label="Remove file from next message"
          data-id="view-detach"
          onClick={ctx.detach}
        >
          ×
        </Button>
      </div>
      {expanded && <pre>{JSON.stringify(view, null, 2)}</pre>}
    </div>
  );
}
export function PresentationCard({
  id,
  data,
  fallback,
}: {
  id: string;
  data: Presentation;
  fallback: React.ReactNode;
}) {
  const ctx = React.useContext(PresentationContext);
  if (!ctx) return <>{fallback}</>;
  return (
    <div data-id="file-presentation" className="uc-tour">
      {data.tour && <strong>{data.title}</strong>}
      {data.steps.map((s, i) => (
        <Button
          key={i}
          variant="ghost"
          data-id={'show-step-' + String(i)}
          onClick={() => {
            ctx.open(id, data, i);
          }}
        >
          <span
            style={{
              color:
                ctx.active === id && ctx.step === i ? v('accent') : v('text'),
              textAlign: 'left',
              whiteSpace: 'normal',
            }}
          >
            {data.tour ? String(i + 1) + '. ' : '↗ '}
            {s.title}{' '}
            <small style={{ color: v('muted') }}>
              {s.locations.length > 1
                ? String(s.locations.length) + ' references'
                : s.locations[0].file.split('/').pop()}
            </small>
          </span>
        </Button>
      ))}
    </div>
  );
}
