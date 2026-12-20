// The DB half of RelayDeps, shared by the Node and Workers entries.
import type { TypedDB } from 'ugly-app/server';
import { dbDefaults } from 'ugly-app/shared';
import { collections, type HarnessComputer } from '../shared/collections';
import type { ComputerRow, RelayDeps } from './remoteRelay';

export function computerDbDeps(
  getDb: () => TypedDB,
): Pick<
  RelayDeps,
  'getComputer' | 'putComputer' | 'deleteComputer' | 'listComputers'
> {
  const toRow = (d: HarnessComputer): ComputerRow => ({
    _id: d._id,
    userId: d.userId,
    name: d.name,
    lastSeen: d.lastSeen,
    ...(d.health !== undefined ? { health: d.health } : {}),
    ...(d.away !== undefined ? { away: d.away } : {}),
    ...(d.offlineNotifiedAt !== undefined
      ? { offlineNotifiedAt: d.offlineNotifiedAt }
      : {}),
  });
  return {
    async getComputer(id) {
      const d = await getDb().getDoc(collections.harnessComputer, id);
      return d ? toRow(d) : null;
    },
    async putComputer(row) {
      const doc: HarnessComputer = { ...row, ...dbDefaults() };
      await getDb().setDoc(collections.harnessComputer, doc);
    },
    async deleteComputer(id) {
      await getDb().deleteDoc(collections.harnessComputer, id);
    },
    async listComputers(userId) {
      const docs: HarnessComputer[] = await getDb().getDocs(
        collections.harnessComputer,
        { userId },
      );
      return docs.map(toRow);
    },
  };
}
