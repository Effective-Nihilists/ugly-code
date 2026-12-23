import { z } from 'zod';
import { native, taskEntryUrl } from 'ugly-app/native';
import { PROD_ORIGIN } from '../../../shared/harness/remote';

const owner = z.object({ origin: z.literal(PROD_ORIGIN) });
const index = 'harness-index';

// Older Studio boot records kept the account origin but not the task origin.
// Only attach to the exact registered production bundle. Let Studio update
// its own boot record so an active phone link keeps its normal drain policy.
export async function recoverLegacyIndex(
  error: unknown,
  build: string,
): Promise<void> {
  if (
    !String(error).includes('Task belongs to another origin') ||
    window.location.origin !== PROD_ORIGIN ||
    !/^\d{10,}$/.test(build)
  )
    throw error;
  const lookup = async () => {
    const t = (await native.task.enum()).find((t) => t.id === index);
    if (
      !t?.boot ||
      t.kind !== index ||
      t.origin !== '' ||
      !owner.safeParse(t.params).success ||
      !t.buildId ||
      !/^\d{10,}$/.test(t.buildId) ||
      BigInt(t.buildId) > BigInt(build) ||
      t.entry !== taskEntryUrl(index, t.buildId, PROD_ORIGIN)
    )
      throw error;
    return t;
  };
  const current = await lookup();
  if (current.buildId === build) return;
  const updated = await native.task.updateBoot(
    index,
    taskEntryUrl(index, build, PROD_ORIGIN),
  );
  if (!updated.ok)
    throw new Error(
      'Studio could not update the session index. Check the desktop connection and retry.',
    );
  for (let i = 0; i < 100; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    const task = (await native.task.enum()).find((t) => t.id === index);
    if (!task || task.status === 'exited' || task.buildId !== build) continue;
    if (
      task.origin === PROD_ORIGIN &&
      task.kind === index &&
      task.entry === taskEntryUrl(index, build, PROD_ORIGIN)
    )
      return;
    await lookup();
    return;
  }
  throw new Error(
    'Studio is still updating the session index. Retry in a moment.',
  );
}
