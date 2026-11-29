/**
 * Reading every page of an Appwrite list, whatever the ids look like.
 *
 * Cursor paging is the default: it is an index seek and does not skip or
 * repeat a row written mid-read. But Appwrite refuses a `cursorAfter` value
 * longer than 36 characters or starting with an underscore
 * (`general_query_invalid`), and some tables hold exactly such ids:
 * `set_reviews` and `thread_reads` derive theirs from `<coach>_<set>`, 41 to
 * 44 characters. So once the last id of a page cannot be a cursor, the read
 * switches to `offset` for the rest of the list, under the same stable order,
 * and stays there.
 *
 * A short page is never taken as the end: Appwrite caps page size
 * server-side and the cap has moved between versions (appwrite/backup/dump.ts).
 * The read ends on an empty page, or once it holds the `total` Appwrite
 * reported.
 *
 * Pure. The callers build the SDK queries from the request this hands them.
 */
import { Query } from "node-appwrite";

/** What Appwrite accepts as a cursor: an id it could have generated. */
const CURSOR_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,35}$/;

export function cursorSafe(id: string): boolean {
  return CURSOR_ID.test(id);
}

export interface PageRequest {
  /** Set while cursor paging; null on the first page and in offset mode. */
  cursor: string | null;
  /** Rows to skip, in offset mode; 0 otherwise. */
  offset: number;
  limit: number;
}

export interface PageResult<T> {
  total: number;
  items: T[];
}

export const PAGE_LIMIT = 100;
const MAX_PAGES = 100_000;

export async function pageAll<T>(
  fetch: (request: PageRequest) => Promise<PageResult<T>>,
  idOf: (item: T) => string,
  label: string,
  limit: number = PAGE_LIMIT,
): Promise<T[]> {
  const items: T[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  let offsetMode = false;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await fetch({ cursor: offsetMode ? null : cursor, offset: offsetMode ? items.length : 0, limit });
    if (result.items.length === 0) return items;
    for (const item of result.items) {
      const id = idOf(item);
      // A page that repeats an id means the order is not stable or the cursor
      // did not advance. Looping on it would never end; guessing would drop rows.
      if (seen.has(id)) throw new Error(`Paging ${label} saw ${id} twice; refusing to loop.`);
      seen.add(id);
      items.push(item);
    }
    if (result.total > 0 && items.length >= result.total) return items;
    const last = idOf(result.items[result.items.length - 1]);
    if (!offsetMode && cursorSafe(last)) cursor = last;
    else offsetMode = true;
  }
  throw new Error(`Paging ${label} passed ${MAX_PAGES} pages; refusing to continue.`);
}

/**
 * The paging half of a query list. `order` adds `orderAsc("$id")`, which rows
 * need for offset paging to be stable; file and membership lists keep
 * Appwrite's default order (the internal sequence, also stable).
 */
export function pageQueries(request: PageRequest, order: boolean): string[] {
  const queries = order ? [Query.orderAsc("$id"), Query.limit(request.limit)] : [Query.limit(request.limit)];
  if (request.cursor) queries.push(Query.cursorAfter(request.cursor));
  else if (request.offset > 0) queries.push(Query.offset(request.offset));
  return queries;
}
