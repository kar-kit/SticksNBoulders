/**
 * The Appwrite half of the DSAR scripts: ./store.ts spelt in node-appwrite.
 *
 * In scripts/ for the reason scripts/backup-driver.ts is: it runs with an API
 * key and deletes rows, and the write-helper guard exempts scripts because
 * they are reviewed as scripts. It never stamps a new permission except the
 * template stamp the policy itself computes (./scope.ts anonymisePatch).
 */
import { AppwriteException, Query, Storage, TablesDB, Teams, Users, type Client, type Models } from "node-appwrite";
import { appwriteBucketSource } from "../backup-driver";
import type { DsarStore, Removal, StoredAccount, StoredFile, StoredMembership, StoredRow } from "./store";

const PAGE = 100;
/** Ids per IN query: each is up to 36 characters and a query string caps out. */
const IDS_PER_QUERY = 100;

const notFound = (error: unknown) => error instanceof AppwriteException && error.code === 404;

async function idempotent(run: () => Promise<unknown>): Promise<Removal> {
  try {
    await run();
    return "removed";
  } catch (error) {
    if (notFound(error)) return "absent";
    throw error;
  }
}

/** Keeps the data columns and the four `$` fields a DSAR needs; drops Appwrite's internals. */
export function toStoredRow(row: Models.DefaultRow): StoredRow {
  const out: StoredRow = {
    $id: row.$id,
    $permissions: row.$permissions,
    $createdAt: row.$createdAt,
    $updatedAt: row.$updatedAt,
  };
  for (const [key, value] of Object.entries(row)) if (!key.startsWith("$")) out[key] = value;
  return out;
}

/** The allowlist. `password`, `hash` and `hashOptions` never get past this. */
export function toStoredAccount(
  user: Models.User<Models.Preferences>,
  identities: Array<{ provider: string; providerEmail: string }>,
): StoredAccount {
  return {
    $id: user.$id,
    $createdAt: user.$createdAt,
    $updatedAt: user.$updatedAt,
    name: user.name,
    email: user.email,
    phone: user.phone,
    emailVerification: user.emailVerification,
    phoneVerification: user.phoneVerification,
    status: user.status,
    labels: user.labels ?? [],
    prefs: (user.prefs ?? {}) as Record<string, unknown>,
    registration: user.registration,
    passwordUpdate: user.passwordUpdate,
    accessedAt: user.accessedAt,
    mfa: user.mfa,
    identities,
  };
}

function toMembership(m: Models.Membership): StoredMembership {
  return {
    $id: m.$id,
    teamId: m.teamId,
    userId: m.userId,
    userName: m.userName,
    roles: m.roles,
    joined: m.joined,
    confirmed: m.confirm,
  };
}

export interface StoreOptions {
  databaseId: string;
  endpoint: string;
  projectId: string;
  apiKey: string;
}

export function appwriteDsarStore(client: Client, options: StoreOptions): DsarStore {
  const db = new TablesDB(client);
  const users = new Users(client);
  const teams = new Teams(client);
  const storage = new Storage(client);
  const { databaseId } = options;
  const files = appwriteBucketSource(storage, { ...options, bucketIds: [] });

  return {
    databaseId,
    rowReader: db,

    async account(userId) {
      let user: Models.User<Models.Preferences>;
      try {
        user = await users.get({ userId });
      } catch (error) {
        if (notFound(error)) return null;
        throw error;
      }
      // Per user, as the backup reads them: the global identity list carries
      // provider tokens, and this query is the narrowest one that answers.
      const found = await users.listIdentities({ queries: [Query.equal("userId", userId), Query.limit(100)] });
      return toStoredAccount(
        user,
        found.identities.map((i) => ({ provider: i.provider, providerEmail: i.providerEmail })),
      );
    },

    async displayName(userId) {
      try {
        const name = (await users.get({ userId })).name?.trim();
        return name || null;
      } catch (error) {
        if (notFound(error)) return null;
        throw error;
      }
    },

    async rowsWhere(tableId, column, values) {
      const out: StoredRow[] = [];
      for (let i = 0; i < values.length; i += IDS_PER_QUERY) {
        const ids = values.slice(i, i + IDS_PER_QUERY);
        let cursor: string | null = null;
        for (;;) {
          const queries = [Query.equal(column, [...ids]), Query.orderAsc("$id"), Query.limit(PAGE)];
          if (cursor) queries.push(Query.cursorAfter(cursor));
          // ttl 0: a DSAR that reads a cached page misses yesterday's session.
          const page = await db.listRows({ databaseId, tableId, queries, ttl: 0 });
          if (page.rows.length === 0) break;
          out.push(...page.rows.map(toStoredRow));
          cursor = page.rows[page.rows.length - 1].$id;
        }
      }
      return out;
    },

    async filesIn(bucketId) {
      const out: StoredFile[] = [];
      let cursor: string | null = null;
      for (;;) {
        const page = await files.filePage(bucketId, cursor, PAGE);
        if (page.files.length === 0) break;
        out.push(...page.files);
        cursor = page.files[page.files.length - 1].$id;
      }
      return out;
    },

    download: (bucketId, fileId) => files.download(bucketId, fileId),

    async membershipsOfUser(userId) {
      try {
        // Appwrite lists 25 unless told otherwise; nobody here is in 100 teams.
        const result = await users.listMemberships({ userId, queries: [Query.limit(100)] });
        return result.memberships.map(toMembership);
      } catch (error) {
        if (notFound(error)) return [];
        throw error;
      }
    },

    async membersOfTeam(teamId) {
      try {
        const result = await teams.listMemberships({ teamId, queries: [Query.limit(100)] });
        return result.memberships.map(toMembership);
      } catch (error) {
        if (notFound(error)) return null;
        throw error;
      }
    },

    removeRow: (tableId, rowId) => idempotent(() => db.deleteRow({ databaseId, tableId, rowId })),
    patchRow: (tableId, rowId, data, permissions) =>
      idempotent(() => db.updateRow({ databaseId, tableId, rowId, data, permissions })),
    removeFile: (bucketId, fileId) => idempotent(() => storage.deleteFile({ bucketId, fileId })),
    removeMembership: (teamId, membershipId) => idempotent(() => teams.deleteMembership({ teamId, membershipId })),
    removeTeam: (teamId) => idempotent(() => teams.delete({ teamId })),
    removeAccount: (userId) => idempotent(() => users.delete({ userId })),
  };
}
