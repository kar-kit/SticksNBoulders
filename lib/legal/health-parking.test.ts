import { clearParked, parkNote, parkedFor, unpark } from "./health-parking";

/** Notes kept on the device while the health consent is not held (docs/health-consent-gate.md). */

beforeEach(() => window.localStorage.clear());

describe("parked notes", () => {
  it("keeps a note per row, and a later note replaces an earlier one", () => {
    parkNote("u1", { tableId: "sets", rowId: "s1", notes: "first" });
    parkNote("u1", { tableId: "sets", rowId: "s2", notes: "other" });
    parkNote("u1", { tableId: "sets", rowId: "s1", notes: "second" });
    expect(parkedFor("u1").map((p) => [p.rowId, p.notes])).toEqual([["s2", "other"], ["s1", "second"]]);
  });

  it("keeps one user's notes apart from another's on a shared phone", () => {
    parkNote("u1", { tableId: "sessions", rowId: "ses1", notes: "mine" });
    expect(parkedFor("u2")).toEqual([]);
  });

  it("parks a sick day's note too", () => {
    parkNote("u1", { tableId: "sick_days", rowId: "sd1", notes: "Flu" });
    expect(parkedFor("u1")).toMatchObject([{ tableId: "sick_days", rowId: "sd1", notes: "Flu" }]);
  });

  it("parks only a set's, a session's or a sick day's note", () => {
    parkNote("u1", { tableId: "bodyweight_entries", rowId: "x", notes: "no" });
    expect(parkedFor("u1")).toEqual([]);
  });

  it("unparks one row, and clears everything on a delete", () => {
    parkNote("u1", { tableId: "sets", rowId: "s1", notes: "a" });
    parkNote("u1", { tableId: "sets", rowId: "s2", notes: "b" });
    unpark("u1", "sets", "s1");
    expect(parkedFor("u1").map((p) => p.rowId)).toEqual(["s2"]);
    clearParked("u1");
    expect(parkedFor("u1")).toEqual([]);
    expect(window.localStorage.length).toBe(0);
  });

  it("reads corrupt storage as nothing parked, and never throws", () => {
    window.localStorage.setItem("snb-health-parked:u1", "{not json");
    expect(parkedFor("u1")).toEqual([]);
    window.localStorage.setItem("snb-health-parked:u1", JSON.stringify([{ tableId: "sets" }, { tableId: "sets", rowId: "s", notes: "ok", at: 1 }]));
    expect(parkedFor("u1")).toHaveLength(1);
  });
});
