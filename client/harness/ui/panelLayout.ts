import { z } from 'zod';

const key = 'ugly-code.panel-order';
const layout = z.object({ savedAt: z.number(), ids: z.array(z.string()) });
export type PanelLayout = z.infer<typeof layout>;

export function readPanelLayout(computerId?: string): PanelLayout {
  try {
    return layout.parse(
      JSON.parse(
        localStorage.getItem(computerId ? key + '.' + computerId : key) ??
          'null',
      ),
    );
  } catch {
    return { savedAt: 0, ids: [] };
  }
}

export function savePanelLayout(
  ids: string[],
  computerId?: string,
): PanelLayout {
  const next = { savedAt: Date.now(), ids };
  try {
    localStorage.setItem(
      computerId ? key + '.' + computerId : key,
      JSON.stringify(next),
    );
  } catch {
    // The current panel can still be reordered when storage is disabled.
  }
  return next;
}
