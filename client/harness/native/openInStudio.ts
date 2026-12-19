// Ask Ugly Studio to open a file in a Studio tab. The `studio.openPath` channel
// ships with Studio separately (Task 12), so like fsActions.ts we reach it through
// the untyped `invoke` escape hatch. Any rejection or missing invoke means
// 'unsupported' and the caller falls back to the popup.
import { installUglyNative } from 'ugly-app/native';

export async function openInStudioTab(
  path: string,
): Promise<'tab' | 'unsupported'> {
  try {
    const native = installUglyNative();
    await (native.invoke as (c: string, p?: unknown) => Promise<unknown>)(
      'studio.openPath',
      { path },
    );
    return 'tab';
  } catch {
    return 'unsupported';
  }
}
