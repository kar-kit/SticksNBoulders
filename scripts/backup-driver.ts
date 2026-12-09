/**
 * The Appwrite half of backup and restore.
 *
 * Everything that knows how Appwrite spells things lives here; everything that
 * decides what a backup is lives in appwrite/backup. Same split as the schema
 * module, and for the same reason -- the logic is then testable without a
 * network, and this file stays small enough to read in one sitting.
 *
 * It sits in scripts/ rather than appwrite/ deliberately: row mutators are
 * banned outside the write helper, and the exemption for scripts exists
 * because a script runs with an API key and is reviewed as one. A restore is
 * exactly that. It replays permissions recorded in a dump rather than stamping
 * new ones, so it must not go near the policy.
 */
import { AppwriteException, Query, Storage, TablesDB, Teams, Users, type Models } from "node-appwrite";
import { TransientDownloadError, type BucketSource } from "../appwrite/backup/bucket";
import { cursorSafe, type BackupSource, type PageStart } from "../appwrite/backup/dump";
import { listAll } from "../appwrite/schema/list-all";
import { blobPath } from "../appwrite/backup/files";
import { uploadSequentially, type UploadOptions } from "./chunked-upload";
import { isToleratedMissingTable } from "./optional-tables";
import type { RestoreTarget, Outcome } from "../appwrite/backup/restore";
import type { BackupRow, BackupTeam, BackupUser } from "../appwrite/backup/types";
import type { ClipStore } from "../appwrite/documents/clip-admin";

/** Rows carry Appwrite's own `$` fields; only id and permissions are restorable. */
function rowData(row: Models.DefaultRow): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).filter(([key]) => !key.startsWith("$")));
}

function toBackupRow(row: Models.DefaultRow): BackupRow {
  return {
    $id: row.$id,
    $permissions: row.$permissions,
    $createdAt: row.$createdAt,
    $updatedAt: row.$updatedAt,
    data: rowData(row),
  };
}

/**
 * Where the page starts, as Appwrite spells it. A cursor Appwrite would
 * refuse is refused here first, naming the id, so a caller that skips
 * pageThrough's offset fallback fails with a sentence rather than with
 * `general_query_invalid` from the server.
 */
function startQueries(start: PageStart): string[] {
  if (start === null) return [];
  if ("offset" in start) return [Query.offset(start.offset)];
  if (!cursorSafe(start.cursorAfter)) {
    throw new Error(
      `${JSON.stringify(start.cursorAfter)} is not an id Appwrite accepts as a cursor ` +
        `(at most 36 characters, no leading underscore). Page by offset instead.`,
    );
  }
  return [Query.cursorAfter(start.cursorAfter)];
}

/**
 * `ttl: 0` matters more than it looks. Appwrite caches list responses per
 * project, query and caller role, and a backup that reads a cached page is a
 * backup of what was true some minutes ago.
 *
 * Ordered by `$id` either way, so an offset page and a cursor page agree on
 * what "the next row" is.
 */
function page(start: PageStart, limit: number): string[] {
  return [Query.orderAsc("$id"), Query.limit(limit), ...startQueries(start)];
}

