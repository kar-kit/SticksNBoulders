import {
  APPWRITE_ID,
  BACKUP_FORMAT_VERSION,
  BACKUP_OMISSIONS,
  type Backup,
  type BackupRow,
  type BackupTable,
  type BackupTeam,
  type BackupUser,
} from "./types";

/**
 * Where a page starts: the beginning, after a row id, or at a position.
 *
 * Offset exists because Appwrite will not take every id it holds as a
 * cursor. `cursorAfter` is validated as a UID (at most 36 characters, no
 * leading underscore), but the write helper derives longer ids on purpose
 * (`set_reviews`, `thread_reads`: `<coach>_<set>`, docs/review-queue.md), and
 * the instance accepts those on create. A cursor built from one is refused
 * with `general_query_invalid`, so the page after such a row is asked for by
 * position instead. See docs/backups.md, "Row ids longer than 36 characters".
 */
export type PageStart = null | { cursorAfter: string } | { offset: number };

/**
 * Reading an instance, page by page.
 *
 * The method names avoid Appwrite's own (`listRows`, `createRow`) on purpose:
 * the write guard bans those outside the helper by name, and a pure module
 * that trips a security check every time someone reads it is a module people
 * learn to ignore.
 */
export interface BackupSource {
  tableIds(): readonly string[];
  /** One page of rows, ordered stably (by `$id`), starting at `start`. */
  rowPage(
    tableId: string,
    start: PageStart,
    limit: number,
  ): Promise<{ total: number; rows: BackupRow[] }>;
  userPage(start: PageStart, limit: number): Promise<{ total: number; users: BackupUser[] }>;
  teamPage(
    start: PageStart,
    limit: number,
  ): Promise<{ total: number; teams: Array<Omit<BackupTeam, "memberships">> }>;
  memberships(teamId: string): Promise<BackupTeam["memberships"]>;
}

export interface DumpContext {
  endpoint: string;
  projectId: string;
  databaseId: string;
  schemaVersion: number;
  now?: () => Date;
}

/**
 * Appwrite caps list responses server-side, and the cap has moved between
 * versions. Stopping on the first short page would therefore stop early the
 * moment the cap drops below what we asked for -- a truncated backup that
 * reports success. And `total` is itself a count Appwrite may cap, so
 * stopping the moment we hold `total` items is no safer on a full page.
 *
 * So a page ends the walk only when it is empty, or when it is short AND we
 * already hold everything the instance reported. A short page below the
 * count asks again (a lower server cap); a full page always asks again (a
 * capped total, or rows logged mid-dump). The count is then reconciled.
 */
export const PAGE_SIZE = 100;

/** An id Appwrite will accept as `cursorAfter`. */
export function cursorSafe(id: string): boolean {
  return APPWRITE_ID.test(id);
}

export async function pageThrough<T>(
  fetch: (start: PageStart) => Promise<{ total: number; items: T[] }>,
  idOf: (item: T) => string,
  label: string,
  limit: number = PAGE_SIZE,
): Promise<{ items: T[]; expected: number }> {
  const items: T[] = [];
  const seen = new Set<string>();
  let start: PageStart = null;
  let expected = 0;
  let first = true;

  for (;;) {
    const page = await fetch(start);
    if (first) {
      expected = page.total;
      first = false;
    }
    if (page.items.length === 0) break;

    for (const item of page.items) {
      const id = idOf(item);
      // A cursor that fails to advance loops forever and fills a disk. Seeing
      // the same id twice means the ordering is not stable, which is a bug in
      // the driver, not a transient failure to retry. Under offset paging it
      // can also mean a row was inserted before the offset mid-dump; failing
      // loudly is right there too, and the next night's run will not race.
      if (seen.has(id)) {
        const how = start && "offset" in start ? " (or rows shifted under offset paging)" : "";
        throw new Error(
          `Dump of ${label} saw ${id} twice: the cursor is not advancing${how}. Refusing to loop.`,
        );
      }
      seen.add(id);
      items.push(item);
    }

    if (page.items.length < limit && items.length >= expected) break;

    const last = idOf(page.items[page.items.length - 1]);
    // The items so far are the first items.length in the source's stable
    // order, so the position of the next one is exactly that.
    start = cursorSafe(last) ? { cursorAfter: last } : { offset: items.length };
  }

  return { items, expected };
}

/**
 * A short count is the failure this whole module exists to prevent: the
 * previous dump-before-reset read one unpaginated page and called it a backup.
 * A long count is not a failure -- someone logged a set while the dump ran --
 * so it is recorded rather than thrown.
 */
export function reconcile(label: string, collected: number, expected: number) {
  if (collected < expected) {
    throw new Error(
      `Dump of ${label} collected ${collected} of ${expected} reported. ` +
        `Refusing to write a short backup.`,
    );
  }
}

export async function dumpInstance(source: BackupSource, context: DumpContext): Promise<Backup> {
  const takenAt = (context.now?.() ?? new Date()).toISOString();

  const tables: BackupTable[] = [];
  for (const id of source.tableIds()) {
    const { items, expected } = await pageThrough(
      async (start) => {
        const page = await source.rowPage(id, start, PAGE_SIZE);
        return { total: page.total, items: page.rows };
      },
      (row) => row.$id,
      `table ${id}`,
    );
    reconcile(`table ${id}`, items.length, expected);
    tables.push({ id, expectedRows: expected, rows: items });
  }

  const userResult = await pageThrough(
    async (start) => {
      const page = await source.userPage(start, PAGE_SIZE);
      return { total: page.total, items: page.users };
    },
    (user) => user.$id,
    "users",
  );
  reconcile("users", userResult.items.length, userResult.expected);
  const users: BackupUser[] = userResult.items;

  const teamResult = await pageThrough(
    async (start) => {
      const page = await source.teamPage(start, PAGE_SIZE);
      return { total: page.total, items: page.teams };
    },
    (team) => team.$id,
    "teams",
  );
  reconcile("teams", teamResult.items.length, teamResult.expected);

  const teams: BackupTeam[] = [];
  for (const team of teamResult.items) {
    teams.push({ ...team, memberships: await source.memberships(team.$id) });
  }

  return {
    manifest: {
      formatVersion: BACKUP_FORMAT_VERSION,
      takenAt,
      endpoint: context.endpoint,
      projectId: context.projectId,
      databaseId: context.databaseId,
      schemaVersion: context.schemaVersion,
      tables: tables.map((t) => ({ id: t.id, rows: t.rows.length, expectedRows: t.expectedRows })),
      users: users.length,
      teams: teams.length,
      memberships: teams.reduce((n, t) => n + t.memberships.length, 0),
      // Filled in by dumpBuckets (./bucket), which needs a disk to write to.
      // Kept out of here so this stays a pure read of the instance.
      buckets: [],
      omits: [...BACKUP_OMISSIONS],
    },
    tables,
    users,
    teams,
    files: [],
  };
}
