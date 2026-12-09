/**
 * Deletes e2e fixture accounts and everything they wrote, under the three
 * locks in scripts/e2e-fixture-scope.ts.
 *
 * Used by `e2e:prune` (every stranded fixture on the instance) and by the
 * e2e runner's crash net (only the accounts that run created). Reaches all 16
 * tables in appwrite/schema through their person columns, and all four
 * buckets: a clip is reached through a deletable set's `video_file_id`, its
 * poster and proxy through the ids derived from the clip's
 * (appwrite/documents/poster.ts, proxy.ts) -- so a poster uploaded but never
 * pointed at goes too, and so does a proxy the clips:proxies timer made of a
 * fixture's clip while the e2e ran -- and a picture
 * through the owner's avatar namespace (appwrite/documents/avatar.ts).
 *
 * What it will not do, by design:
 *   - delete a row or file that also names, or grants access to, anyone who
 *     is not a fixture -- it is reported as skipped instead;
 *   - delete a global exercise, even one a fixture run created: it carries no
 *     owner, so nothing proves whose it is;
 *   - delete an account while anything of theirs is left behind or a read
 *     failed. The account is the only thing that ties a stranded row back to
 *     a fixture, so it stays until a later prune can finish the job.
 */
import { AppwriteException, Query, Storage, TablesDB, Teams, Users, type Client } from "node-appwrite";
import { schema } from "../appwrite/schema";
import { isToleratedMissingTable } from "./optional-tables";
import { circleTeamId } from "../appwrite/documents/circle";
import { AVATAR_BUCKET, isOwnAvatarFileId } from "../appwrite/documents/avatar";
import { POSTER_BUCKET, posterIdFor } from "../appwrite/documents/poster";
import { PROXY_BUCKET, proxyIdFor } from "../appwrite/documents/proxy";
import { isFixtureEmail, mayDeleteRow, permissionsOwnedByFixtures, personColumnsOf } from "./e2e-fixture-scope";
import { pageAll, pageQueries } from "./dsar/paging";

const CLIP_BUCKET = "set_videos";

type Row = Record<string, unknown> & { $id: string };

export interface PurgeReport {
  userId: string;
  email: string;
  /** table or bucket -> how many were (or would be) deleted */
  removed: Record<string, number>;
  /** what was left alone, and why */
  skipped: string[];
  errors: string[];
  /** true once the account is gone; false in report mode or when held back */
  accountRemoved: boolean;
}

const notFound = (error: unknown) => error instanceof AppwriteException && error.code === 404;

