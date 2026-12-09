import { Query } from "node-appwrite";

/**
 * Reading every item of an Appwrite list that is small and not paged by id:
 * tables, buckets, databases, functions, columns, indexes, a team's members.
 *
 * Why this exists: every Appwrite list call returns 25 items unless it is
 * told otherwise, and says nothing when there were more. Appwrite 1.9.6 on
 * the live instance returned 25 of 26 tables from an unlimited listTables, so
 * the 26th (early_access_requests) was invisible: the setup driver planned to
 * create it again, and the reset script would have left it out of both the
 * delete list and the backup it takes first. Nothing failed; the list was
 * quietly short.
 *
 * So this pages by offset until it holds the `total` the server reported, and
 * throws if the server's own total says it did not get everything, rather than
 * hand back a list a caller will act on as if it were whole. A short page is
 * not taken as the end (the server caps page size and the cap has moved
 * between versions, appwrite/backup/dump.ts): it stops on an empty page, on
 * holding `total`, or, when the answer carries no total, on a page shorter
 * than asked for.
 *
 * Rows, users, files and teams are not read this way: they can be large, so
 * they page by cursor with a stable order (scripts/dsar/paging.ts).
 */

export const LIST_PAGE = 100;
const MAX_PAGES = 1000;

export async function listAll<R extends object, T>(
  label: string,
  call: (queries: string[]) => Promise<R>,
  items: (result: R) => T[],
  pageSize: number = LIST_PAGE,
): Promise<T[]> {
  const out: T[] = [];
  let total: number | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await call([Query.limit(pageSize), Query.offset(out.length)]);
    const got = items(result);
    const reported = (result as { total?: unknown }).total;
    if (typeof reported === "number") total = reported;
    out.push(...got);
    if (got.length === 0) break;
    if (total !== undefined) {
      if (out.length >= total) break;
    } else if (got.length < pageSize) {
      break;
    }
  }
  if (total !== undefined && out.length < total) {
    throw new Error(`Listing ${label} returned ${out.length} of ${total}; refusing to act on a partial list.`);
  }
  return out;
}
