import { z } from 'zod';

const key = 'ugly-code.panel-order';
const layout = z.object({ savedAt: z.number(), ids: z.array(z.string()) });
export type PanelLayout = z.infer<typeof layout>;

export function readPanelLayout(): PanelLayout {
  try {
    return layout.parse(JSON.parse(localStorage.getItem(key) ?? 'null'));
  } catch {
    return { savedAt: 0, ids: [] };
  }
}

export function savePanelLayout(ids: string[]): PanelLayout {
  const next = { savedAt: Date.now(), ids };
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    // The current panel can still be reordered when storage is disabled.
  }
  return next;
}