export function appwriteSource(
  db: TablesDB,
  users: Users,
  teams: Teams,
  options: { databaseId: string; tableIds: readonly string[] },
): BackupSource {
  return {
    tableIds: () => options.tableIds,

    async rowPage(tableId, start, limit) {
      try {
        const result = await db.listRows({
          databaseId: options.databaseId,
          tableId,
          queries: page(start, limit),
          ttl: 0,
        });
        return { total: result.total, rows: result.rows.map(toBackupRow) };
      } catch (error) {
        // A table that exists in the schema but not yet on this instance (v30,
        // before it is applied) has no rows to back up.
        if (isToleratedMissingTable(tableId, error)) return { total: 0, rows: [] };
        throw error;
      }
    },

    async userPage(start, limit) {
      const result = await users.list({ queries: page(start, limit) });
      // Identities are fetched per user rather than in one list: the global
      // identity list carries provider access and refresh tokens, and the
      // narrowest query that answers "which providers did they link" is the
      // one least likely to put a token somewhere it does not belong.
      const mapped: BackupUser[] = [];
      for (const user of result.users) {
        const identities = await users.listIdentities({
          queries: [Query.equal("userId", user.$id), Query.limit(100)],
        });
        mapped.push({
          $id: user.$id,
          email: user.email || null,
          name: user.name,
          labels: user.labels ?? [],
          prefs: (user.prefs ?? {}) as Record<string, unknown>,
          emailVerification: user.emailVerification,
          status: user.status,
          registration: user.registration,
          providers: [...new Set(identities.identities.map((i) => i.provider))],
        });
      }
      return { total: result.total, users: mapped };
    },

    async teamPage(start, limit) {
      const result = await teams.list({ queries: page(start, limit) });
      return {
        total: result.total,
        teams: result.teams.map((team) => ({ $id: team.$id, name: team.name })),
      };
    },

    async memberships(teamId) {
      // Paged: a circle is small, but a backup that stops at 100 members is a
      // backup that quietly drops the 101st, and nothing would say so.
      const found = await listAll(
        `memberships of ${teamId}`,
        (queries) => teams.listMemberships({ teamId, queries }),
        (r) => r.memberships,
      );
      return found.map((m) => ({
        userId: m.userId,
        roles: m.roles,
        confirmed: m.confirm,
      }));
    },
  };
}

export interface BucketOptions {
  endpoint: string;
  projectId: string;
  apiKey: string;
  bucketIds: readonly string[];
  /** Abort a download that sends nothing for this long. Default: idleTimeoutMs(). */
  idleTimeoutMs?: number;
  /** For tests. */
  fetch?: typeof fetch;
}

export const DEFAULT_IDLE_TIMEOUT_MS = 60_000;

/**
 * `SNB_BACKUP_IDLE_TIMEOUT_MS`, or 60s. Well under undici's own 300s header
 * and body timeouts, which is how long a stalled clip used to hold the dump
 * before failing it outright.
 */
export function idleTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.SNB_BACKUP_IDLE_TIMEOUT_MS;
  if (raw === undefined || raw === "") return DEFAULT_IDLE_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`SNB_BACKUP_IDLE_TIMEOUT_MS must be a whole number of milliseconds above zero, not ${JSON.stringify(raw)}.`);
  }
  return value;
}

const describe = (error: unknown) =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

/** Where a 206 body starts, from `Content-Range: bytes <start>-<end>/<size>`. */
function rangeStart(header: string | null): number | null {
  const match = /^bytes (\d+)-\d+\/(\d+|\*)$/.exec(header?.trim() ?? "");
  return match ? Number(match[1]) : null;
}

/**
 * Files, read with the API key.
 *
 * Listed in Appwrite's default order with a cursor, not ordered by `$id` as
 * rows are: [Unverified] whether a file list accepts an order on `$id`, and
 * the default order is the internal sequence, which is stable. pageThrough
 * refuses to loop if it is not. An offset page relies on the same default
 * order.
 */
