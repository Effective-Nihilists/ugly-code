import { native } from 'ugly-app/native';
import { withTimeout } from './withTimeout';

type Request = Parameters<typeof native.task.ensure>[0];
export interface UpgradeWait {
  force?: () => void;
  stopping?: boolean;
  unsupported?: boolean;
}

// Studio retries the upgrade when the old task checkpoints. Observe that
// handover instead of repeatedly asking it to shut down.
export class PendingUpgrade extends Error {
  constructor(private request: Request) {
    super('Waiting for the previous task to finish.');
  }

  async wait(
    owns: (id: string, alias?: string) => boolean,
    show: (state: UpgradeWait) => void,
    dead: () => boolean,
  ) {
    const { id } = this.request;
    const choice = { force: false };
    let instance: string | undefined;
    let presented: 'force' | 'unsupported' | 'unknown' | undefined;
    show({});
    while (!dead()) {
      const task = (await withTimeout(native.task.enum(), 5000)).find(
        (t) => t.id === id,
      );
      if (
        dead() ||
        !task?.draining ||
        !task.instanceId ||
        (instance && task.instanceId !== instance)
      )
        return;
      instance = task.instanceId;
      const allowed = owns(id, task.taskAlias);
      // The host may predate instance-scoped force upgrades.
      const canForce =
        'canForceUpgrade' in task && task.canForceUpgrade === true;
      if (choice.force && allowed && canForce) {
        try {
          const request = { ...this.request, forceUpgradeInstanceId: instance };
          await withTimeout(native.task.ensure(request), 30000);
        } catch (e) {
          // A normal completion can win the race with the user's click.
          const current = (await withTimeout(native.task.enum(), 5000)).find(
            (t) => t.id === id,
          );
          if (current?.instanceId === instance) throw e;
        }
        return;
      }
      const mode = !allowed ? 'unknown' : canForce ? 'force' : 'unsupported';
      if (presented !== mode) {
        presented = mode;
        if (mode === 'force')
          show({
            force: () => {
              if (dead() || choice.force) return;
              choice.force = true;
              show({ stopping: true });
            },
          });
        else show({ unsupported: mode === 'unsupported' });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 500));
    }
  }
}

export async function ensureProxyTask(request: Request) {
  try {
    await native.task.ensure(request);
  } catch (error) {
    if (
      String(error).includes('Task upgrade deferred until shutdown completes')
    )
      throw new PendingUpgrade(request);
    throw error;
  }
}
