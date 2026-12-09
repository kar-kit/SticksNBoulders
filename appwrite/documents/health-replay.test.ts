import { SET_NOTES_MAX } from "./write";
import { gateRowWriter, planReplay } from "./health-writer";
import type { RowWriter } from "./row-writer";

/**
 * A note typed offline reaches the gate after the consent is gone. Dropping it
 * would delete what the athlete wrote; writing it would store health data
 * without consent. It is parked, and written when the consent is back.
 */

describe("planReplay", () => {
  it("writes a parked note onto a row with none", () => {
    expect(planReplay("sets", null, "Knee")).toEqual({ action: "write", notes: "Knee" });
    expect(planReplay("sets", "   ", "Knee")).toEqual({ action: "write", notes: "Knee" });
  });

  it("drops one the row already has, whole or as one part of an earlier join", () => {
    expect(planReplay("sets", "Knee", "Knee")).toEqual({ action: "drop" });
    expect(planReplay("sets", "Later\n\nKnee", "Knee")).toEqual({ action: "drop" });
  });

  it("does not take a different note for a duplicate because it sits inside a longer one", () => {
    expect(planReplay("sets", "Knee twinged, then eased", "Knee twinged")).toEqual({
      action: "write",
      notes: "Knee twinged, then eased\n\nKnee twinged",
    });
  });

  it("drops a blank one", () => {
    expect(planReplay("sets", "x", "  ")).toEqual({ action: "drop" });
  });

  it("joins two different notes when they fit, so neither is lost", () => {
    expect(planReplay("sets", "Later words", "Parked words")).toEqual({ action: "write", notes: "Later words\n\nParked words" });
  });

  it("keeps it parked when the two do not fit one column", () => {
    expect(planReplay("sets", "x".repeat(SET_NOTES_MAX - 3), "parked")).toEqual({ action: "keep" });
  });
});

describe("planReplay for a sick day", () => {
  it("writes into an empty note, and keeps the parked one when a join would not fit the 200 characters", () => {
    expect(planReplay("sick_days", null, "Flu")).toEqual({ action: "write", notes: "Flu" });
    expect(planReplay("sick_days", "x".repeat(190), "Flu, back Thursday")).toEqual({ action: "keep" });
  });
});

describe("the gated writer and a note it leaves out", () => {
  const inner = () => {
    const calls: Array<Record<string, unknown>> = [];
    const writer: RowWriter = {
      createRow: async (p) => (calls.push({ op: "create", ...p }), p as never),
      updateRow: async (p) => (calls.push({ op: "update", ...p }), p as never),
      deleteRow: async (p) => (calls.push({ op: "delete", ...p }), p as never),
    };
    return { calls, writer };
  };

  it("hands the note to park, and writes the rest of the row", async () => {
    const { calls, writer } = inner();
    const parked: unknown[] = [];
    const gated = gateRowWriter(writer, { allowed: async () => false }, (n) => parked.push(n));
    await gated.updateRow({ databaseId: "db", tableId: "sets", rowId: "s1", data: { reps: 5, notes: "Knee" } });
    expect(parked).toEqual([{ tableId: "sets", rowId: "s1", notes: "Knee" }]);
    expect(calls[0].data).toEqual({ reps: 5 });
  });

  it("parks nothing while the consent is held, and writes the note", async () => {
    const { calls, writer } = inner();
    const parked: unknown[] = [];
    const gated = gateRowWriter(writer, { allowed: async () => true }, (n) => parked.push(n));
    await gated.updateRow({ databaseId: "db", tableId: "sets", rowId: "s1", data: { notes: "Knee" } });
    expect(parked).toEqual([]);
    expect(calls[0].data).toEqual({ notes: "Knee" });
  });

  it("parks nothing for a cleared or blank note: removing data is always allowed", async () => {
    const { writer } = inner();
    const parked: unknown[] = [];
    const gated = gateRowWriter(writer, { allowed: async () => false }, (n) => parked.push(n));
    await gated.updateRow({ databaseId: "db", tableId: "sets", rowId: "s1", data: { notes: null } });
    await gated.updateRow({ databaseId: "db", tableId: "sets", rowId: "s1", data: { notes: "  " } });
    expect(parked).toEqual([]);
  });

  it("parks a sick day's note, which is the `note` column, and writes the rest (round-2 L1)", async () => {
    const { calls, writer } = inner();
    const parked: unknown[] = [];
    const gated = gateRowWriter(writer, { allowed: async () => false }, (n) => parked.push(n));
    await gated.createRow({ databaseId: "db", tableId: "sick_days", rowId: "sd1", data: { starts_on: "2026-12-01", ends_on: "2026-12-03", note: "Flu" } });
    expect(parked).toEqual([{ tableId: "sick_days", rowId: "sd1", notes: "Flu" }]);
    expect(calls[0].data).toEqual({ starts_on: "2026-12-01", ends_on: "2026-12-03" });
  });

  it("works with no park function, as before", async () => {
    const { calls, writer } = inner();
    const gated = gateRowWriter(writer, { allowed: async () => false });
    await gated.updateRow({ databaseId: "db", tableId: "sets", rowId: "s1", data: { reps: 5, notes: "Knee" } });
    expect(calls[0].data).toEqual({ reps: 5 });
  });
});
