// The desktop proxy is the single writer for a session. Update the small
// pending list synchronously so a turn cannot drain it between save and ack.
import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { HarnessKind } from '../../../shared/harness/types';

export interface QueueStore {
  read(id: string): string[];
  write(id: string, pending: readonly string[]): void;
}

export function queueStore(home: string, harness: HarnessKind): QueueStore {
  const dir = join(home, '.ugly-code', 'pending', harness);
  const path = (id: string) => {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id))
      throw new Error('Invalid session id.');
    return join(dir, id + '.json');
  };
  return {
    read(id) {
      try {
        return z
          .array(z.string())
          .parse(JSON.parse(readFileSync(path(id), 'utf8')));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw new Error('Unable to read queued messages on this computer.');
      }
    },
    write(id, pending) {
      const file = path(id);
      if (!pending.length) {
        rmSync(file, { force: true });
        return;
      }
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const temp = file + '.' + randomUUID();
      try {
        writeFileSync(temp, JSON.stringify(pending), {
          mode: 0o600,
          flag: 'wx',
        });
        renameSync(temp, file);
      } finally {
        rmSync(temp, { force: true });
      }
    },
  };
}
