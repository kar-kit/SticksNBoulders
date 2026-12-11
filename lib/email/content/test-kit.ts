import { str, type ContentReader, type ListOptions, type Row, type Where } from "./reader";

/**
 * An in-memory ContentReader for tests: rows by table, addresses by user id.
 * Not imported by anything that ships. It records every call so a test can
 * prove what the port did and did not read.
 */

export interface FakeReader extends ContentReader {
  tables: Record<string, Row[]>;
  emails: Map<string, string | null>;
  /** `bucket/file` to the instant the file was created. */
  files: Map<string, string>;
  calls: { addressLookups: string[]; reads: string[] };
  /** Throws on a `userEmail` for this user, as a transient API failure would. */
  failAddressFor?: string;
}

const compare = (a: unknown, b: unknown): number => (typeof a === "number" && typeof b === "number" ? a - b : String(a ?? "").localeCompare(String(b ?? "")));

export function fakeReader(tables: Record<string, Row[]>, emails: Record<string, string | null> = {}): FakeReader {
  const reader: FakeReader = {
    tables,
    emails: new Map(Object.entries(emails)),
    files: new Map(),
    calls: { addressLookups: [], reads: [] },
    async getRow(table, id) {
      reader.calls.reads.push(`${table}:get`);
      return (tables[table] ?? []).find((r) => r.$id === id) ?? null;
    },
    async listRows(table: string, where: Where, options: ListOptions) {
      reader.calls.reads.push(`${table}:list`);
      let rows = (tables[table] ?? []).filter((r) =>
        Object.entries(where).every(([column, value]) => (typeof value === "string" ? r[column] === value : (value as readonly string[]).includes(r[column] as string))),
      );
      if (options.orderAsc) rows = [...rows].sort((a, b) => compare(a[options.orderAsc as string], b[options.orderAsc as string]));
      if (options.after) {
        const at = rows.findIndex((r) => str(r, "$id") === options.after);
        rows = at === -1 ? [] : rows.slice(at + 1);
      }
      return rows.slice(0, options.limit);
    },
    async fileCreatedAt(bucketId, fileId) {
      const at = reader.files.get(`${bucketId}/${fileId}`);
      return at ? new Date(at) : null;
    },
    async userEmail(userId) {
      reader.calls.addressLookups.push(userId);
      if (reader.failAddressFor === userId) throw new Error("users api down");
      return reader.emails.get(userId) ?? null;
    },
  };
  return reader;
}