export async function purgeFixtureUsers(
  client: Client,
  databaseId: string,
  targets: ReadonlyArray<{ $id: string; email: string }>,
  options: { apply: boolean },
): Promise<PurgeReport[]> {
  // Lock 1, again, at the last moment: whatever the caller passed, nothing
  // without a fixture address is ever in scope.
  const inScope = targets.filter((t) => isFixtureEmail(t.email));
  const fixtureIds = new Set(inScope.map((t) => t.$id));
  const db = new TablesDB(client);
  const storage = new Storage(client);
  const teams = new Teams(client);
  const users = new Users(client);

  // Every list pages by the rule in scripts/dsar/paging.ts: cursor while the
  // last id can be one, offset after that, and never done on a short page
  // before holding `total`. set_reviews and thread_reads ids are 41 to 44
  // characters, which Appwrite refuses as a cursor (general_query_invalid).
  // Everything is read before anything is deleted, so offsets cannot shift.
  const listAll = (tableId: string, column: string, value: string): Promise<Row[]> =>
    pageAll(
      async (request) => {
        const queries = [Query.equal(column, value), ...pageQueries(request, true)];
        try {
          const page = await db.listRows({ databaseId, tableId, queries, ttl: 0 });
          return { total: page.total, items: page.rows as unknown as Row[] };
        } catch (error) {
          // A table the schema has and this instance does not yet (v30): no rows.
          if (isToleratedMissingTable(tableId, error)) return { total: 0, items: [] as Row[] };
          throw error;
        }
      },
      (row) => row.$id,
      `${tableId}.${column}`,
    );

  // The avatars bucket is small (one picture per person), so one listing
  // serves every account.
  let avatarFiles: Array<{ $id: string; $permissions: unknown }> | null = null;
  const avatars = async () => {
    if (avatarFiles) return avatarFiles;
    const found = await pageAll(
      async (request) => {
        const page = await storage.listFiles({ bucketId: AVATAR_BUCKET, queries: pageQueries(request, false) });
        return { total: page.total, items: page.files.map((f) => ({ $id: f.$id, $permissions: f.$permissions as unknown })) };
      },
      (file) => file.$id,
      `bucket ${AVATAR_BUCKET}`,
    );
    avatarFiles = found;
    return found;
  };

  const reports: PurgeReport[] = [];
  for (const user of inScope) {
    const report: PurgeReport = { userId: user.$id, email: user.email, removed: {}, skipped: [], errors: [], accountRemoved: false };
    const count = (key: string) => (report.removed[key] = (report.removed[key] ?? 0) + 1);

    // --- rows -----------------------------------------------------------
    const doomed = new Map<string, Map<string, Row>>();
    for (const table of schema.tables) {
      const columns = personColumnsOf(table);
      for (const column of columns) {
        let rows: Row[];
        try {
          rows = await listAll(table.id, column, user.$id);
        } catch (error) {
          report.errors.push(`list ${table.id}.${column}: ${String(error)}`);
          continue;
        }
        for (const row of rows) {
          const verdict = mayDeleteRow(row, columns, fixtureIds);
          if (!verdict.ok) {
            report.skipped.push(`${table.id}/${row.$id}: ${verdict.reason}`);
            continue;
          }
          const mine = doomed.get(table.id) ?? new Map<string, Row>();
          mine.set(row.$id, row);
          doomed.set(table.id, mine);
        }
      }
    }

    // --- files, found before the rows that point at them go ------------
    const clipIds = new Set<string>();
    for (const set of doomed.get("sets")?.values() ?? []) {
      if (typeof set.video_file_id === "string" && set.video_file_id) clipIds.add(set.video_file_id);
    }
    const files: Array<{ bucketId: string; fileId: string }> = [];
    const candidates = [...clipIds].flatMap((clipId) => {
      const posterId = posterIdFor(clipId);
      const proxyId = proxyIdFor(clipId);
      return [
        { bucketId: CLIP_BUCKET, fileId: clipId },
        ...(posterId ? [{ bucketId: POSTER_BUCKET, fileId: posterId }] : []),
        ...(proxyId ? [{ bucketId: PROXY_BUCKET, fileId: proxyId }] : []),
      ];
    });
    for (const { bucketId, fileId } of candidates) {
      try {
        const file = await storage.getFile({ bucketId, fileId });
        const verdict = permissionsOwnedByFixtures(file.$permissions, fixtureIds);
        if (verdict.ok) files.push({ bucketId, fileId });
        else report.skipped.push(`${bucketId}/${fileId}: ${verdict.reason}`);
      } catch (error) {
        // Fixture sets often name a file that was never uploaded, and most
        // clips have no poster.
        if (!notFound(error)) report.errors.push(`get ${bucketId}/${fileId}: ${String(error)}`);
      }
    }
    try {
      for (const file of await avatars()) {
        if (!isOwnAvatarFileId(user.$id, file.$id)) continue;
        const verdict = permissionsOwnedByFixtures(file.$permissions, fixtureIds);
        if (verdict.ok) files.push({ bucketId: AVATAR_BUCKET, fileId: file.$id });
        else report.skipped.push(`${AVATAR_BUCKET}/${file.$id}: ${verdict.reason}`);
      }
    } catch (error) {
      report.errors.push(`list ${AVATAR_BUCKET}: ${String(error)}`);
    }

    // --- delete ----------------------------------------------------------
    for (const file of files) {
      if (!options.apply) {
        count(file.bucketId);
        continue;
      }
      try {
        await storage.deleteFile(file);
        count(file.bucketId);
      } catch (error) {
        if (!notFound(error)) report.errors.push(`delete ${file.bucketId}/${file.fileId}: ${String(error)}`);
      }
    }
    for (const [tableId, rows] of doomed) {
      for (const rowId of rows.keys()) {
        if (!options.apply) {
          count(tableId);
          continue;
        }
        try {
          await db.deleteRow({ databaseId, tableId, rowId });
          count(tableId);
        } catch (error) {
          if (!notFound(error)) report.errors.push(`delete ${tableId}/${rowId}: ${String(error)}`);
        }
      }
    }

    // --- the circle, then the account -----------------------------------
    if (options.apply) {
      // The circle first: a team outliving its athlete is what makes rows
      // that referenced it unrestorable (prune-e2e-fixtures.mts header).
      await teams.delete({ teamId: circleTeamId(user.$id) }).catch((error) => {
        if (!notFound(error)) report.errors.push(`delete team ${circleTeamId(user.$id)}: ${String(error)}`);
      });
      const ownSkips = report.skipped.length > 0;
      if (report.errors.length === 0 && !ownSkips) {
        try {
          // Re-read rather than trust the caller's copy: the address is the
          // last lock, and it is checked against the server's answer.
          const fresh = await users.get({ userId: user.$id });
          if (isFixtureEmail(fresh.email)) {
            await users.delete({ userId: user.$id });
            report.accountRemoved = true;
          } else {
            report.errors.push(`account ${user.$id} no longer has a fixture address (${fresh.email}); kept`);
          }
        } catch (error) {
          if (notFound(error)) report.accountRemoved = true;
          else report.errors.push(`delete account: ${String(error)}`);
        }
      }
    }
    reports.push(report);
  }
  return reports;
}

/** One line per account, then the details worth reading. */
export function formatReport(report: PurgeReport): string[] {
  const lines = [`  ${report.email}  ${report.userId}${report.accountRemoved ? "  (removed)" : ""}`];
  const removed = Object.entries(report.removed);
  if (removed.length === 0) lines.push("    no rows or files");
  for (const [where, n] of removed) lines.push(`    ${n} in ${where}`);
  for (const skip of report.skipped) lines.push(`    SKIPPED ${skip}`);
  for (const error of report.errors) lines.push(`    ERROR ${error}`);
  if (!report.accountRemoved && (report.skipped.length || report.errors.length)) {
    lines.push("    account kept so a later prune can still find what is left");
  }
  return lines;
}