export function appwriteBucketSource(storage: Storage, options: BucketOptions): BucketSource {
  const source: BucketSource = {
    bucketIds: () => options.bucketIds,

    async filePage(bucketId, start, limit) {
      const queries = [Query.limit(limit), ...startQueries(start)];
      const result = await storage.listFiles({ bucketId, queries });
      return {
        total: result.total,
        files: result.files.map((f) => ({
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
        })),
      };
    },

    /**
     * Streamed, not `storage.getFileDownload`: the SDK buffers the whole file
     * into an ArrayBuffer, and a 200MB clip in memory per download is the kind
     * of thing that works in testing and falls over on the real bucket.
     */
    async download(bucketId, fileId) {
      const got = await downloadFrom(bucketId, fileId, 0);
      return got ? got.body : null;
    },

    downloadFrom,
  };
  return source;

  /**
   * One request, watched by an idle timer: it is armed before the request
   * and re-armed on every chunk, so a server that goes quiet for
   * `idleTimeoutMs` (before the headers or mid-body) is aborted and reported
   * as transient for the caller to retry. Stalls on the live instance were
   * transient and on a different clip each run; every clip fetched alone
   * answered in under 50ms.
   *
   * The key goes in a header and nowhere else. Errors name the file and the
   * status, never the request.
   */
  async function downloadFrom(bucketId: string, fileId: string, from: number) {
    const label = `${bucketId}/${fileId}`;
    const url =
      `${options.endpoint}/storage/buckets/${encodeURIComponent(bucketId)}` +
      `/files/${encodeURIComponent(fileId)}/download`;
    const idle = options.idleTimeoutMs ?? idleTimeoutMs();
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => clearTimeout(timer);
    const arm = () => {
      stop();
      timer = setTimeout(() => controller.abort(new Error(`no bytes for ${idle}ms`)), idle);
      // A timer must never be what keeps the process alive.
      timer.unref?.();
    };

    arm();
    let response: Response;
    try {
      response = await (options.fetch ?? fetch)(url, {
        headers: {
          "x-appwrite-project": options.projectId,
          "x-appwrite-key": options.apiKey,
          // The bytes as stored, so the size check compares like with like.
          "accept-encoding": "identity",
          ...(from > 0 ? { range: `bytes=${from}-` } : {}),
        },
        cache: "no-store",
        signal: controller.signal,
      });
    } catch (error) {
      stop();
      throw new TransientDownloadError(`Download of ${label} failed before a response: ${describe(controller.signal.reason ?? error)}`, {
        cause: error,
      });
    }

    const discard = async () => {
      stop();
      await response.body?.cancel().catch(() => {});
    };
    if (response.status === 404) {
      await discard();
      return null;
    }
    // 5xx covers Cloudflare's 524 (origin took over 100s). 416 means the range
    // asked for is no good, so the next attempt starts again from zero.
    if (response.status >= 500 || response.status === 408 || response.status === 429 || response.status === 416) {
      await discard();
      throw new TransientDownloadError(`Download of ${label} failed: HTTP ${response.status}.`, {
        restart: response.status === 416,
      });
    }
    if (!response.ok || !response.body) {
      await discard();
      throw new Error(`Download of ${label} failed: HTTP ${response.status}.`);
    }

    let start = 0;
    if (response.status === 206) {
      const parsed = rangeStart(response.headers.get("content-range"));
      if (parsed === null) {
        await discard();
        throw new TransientDownloadError(`Download of ${label} answered 206 with no usable Content-Range.`, {
          restart: true,
        });
      }
      start = parsed;
    }

    // Raced against the abort rather than trusting the fetch implementation
    // to error the body when its signal fires, so a stall ends on our timer
    // whatever is underneath.
    const reader = response.body.getReader();
    const aborted = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
    });
    aborted.catch(() => {});
    async function* watched(): AsyncGenerator<Uint8Array> {
      try {
        for (;;) {
          const { done, value } = await Promise.race([reader.read(), aborted]);
          if (done) return;
          arm();
          yield value;
        }
      } catch (error) {
        throw new TransientDownloadError(
          `Download of ${label} stalled or dropped mid-body: ${describe(controller.signal.reason ?? error)}`,
          { cause: error },
        );
      } finally {
        stop();
        // Releases the connection, whether the body ended, failed or was abandoned.
        await reader.cancel().catch(() => {});
      }
    }
    return { body: watched(), start };
  }
}

/** The write helper's view of storage, for the orphan sweep. */
export function appwriteClipStore(storage: Storage): ClipStore {
  return { deleteFile: (params) => storage.deleteFile(params) };
}

