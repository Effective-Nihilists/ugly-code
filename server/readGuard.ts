/**
 * Who may read what through the framework's generic data routes
 * (`storeGetDoc` / `storeGetDocs` / `storeGetQuery` over HTTP and the socket,
 * and live `trackDoc` / `trackDocs` subscriptions).
 *
 * Without an app guard the `storeGet*` routes only check that the caller is
 * signed in, so any account could list every user's agent transcripts
 * (`codingSessionMessage`: file contents and command output from the user's
 * machine), prompts, sessions, recent project paths and settings.
 *
 * The client reads four collections generically, all live through
 * `trackDocs`, where the framework forces `filter.userId` to the session
 * user because their `trackKeys` include `userId`:
 * `codingSession`, `codingSessionMessage`, `codingInteraction`, `recentProject`.
 * The guard allows those only when the request is scoped to the caller's own
 * `userId`, and allows a single-doc read (the framework checks each live
 * delta and frame this way) only for the caller's own row. Everything else in
 * this app's collections is refused. Framework collections fall through to
 * the framework's own rules.
 */
import type { ReadAccessInput } from 'ugly-app/server';
import type { CollectionDef } from 'ugly-app/shared';
import { collections } from '../shared/collections';

export interface ReadGuardDb {
  getDoc<T>(collection: CollectionDef<T>, id: string): Promise<T | null>;
}

const OWN_ROWS = [
  'codingSession',
  'codingSessionMessage',
  'codingInteraction',
  'recentProject',
] as const;
type OwnRows = (typeof OWN_ROWS)[number];
const isOwnRows = (c: string): c is OwnRows =>
  (OWN_ROWS as readonly string[]).includes(c);

/** Session owners never change, so a known owner can be remembered. */
const OWNER_CACHE_MAX = 2000;

export function createCodeReadGuard(
  getDb: () => ReadGuardDb,
): (input: ReadAccessInput) => Promise<boolean> {
  const sessionOwners = new Map<string, string>();

  const sessionOwner = async (sessionId: string): Promise<string | null> => {
    const known = sessionOwners.get(sessionId);
    if (known !== undefined) return known;
    const row = await getDb().getDoc(collections.codingSession, sessionId);
    if (!row) return null;
    if (sessionOwners.size >= OWNER_CACHE_MAX) sessionOwners.clear();
    sessionOwners.set(sessionId, row.userId);
    return row.userId;
  };

  const rowOwner = async (
    collection: OwnRows,
    id: string,
  ): Promise<string | null> => {
    const row = await getDb().getDoc<{ userId: string }>(
      collections[collection],
      id,
    );
    return row?.userId ?? null;
  };

  const ownsDoc = async (
    collection: OwnRows,
    id: string,
    userId: string,
  ): Promise<boolean> => {
    if (collection === 'codingSession') {
      return (await sessionOwner(id)) === userId;
    }
    if (collection === 'codingSessionMessage') {
      // Streaming rows are relayed as transient frames that are never
      // persisted, so the row may not exist; their id is `<sessionId>:<seq>`.
      const cut = id.lastIndexOf(':');
      if (cut > 0 && (await sessionOwner(id.slice(0, cut))) === userId) {
        return true;
      }
    }
    return (await rowOwner(collection, id)) === userId;
  };

  return async (input) => {
    const { collection, operation, userId } = input;
    if (!(collection in collections)) return true;
    if (!userId || !isOwnRows(collection)) return false;
    if (operation === 'docs') return input.filter?.userId === userId;
    if (operation === 'doc') {
      return typeof input.id === 'string' && input.id !== ''
        ? ownsDoc(collection, input.id, userId)
        : false;
    }
    return false;
  };
}
