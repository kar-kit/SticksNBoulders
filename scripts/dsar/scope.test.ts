// @vitest-environment node
import { schema } from "../../appwrite/schema";
import { circleTeamId } from "../../appwrite/documents/circle";
import { avatarPermissions, programPermissions, videoPermissions } from "../../appwrite/documents/policy";
import { personColumnsOf } from "../e2e-fixture-scope";
import {
  AUTHOR_COLUMN,
  BUCKET_IDS,
  ERASE_ORDER,
  ERASURE,
  WITHHELD_COLUMNS,
  actionFor,
  anonymisePatch,
  fileBelongsTo,
} from "./scope";

/**
 * The rules cannot fall behind the schema. A table or person column added
 * later fails here until someone decides what an access request shows of it
 * and what an erasure does to it.
 */
describe("dsar scope", () => {
  it.each(schema.tables.map((t) => [t.id, t] as const))("%s has a rule for exactly its person columns", (id, table) => {
    expect(ERASURE[id], `add ${id} to ERASURE in scripts/dsar/scope.ts`).toBeDefined();
    expect(Object.keys(ERASURE[id]).sort()).toEqual(personColumnsOf(table).sort());
  });

  it("has no rule for a table that no longer exists", () => {
    const ids = new Set(schema.tables.map((t) => t.id));
    expect(Object.keys(ERASURE).filter((id) => !ids.has(id))).toEqual([]);
  });

  it("orders every table exactly once", () => {
    expect([...ERASE_ORDER].sort()).toEqual(schema.tables.map((t) => t.id).sort());
    expect(ERASE_ORDER.at(-1)).toBe("profiles");
  });

  it("names author and withheld columns that exist", () => {
    for (const [tableId, column] of Object.entries(AUTHOR_COLUMN)) {
      const table = schema.tables.find((t) => t.id === tableId)!;
      expect(personColumnsOf(table)).toContain(column);
    }
    for (const [tableId, columns] of Object.entries(WITHHELD_COLUMNS)) {
      const keys = schema.tables.find((t) => t.id === tableId)!.columns.map((c) => c.key);
      for (const column of Object.keys(columns)) expect(keys).toContain(column);
    }
  });

  it("covers every bucket", () => {
    expect(BUCKET_IDS).toEqual(schema.buckets.map((b) => b.id));
  });

  it("anonymises only nullable columns", () => {
    for (const [tableId, rules] of Object.entries(ERASURE)) {
      const table = schema.tables.find((t) => t.id === tableId)!;
      for (const [column, action] of Object.entries(rules)) {
        if (action !== "anonymise") continue;
        expect(table.columns.find((c) => c.key === column)!.required, `${tableId}.${column}`).toBe(false);
      }
    }
  });

  it("delete beats anonymise beats retain", () => {
    expect(actionFor("programs", ["athlete_id", "coach_id"])).toBe("delete");
    expect(actionFor("programs", ["athlete_id"])).toBe("anonymise");
    expect(actionFor("reference_maxes", ["recorded_by"])).toBe("retain");
    expect(actionFor("reference_maxes", ["athlete_id", "recorded_by"])).toBe("delete");
    expect(() => actionFor("nope", ["x"])).toThrow(/No erasure rule/);
  });

  it("turns a program row into the coach's template stamp, off the calendar", () => {
    const row = { $id: "d1", $permissions: programPermissions({ coachId: "c", athleteId: "a" }), coach_id: "c", athlete_id: "a", scheduled_on: "2026-10-06" };
    expect(anonymisePatch("program_days", row)).toEqual({
      data: { athlete_id: null, scheduled_on: null },
      permissions: programPermissions({ coachId: "c", athleteId: null }),
    });
    const patched = JSON.stringify(anonymisePatch("program_days", row));
    expect(patched).not.toContain('user:a"');
    expect(patched).not.toContain(circleTeamId("a"));
  });

  it("owns a file only when its stamp names the person and nobody else", () => {
    expect(fileBelongsTo("a", videoPermissions({ athleteId: "a" }))).toEqual({ ok: true });
    expect(fileBelongsTo("a", avatarPermissions({ userId: "a" }))).toEqual({ ok: true });
    expect(fileBelongsTo("a", videoPermissions({ athleteId: "b" })).ok).toBe(false);
    expect(fileBelongsTo("a", [...videoPermissions({ athleteId: "a" }), 'read("user:b")']).ok).toBe(false);
    expect(fileBelongsTo("a", ['read("users")']).ok).toBe(false);
    expect(fileBelongsTo("a", ["garbage"]).ok).toBe(false);
  });
});
