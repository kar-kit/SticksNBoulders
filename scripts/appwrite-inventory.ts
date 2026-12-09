import type { Functions, Storage, TablesDB } from "node-appwrite";
import { listAll } from "../appwrite/schema/list-all";

/**
 * What appwrite:reset would delete, read in full. The reset used to make three
 * unlimited list calls, which return 25 items each. A table past the 25th was
 * left out of the delete plan and, because the pre-delete backup is told which
 * tables to dump from the same list, out of the backup too: the one table the
 * "dump everything first" promise did not cover.
 */
export async function readResetInventory(
  db: Pick<TablesDB, "list" | "listTables">,
  storage: Pick<Storage, "listBuckets">,
  functions: Pick<Functions, "list">,
  databaseId: string,
) {
  const databases = await listAll("databases", (queries) => db.list({ queries }), (r) => r.databases);
  const exists = databases.some((d) => d.$id === databaseId);
  const tables = exists
    ? await listAll("tables", (queries) => db.listTables({ databaseId, queries }), (r) => r.tables)
    : [];
  const buckets = await listAll("buckets", (queries) => storage.listBuckets({ queries }), (r) => r.buckets);
  const fns = await listAll("functions", (queries) => functions.list({ queries }), (r) => r.functions);
  return { exists, tables, buckets, fns };
}