/** Appwrite's "already exists". A restore re-run must be boring, not fatal. */
const CONFLICT = 409;

async function createOrExisting(
  create: () => Promise<unknown>,
  onExisting?: () => Promise<unknown>,
): Promise<Outcome> {
  try {
    await create();
    return "created";
  } catch (error) {
    if (error instanceof AppwriteException && error.code === CONFLICT) {
      await onExisting?.();
      return "existed";
    }
    throw error;
  }
}

/**
 * After a 409 on user create: is the account at the dumped id really there?
 * If not, a different account holds the email (or phone) and the restore has
 * to stop. Read-only: the clashing account is never touched.
 */
async function confirmSameAccount(users: Users, userId: string, email: string): Promise<void> {
  try {
    await users.get({ userId });
    return;
  } catch (error) {
    if (!(error instanceof AppwriteException && error.code === 404)) throw error;
  }
  let holder = "an account whose id could not be looked up";
  try {
    const found = await users.list({ queries: [Query.equal("email", email), Query.limit(1)] });
    if (found.users[0]) holder = `account ${found.users[0].$id}`;
  } catch {
    // The refusal below is the point; the lookup only names the culprit.
  }
  throw new Error(
    `Cannot restore user ${userId}: ${email} is already held by ${holder}, and no account ${userId} exists. ` +
      `Their rows are permissioned to ${userId}, so restoring them would leave the data readable by nobody. ` +
      `Nothing was changed on either account. Resolve the clash by hand, then re-run.`,
  );
}

/** The opt-in for sending the dump's `$createdAt` and `$updatedAt` with each restored row. */
export const RESTORE_KEEP_DATES = "SNB_RESTORE_KEEP_DATES";

/** True only for exactly `yes`, as the gate override is: nothing else turns it on. */
export const keepDatesFrom = (env: Record<string, string | undefined> = process.env): boolean => env[RESTORE_KEEP_DATES] === "yes";

/**
 * Whether two timestamps are the same instant. Appwrite returns `$createdAt`
 * as `2026-01-02T03:04:05.000+00:00` for a `2026-01-02T03:04:05.000Z` that was
 * sent, so comparing the strings reports a kept date as ignored. A value that
 * is not a date is never the same instant, not even as itself.
 */
export function sameInstant(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const [x, y] = [Date.parse(a), Date.parse(b)];
  return Number.isFinite(x) && x === y;
}

