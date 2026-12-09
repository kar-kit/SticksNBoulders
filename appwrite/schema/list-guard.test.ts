// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The code that sets up, audits, resets and backs up the instance must never
 * call an Appwrite list without saying how many it wants. An unlimited
 * listTables returned 25 of 26 tables and nothing complained. This reads the
 * source rather than running it, so a new call added in a hurry fails here
 * before it fails on the live instance.
 *
 * What it checks: every call to these list methods carries a `queries` option
 * (the repo's paged helpers build it). What it does not check: that the queries
 * contain a limit; listAll does, and its own tests cover that.
 */
const FILES = [
  "appwrite/schema/appwrite-driver.ts",
  "scripts/appwrite-inventory.ts",
  "scripts/appwrite-reset.mts",
  "scripts/appwrite-audit.mts",
  "scripts/appwrite-setup.mts",
  "scripts/backup-driver.ts",
];

// Methods whose default page is 25 and whose callers here need the whole list.
const METHODS = ["listTables", "listBuckets", "listColumns", "listIndexes", "listMemberships"];
// `.list(` on the databases and functions clients (not users/teams, which are paged by cursor with queries).
const LIST_ON = ["db", "functions", "databases"];

const root = join(__dirname, "..", "..");

function unlimitedCalls(source: string): string[] {
  const found: string[] = [];
  const call = new RegExp(`\\.(${METHODS.join("|")})\\(([^)]*)\\)`, "g");
  for (const match of source.matchAll(call)) {
    if (!/\bqueries\b/.test(match[2])) found.push(match[0].replace(/\s+/g, " "));
  }
  const list = new RegExp(`\\b(${LIST_ON.join("|")})\\.list\\(([^)]*)\\)`, "g");
  for (const match of source.matchAll(list)) {
    if (!/\bqueries\b/.test(match[2])) found.push(match[0].replace(/\s+/g, " "));
  }
  return found;
}

describe("list calls in the setup, audit, reset and backup code", () => {
  for (const file of FILES) {
    it(`${file} passes queries to every list it relies on`, () => {
      expect(unlimitedCalls(readFileSync(join(root, file), "utf8"))).toEqual([]);
    });
  }

  it("the check itself catches the call that caused the bug", () => {
    expect(unlimitedCalls("const t = await db.listTables({ databaseId });")).toHaveLength(1);
    expect(unlimitedCalls("const d = await db.list();")).toHaveLength(1);
    expect(unlimitedCalls("await storage.listBuckets()")).toHaveLength(1);
    expect(unlimitedCalls("await db.listTables({ databaseId, queries })")).toEqual([]);
  });
});
