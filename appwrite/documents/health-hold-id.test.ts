// @vitest-environment node
import { createHealthHold, healthHoldRowId } from "./health-write";
import type { WriteDeps } from "./write";

/**
 * The audit (scripts/appwrite-audit.mts) writes a hold for a set that, with
 * HEALTH_CONSENT_GATE=on, the validate-row Function has already held at the
 * set's own id. These lock the ids that make the two coexist.
 */

const memoryDeps = () => {
  const rows = new Map<string, Record<string, unknown>>();
  const deps: WriteDeps = {
    writer: {
      createRow: async ({ rowId, data }) => {
        if (rows.has(rowId)) throw Object.assign(new Error("Row with the requested ID already exists"), { code: 409 });
        rows.set(rowId, data);
        return { $id: rowId, ...data };
      },
      updateRow: async () => {
        throw new Error("not used");
      },
      deleteRow: async () => {
        throw new Error("not used");
      },
    },
    databaseId: "db",
    newId: () => "unused",
    now: () => new Date("2026-12-11T10:00:00Z"),
  };
  return { deps, rows };
};

describe("healthHoldRowId", () => {
  it("gives the first hold the row's own id", () => {
    expect(healthHoldRowId("set1")).toBe("set1");
  });

  it("gives a second hold on the same source an id that differs from the first", () => {
    const second = healthHoldRowId("set1", { notes: "Audit held note" });
    expect(second).not.toBe(healthHoldRowId("set1"));
    expect(second).toMatch(/^h_[0-9a-f]{30}$/);
  });

  it("derives the same id for the same source and values, so a retry writes the same row", () => {
    expect(healthHoldRowId("set1", { notes: "a" })).toBe(healthHoldRowId("set1", { notes: "a" }));
  });

  it("derives different ids for different values and for different sources", () => {
    expect(healthHoldRowId("set1", { notes: "a" })).not.toBe(healthHoldRowId("set1", { notes: "b" }));
    expect(healthHoldRowId("set1", { notes: "a" })).not.toBe(healthHoldRowId("set2", { notes: "a" }));
    expect(healthHoldRowId("set1", { notes: "a" })).not.toBe(healthHoldRowId("set1", { video_file_id: "a" }));
  });
});

describe("createHealthHold when the Function already holds the row's first hold id", () => {
  const base = { athleteId: "ath", sourceTable: "sets", sourceId: "set1" } as const;

  it("collides at the default id with a 409, which is what the audit hit", async () => {
    const { deps } = memoryDeps();
    await createHealthHold(deps, { ...base, values: { video_file_id: "clip1" } });
    await expect(createHealthHold(deps, { ...base, values: { notes: "Audit held note" } })).rejects.toMatchObject({ code: 409 });
  });

  it("coexists at the derived id, and leaves the first hold untouched", async () => {
    const { deps, rows } = memoryDeps();
    await createHealthHold(deps, { ...base, values: { video_file_id: "clip1" } });
    const values = { notes: "Audit held note" };
    const second = await createHealthHold(deps, { ...base, values, holdId: healthHoldRowId("set1", values) });
    expect(second.$id).toBe(healthHoldRowId("set1", values));
    expect(second.$id).not.toBe("set1");
    expect(rows.get("set1")).toMatchObject({ video_file_id: "clip1" });
    expect(rows.get("set1")).not.toHaveProperty("notes");
    expect(rows.size).toBe(2);
  });

  it("works the same when the gate is off and there is no first hold", async () => {
    const { deps, rows } = memoryDeps();
    const values = { notes: "Audit held note" };
    const only = await createHealthHold(deps, { ...base, values, holdId: healthHoldRowId("set1", values) });
    expect(rows.has(only.$id)).toBe(true);
    expect(rows.has("set1")).toBe(false);
  });
});
