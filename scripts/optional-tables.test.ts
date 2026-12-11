import { NOT_YET_APPLIED_TABLES, isMissingTable, isToleratedMissingTable } from "./optional-tables";
import { schema } from "../appwrite/schema";

const missingTable = Object.assign(new Error("Table with the requested ID could not be found."), { code: 404, type: "table_not_found" });
const missingRow = Object.assign(new Error("Row with the requested ID could not be found."), { code: 404, type: "row_not_found" });

describe("tables that may not be applied yet", () => {
  it("names only tables the schema has, and only the newest", () => {
    for (const id of NOT_YET_APPLIED_TABLES) expect(schema.tables.map((t) => t.id)).toContain(id);
    expect(NOT_YET_APPLIED_TABLES).toEqual(["health_holds"]);
  });

  it("reads a missing table, under either name, and nothing else, as missing", () => {
    expect(isMissingTable(missingTable)).toBe(true);
    expect(isMissingTable(Object.assign(new Error("x"), { code: 404, type: "collection_not_found" }))).toBe(true);
    expect(isMissingTable(missingRow)).toBe(false);
    expect(isMissingTable(Object.assign(new Error("Table with the requested ID"), { code: 500 }))).toBe(false);
    expect(isMissingTable(null)).toBe(false);
  });

  it("no longer tolerates the v34 email tables, which are live", () => {
    expect(isToleratedMissingTable("email_prefs", missingTable)).toBe(false);
    expect(isToleratedMissingTable("email_outbox", missingTable)).toBe(false);
  });

  it("tolerates it for health_holds and for no other table", () => {
    expect(isToleratedMissingTable("health_holds", missingTable)).toBe(true);
    expect(isToleratedMissingTable("sets", missingTable)).toBe(false);
    expect(isToleratedMissingTable("health_holds", missingRow)).toBe(false);
  });
});
