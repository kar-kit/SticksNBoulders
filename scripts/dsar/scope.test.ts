// @vitest-environment node
import { schema } from "../../appwrite/schema";
import { circleTeamId } from "../../appwrite/documents/circle";
import { avatarPermissions, programPermissions, videoPermissions } from "../../appwrite/documents/policy";
import { personColumnsOf } from "../e2e-fixture-scope";
import { APPWRITE_ID } from "../../appwrite/backup/bucket";
import { subjectHash } from "./oplog";
import {
  AUTHOR_COLUMN,
  CONSENTS_ON_ERASURE,
  ERASED_PLACEHOLDER,
  consentSubjectId,
  erasureRules,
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

  it("anonymises only nullable columns, or required strings it gives a fixed value", () => {
    const fixedValue = new Set(["reference_maxes.recorded_by", "consents.user_id"]);
    for (const [tableId, rules] of Object.entries(ERASURE)) {
      const table = schema.tables.find((t) => t.id === tableId)!;
      for (const [column, action] of Object.entries(rules)) {
        if (action !== "anonymise" || fixedValue.has(`${tableId}.${column}`)) continue;
        expect(table.columns.find((c) => c.key === column)!.required, `${tableId}.${column}`).toBe(false);
      }
    }
  });

  it("keeps consents as minimised evidence, behind one switch", () => {
    expect(CONSENTS_ON_ERASURE).toBe("minimise");
    expect(erasureRules("minimise").consents).toEqual({ user_id: "anonymise" });
    expect(erasureRules("delete").consents).toEqual({ user_id: "delete" });
    const id = consentSubjectId("user123");
    expect(id).toHaveLength(36);
    expect(subjectHash("user123")).toContain(id.slice(1));
    const row = { $id: "c1", $permissions: ['read("user:user123")'], user_id: "user123", kind: "terms", version: "v", granted: true, source: "welcome", accepted_at: "t" };
    expect(anonymisePatch("consents", row, "user123")).toEqual({ data: { user_id: id }, permissions: [] });
    expect(() => anonymisePatch("consents", { ...row, user_id: "other" }, "user123")).toThrow();
  });

  it("keeps an access code for the issuer: both person columns anonymise, none delete (v29)", () => {
    expect(ERASURE.access_codes).toEqual({ coach_id: "anonymise", claimed_by: "anonymise" });
    expect(actionFor("access_codes", ["claimed_by"])).toBe("anonymise");
    expect(actionFor("access_codes", ["coach_id", "claimed_by"])).toBe("anonymise");
    // Unlike the coach's own invite code, which goes with the coach.
    expect(ERASURE.invite_codes).toEqual({ coach_id: "delete" });
    expect(ERASE_ORDER).toContain("access_codes");
  });

  it("anonymises an access code per column, clearing the claimant's label and nothing else (v29)", () => {
    const row = { $id: "EA-4F7K2X9M", $permissions: [], coach_id: "c", claimed_by: "a", label: "Alex", uses: 1 };
    expect(anonymisePatch("access_codes", row, "a")).toEqual({
      data: { claimed_by: ERASED_PLACEHOLDER, label: null },
      permissions: [],
    });
    // The coach's id goes; the athlete it let in, and the note about them, stay.
    expect(anonymisePatch("access_codes", row, "c")).toEqual({ data: { coach_id: ERASED_PLACEHOLDER }, permissions: [] });
    expect(anonymisePatch("access_codes", { ...row, coach_id: "x", claimed_by: "x" }, "x")).toEqual({
      data: { claimed_by: ERASED_PLACEHOLDER, label: null, coach_id: ERASED_PLACEHOLDER },
      permissions: [],
    });
    expect(() => anonymisePatch("access_codes", row, "somebody-else")).toThrow(/not this person's/);
  });

  it("finds an access code by both of its person columns (v29)", () => {
    expect(personColumnsOf(schema.tables.find((t) => t.id === "access_codes")!).sort()).toEqual(["claimed_by", "coach_id"]);
  });

  it("uses a placeholder that can never be a real account id", () => {
    expect(APPWRITE_ID.test(ERASED_PLACEHOLDER)).toBe(false);
    expect(ERASED_PLACEHOLDER.length).toBeLessThanOrEqual(36);
    const row = { $id: "m1", $permissions: ['read("user:b")'], athlete_id: "b", recorded_by: "c" };
    expect(anonymisePatch("reference_maxes", row, "c")).toEqual({ data: { recorded_by: ERASED_PLACEHOLDER }, permissions: ['read("user:b")'] });
  });

  it("delete beats anonymise beats retain", () => {
    expect(actionFor("programs", ["athlete_id", "coach_id"])).toBe("delete");
    expect(actionFor("programs", ["athlete_id"])).toBe("anonymise");
    expect(actionFor("reference_maxes", ["recorded_by"])).toBe("anonymise");
    expect(actionFor("reference_maxes", ["athlete_id", "recorded_by"])).toBe("delete");
    expect(() => actionFor("nope", ["x"])).toThrow(/No erasure rule/);
  });

  it("turns a program row into the coach's template stamp, off the calendar", () => {
    const row = { $id: "d1", $permissions: programPermissions({ coachId: "c", athleteId: "a" }), coach_id: "c", athlete_id: "a", scheduled_on: "2026-10-06" };
    expect(anonymisePatch("program_days", row, "a")).toEqual({
      data: { athlete_id: null, notes: null, scheduled_on: null },
      permissions: programPermissions({ coachId: "c", athleteId: null }),
    });
    const patched = JSON.stringify(anonymisePatch("program_days", row, "a"));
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
