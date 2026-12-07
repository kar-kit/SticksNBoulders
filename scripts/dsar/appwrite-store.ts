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
import { isToleratedMissingTable } from "../optional-tables";
import { pageAll, pageQueries } from "./paging";
import type { DsarStore, Removal, StoredAccount, StoredFile, StoredMembership, StoredRow } from "./store";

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

export function toStoredFile(f: Models.File): StoredFile {
  return {
    $id: f.$id,
    bucketId: f.bucketId,
    $permissions: f.$permissions,
    $createdAt: f.$createdAt,
    $updatedAt: f.$updatedAt,
    name: f.name,
    mimeType: f.mimeType,
    sizeOriginal: f.sizeOriginal,
    chunksTotal: f.chunksTotal,
    chunksUploaded: f.chunksUploaded,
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
  // Download only, which streams. Listing pages through ./paging instead.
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
      const identities = await pageAll(
        async (request) => {
          const page = await users.listIdentities({
            queries: [Query.equal("userId", userId), ...pageQueries(request, false)],
          });
          return { total: page.total, items: page.identities };
        },
        (i) => i.$id,
        "identities",
      );
      return toStoredAccount(
        user,
        identities.map((i) => ({ provider: i.provider, providerEmail: i.providerEmail })),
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
        let rows: StoredRow[];
        try {
          rows = await pageAll(
            async (request) => {
              // ttl 0: a DSAR that reads a cached page misses yesterday's session.
              const page = await db.listRows({
                databaseId,
                tableId,
                queries: [Query.equal(column, [...ids]), ...pageQueries(request, true)],
                ttl: 0,
              });
              return { total: page.total, items: page.rows.map(toStoredRow) };
            },
            (row) => row.$id,
            `${tableId}.${column}`,
          );
        } catch (error) {
          // A table the schema has and this instance does not yet (v30): no rows.
          if (isToleratedMissingTable(tableId, error)) continue;
          throw error;
        }
        out.push(...rows);
      }
      return out;
    },

    async filesIn(bucketId) {
      return pageAll(
        async (request) => {
          const page = await storage.listFiles({ bucketId, queries: pageQueries(request, false) });
          return { total: page.total, items: page.files.map(toStoredFile) };
        },
        (file) => file.$id,
        `bucket ${bucketId}`,
      );
    },

    download: (bucketId, fileId) => files.download(bucketId, fileId),

    async membershipsOfUser(userId) {
      try {
        return await pageAll(
          async (request) => {
            const page = await users.listMemberships({ userId, queries: pageQueries(request, false) });
            return { total: page.total, items: page.memberships.map(toMembership) };
          },
          (m) => m.$id,
          "user memberships",
        );
      } catch (error) {
        if (notFound(error)) return [];
        throw error;
      }
    },

    async membersOfTeam(teamId) {
      try {
        return await pageAll(
          async (request) => {
            const page = await teams.listMemberships({ teamId, queries: pageQueries(request, false) });
            return { total: page.total, items: page.memberships.map(toMembership) };
          },
          (m) => m.$id,
          `team ${teamId}`,
        );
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
