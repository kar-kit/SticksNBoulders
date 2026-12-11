/**
 * What the content port may read, and nothing it may write (PR 4).
 *
 * The port builds an email at send time from facts that live in Appwrite: the
 * recipient's address, display names, a program's name, a session's sets, a
 * comment's text. It reaches them only through this interface, which has no
 * write method, so a mistake in a builder cannot change a row. The admin
 * adapter (appwrite/documents/email-content-admin.ts) implements it with the
 * API key; the tests implement it with an in-memory fake.
 *
 * `userEmail` is the one place an address enters the process. Nothing here
 * stores it, and the port logs nothing.
 */

export type Row = Record<string, unknown>;
export type Where = Readonly<Record<string, string | readonly string[]>>;

export interface ListOptions {
  limit: number;
  orderAsc?: string;
  /** The `$id` of the last row of the previous page, for the next one. */
  after?: string;
}

export interface ContentReader {
  /** The row, or null when it does not exist. Any other failure throws. */
  getRow(table: string, id: string): Promise<Row | null>;
  /** Rows whose columns equal the given values, at most `limit` of them. */
  listRows(table: string, where: Where, options: ListOptions): Promise<Row[]>;
  /** The account's address, or null when there is none (no such user, or none on file). */
  userEmail(userId: string): Promise<string | null>;
  /** When a stored file was created (the moment a clip finished uploading), or null when the file is not there. */
  fileCreatedAt(bucketId: string, fileId: string): Promise<Date | null>;
}

export const str = (row: Row | null | undefined, key: string): string | null => {
  const value = row?.[key];
  return typeof value === "string" && value !== "" ? value : null;
};

export const num = (row: Row | null | undefined, key: string): number | null => {
  const value = row?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};

export const flag = (row: Row | null | undefined, key: string): boolean => row?.[key] === true;

export const when = (row: Row | null | undefined, key: string): Date | null => {
  const value = str(row, key);
  if (value === null) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const PAGE = 100;

/**
 * Every row up to `max`, paged by cursor. `complete` is false when `max` cut
 * it short, so the caller can say "I did not see the whole history" instead of
 * claiming a record against a partial past.
 */
export async function listAll(
  reader: ContentReader,
  table: string,
  where: Where,
  options: { max: number; orderAsc: string },
): Promise<{ rows: Row[]; complete: boolean }> {
  const rows: Row[] = [];
  let after: string | undefined;
  for (;;) {
    const room = options.max - rows.length;
    if (room <= 0) return { rows, complete: false };
    const page = await reader.listRows(table, where, { limit: Math.min(PAGE, room), orderAsc: options.orderAsc, after });
    rows.push(...page);
    if (page.length < Math.min(PAGE, room)) return { rows, complete: true };
    const last = str(page[page.length - 1], "$id");
    if (last === null) return { rows, complete: false };
    after = last;
  }
}