export function appwriteTarget(
  db: TablesDB,
  users: Users,
  teams: Teams,
  options: {
    databaseId: string;
    /**
     * Both needed to restore files. A rows-only restore can leave them out.
     * Clips go up over HTTP rather than through storage.createFile; see
     * ensureFile.
     */
    upload?: UploadOptions;
    fileStore?: string;
    /**
     * Send each row's dumped `$createdAt` and `$updatedAt` with it, so a
     * restored row is not "created today" to the health gate. Off by default:
     * [Unverified] that Appwrite 1.9.6 accepts them in `data` on create, and a
     * server that rejects them would fail every row of a disaster-recovery
     * restore. `SNB_RESTORE_KEEP_DATES=yes` (`keepDatesFrom`) turns it on;
     * `npm run e2e:backup` on the scratch project says whether it works.
     */
    keepDates?: boolean;
  },
): RestoreTarget {
  return {
    async ensureUser(user) {
      if (!user.email) {
        throw new Error(
          `User ${user.$id} has no email, so Appwrite cannot recreate the account. ` +
            `Restore the rest and recreate this one by hand.`,
        );
      }
      // Created without a password on purpose. The dump holds no hashes, so
      // the account exists and its owner takes it back through password reset
      // or their OAuth provider. See docs/backups.md.
      const block = () => users.updateStatus({ userId: user.$id, status: false });
      const email = user.email;
      const outcome = await createOrExisting(
        () => users.create({ userId: user.$id, email, name: user.name }),
        // A 409 does not say which account clashed. Appwrite also answers 409
        // when a *different* account holds this email, and calling that
        // "existed" would leave every row permissioned to this id readable by
        // nobody. The id is the authority, not the error type string, which
        // differs between Appwrite versions (user_already_exists,
        // user_email_already_exists, ...).
        async () => {
          await confirmSameAccount(users, user.$id, email);
          // A blocked account is re-blocked even when it already exists. A
          // restore stops at its first error, so one that died between creating
          // this user and blocking them meets a 409 on the re-run, and would
          // otherwise leave the account open. Only ever towards blocked: an
          // existing account is never unblocked by a dump.
          if (!user.status) await block();
        },
      );
      if (outcome === "created") {
        if (Object.keys(user.prefs).length > 0) {
          await users.updatePrefs({ userId: user.$id, prefs: user.prefs });
        }
        if (user.labels.length > 0) {
          await users.updateLabels({ userId: user.$id, labels: user.labels });
        }
        if (user.emailVerification) {
          await users.updateEmailVerification({ userId: user.$id, emailVerification: true });
        }
        if (!user.status) await block();
      }
      return outcome;
    },

    async ensureTeam(team: Omit<BackupTeam, "memberships">) {
      return createOrExisting(() => teams.create({ teamId: team.$id, name: team.name }));
    },

    async ensureMembership(teamId, membership) {
      // No url is passed, so Appwrite adds the member directly instead of
      // emailing an invitation. An invited-but-unconfirmed membership grants
      // no team read, which would restore a coach's access in name only.
      return createOrExisting(() =>
        teams.createMembership({ teamId, userId: membership.userId, roles: membership.roles }),
      );
    },

    async ensureFile(file) {
      if (!options.upload || !options.fileStore) {
        throw new Error(`Restoring ${file.bucketId}/${file.$id} needs upload credentials and a file store.`);
      }
      // Replays the permissions the dump recorded, as putRow does for rows.
      // One 5MB chunk at a time, not the SDK's eight in parallel: that ran the
      // Appwrite worker out of its 512MB and stalled the restore. A 409 is
      // "existed", exactly as createOrExisting counts it.
      return uploadSequentially(
        {
          bucketId: file.bucketId,
          fileId: file.$id,
          name: file.name,
          permissions: file.$permissions,
          path: blobPath(options.fileStore, file.bucketId, file.$id),
        },
        options.upload,
      );
    },

    async putRow(tableId, row) {
      // The dump's own dates, only when asked (`keepDates`): with them a
      // restored row is not "created today" to anything that judges by age
      // (the health gate's creation-time rule, docs/backups.md). Without the
      // option the row is written exactly as before, which cannot be refused
      // for its dates; the restore script then also refuses to run with the
      // gate on.
      const dates =
        options.keepDates === true
          ? {
              ...(row.$createdAt ? { $createdAt: row.$createdAt } : {}),
              ...(row.$updatedAt ? { $updatedAt: row.$updatedAt } : {}),
            }
          : {};
      try {
        return await createOrExisting(() =>
          db.createRow({
            databaseId: options.databaseId,
            tableId,
            rowId: row.$id,
            data: { ...row.data, ...dates },
            permissions: row.$permissions,
          }),
        );
      } catch (error) {
        // A 400 with the dates in play is most likely the server refusing them:
        // say so, rather than leave "Invalid document structure" to be read as
        // a problem with the dump.
        if (Object.keys(dates).length > 0 && error instanceof AppwriteException && error.code === 400) {
          throw new Error(
            `${tableId}/${row.$id}: the server refused the row, possibly because of the dumped $createdAt/$updatedAt that ${RESTORE_KEEP_DATES}=yes sends (${error.message}). ` +
              `Unset ${RESTORE_KEEP_DATES} and restore with the health gate off (docs/backups.md).`,
          );
        }
        throw error;
      }
    },
  };
}
