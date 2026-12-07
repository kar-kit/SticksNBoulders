import { enforceFile, enforceRow, gateOn } from "./health-gate-fn";
import { HealthWorld } from "./health-test-kit";
import { videoPermissions } from "./policy";

/**
 * A client that goes round the browser. The athlete's session may create a
 * set, a session or a weigh-in (the table's permission says so), so the write
 * lands; the validate-row Function then runs this, and what a coach can read
 * afterwards is the answer.
 */

const A = "athlete_a";
const C = "coach_c";

describe("a write that bypasses the UI, without the consent", () => {
  it("a weigh-in created straight against Appwrite is removed", async () => {
    const w = new HealthWorld(A, C);
    const row = w.addWeighIn("20261202");
    expect(w.coachSees("bodyweight_entries")).toHaveLength(1); // visible until the Function runs
    const outcome = await enforceRow(w.port, "bodyweight_entries", row, "create");
    expect(outcome).toMatchObject({ action: "remove-row", done: true });
    expect(w.coachSees("bodyweight_entries")).toEqual([]);
    expect(w.seenBy(A, "bodyweight_entries")).toEqual([]);
  });

  it("a weigh-in edited straight against Appwrite is withheld, and the earlier one is not destroyed", async () => {
    const w = new HealthWorld(A, C);
    const row = w.addWeighIn("20261202");
    const outcome = await enforceRow(w.port, "bodyweight_entries", row, "update");
    expect(outcome).toMatchObject({ action: "withhold-row", done: true });
    expect(w.coachSees("bodyweight_entries")).toEqual([]);
    expect(w.seenBy(A, "bodyweight_entries")).toHaveLength(1);
  });

  it("a set created with a note and a clip pointer reaches the coach without either, and the athlete keeps both in a hold", async () => {
    const w = new HealthWorld(A, C);
    w.addClip("clip1");
    const row = w.addSet("s1", { notes: "Knee", video_file_id: "clip1", video_poster_id: "clip1_poster" });
    const outcome = await enforceRow(w.port, "sets", row, "create");
    expect(outcome).toMatchObject({ action: "hold-fields", done: true });
    const seen = w.coachSees("sets")[0];
    expect(seen).toMatchObject({ load_kg: 100, reps: 5 });
    expect(seen.notes ?? null).toBeNull();
    expect(seen.video_file_id ?? null).toBeNull();
    expect(w.fileReadableBy("set_videos", "clip1", C)).toBe(false);
    expect(w.seenBy(A, "health_holds")[0]).toMatchObject({ notes: "Knee", video_file_id: "clip1" });
    expect(w.coachSees("health_holds")).toEqual([]);
  });

  it("a session note is held the same way", async () => {
    const w = new HealthWorld(A, C);
    const row = w.addSession("ses1", { notes: "Slept badly" });
    await enforceRow(w.port, "sessions", row, "update");
    expect(w.coachSees("sessions")[0].notes ?? null).toBeNull();
    expect(w.seenBy(A, "health_holds")[0]).toMatchObject({ source_table: "sessions", notes: "Slept badly" });
  });

  it("a legacy note on a set the athlete merely edited is held, not lost", async () => {
    // The event cannot tell a note written before the gate from one written
    // around it, so neither is destroyed.
    const w = new HealthWorld(A, C);
    const row = w.addSet("s1", { notes: "Written in October", reps: 6 });
    await enforceRow(w.port, "sets", row, "update");
    expect(w.get("health_holds", "s1")?.notes).toBe("Written in October");
  });

  it("a set with a new note over an existing hold: the hold stands and the unconsented value is dropped", async () => {
    const w = new HealthWorld(A, C);
    const first = w.addSet("s1", { notes: "Consented, then withdrawn" });
    await enforceRow(w.port, "sets", first, "create");
    const row = w.get("sets", "s1")!;
    row.notes = "Typed round the browser";
    await enforceRow(w.port, "sets", { ...row }, "update");
    expect(w.get("sets", "s1")?.notes ?? null).toBeNull();
    expect(w.get("health_holds", "s1")?.notes).toBe("Consented, then withdrawn");
  });

  it("a clip uploaded round the browser is deleted from storage", async () => {
    const w = new HealthWorld(A, C);
    w.addClip("clip9", false);
    const file = { $id: "clip9", $permissions: videoPermissions({ athleteId: A }) };
    expect(await enforceFile(w.port, "set_videos", file)).toMatchObject({ action: "remove-file", done: true });
    expect(w.files.has("set_videos/clip9")).toBe(false);
  });

  it("leaves a set with no note and no clip alone, and reads nothing to decide that", async () => {
    const w = new HealthWorld(A, C);
    const read = vi.spyOn(w.port, "listConsents");
    const row = w.addSet("s1");
    expect(await enforceRow(w.port, "sets", row, "create")).toMatchObject({ action: "allow" });
    expect(read).not.toHaveBeenCalled();
  });
});

describe("the same writes with the consent held", () => {
  it("are left exactly as they are", async () => {
    const w = new HealthWorld(A, C);
    w.consent("health", true);
    w.addClip("clip1");
    const weigh = w.addWeighIn("20261202");
    const set = w.addSet("s1", { notes: "Knee", video_file_id: "clip1" });
    const before = JSON.stringify([w.tables, [...w.files.values()]]);
    expect(await enforceRow(w.port, "bodyweight_entries", weigh, "create")).toMatchObject({ action: "allow" });
    expect(await enforceRow(w.port, "sets", set, "create")).toMatchObject({ action: "allow" });
    expect(await enforceFile(w.port, "set_videos", { $id: "clip1", $permissions: videoPermissions({ athleteId: A }) })).toMatchObject({ action: "allow" });
    expect(JSON.stringify([w.tables, [...w.files.values()]])).toBe(before);
    expect(w.coachSees("bodyweight_entries")).toHaveLength(1);
  });
});

describe("failing open", () => {
  it("does nothing when the consent table cannot be read", async () => {
    const w = new HealthWorld(A, C);
    const weigh = w.addWeighIn("20261202");
    w.failNext.add("listConsents");
    expect(await enforceRow(w.port, "bodyweight_entries", weigh, "create")).toMatchObject({ action: "allow", reason: "consent could not be read" });
    expect(w.get("bodyweight_entries", weigh.$id as string)).toBeDefined();
  });

  it("reports a failed hold as not done, so the Function answers 500 and the log says so", async () => {
    const w = new HealthWorld(A, C);
    const row = w.addSet("s1", { notes: "x" });
    w.failNext.add("createRow");
    const outcome = await enforceRow(w.port, "sets", row, "create");
    expect(outcome.done).toBe(false);
    expect(w.get("sets", "s1")?.notes).toBe("x"); // never cleared without a hold
  });
});

describe("HEALTH_CONSENT_GATE", () => {
  it("is on only for the exact string", () => {
    expect(gateOn({ HEALTH_CONSENT_GATE: "on" })).toBe(true);
    for (const v of [undefined, "", "off", "true", "ON", "1"]) expect(gateOn({ HEALTH_CONSENT_GATE: v })).toBe(false);
  });
});

describe("a set or session deleted while its note or clip is held (B1)", () => {
  async function held() {
    const { syncHealthVisibility } = await import("./health-sync");
    const w = new HealthWorld(A, C);
    w.addSet("s1", { notes: "Left knee twinged", video_file_id: "clip1", video_poster_id: "clip1_poster", video_proxy_id: "clip1_proxy" });
    w.addSet("s2", { notes: "Felt heavy" });
    w.addSession("ses1", { notes: "Slept badly" });
    w.addClip("clip1");
    await syncHealthVisibility(w.store, A);
    return { w, syncHealthVisibility };
  }

  it("removes the hold and the clip, poster and proxy it kept, and no other athlete's or set's", async () => {
    const { cascadeHeldDelete } = await import("./health-gate-fn");
    const { w } = await held();
    // The set itself is gone (the athlete deleted it); the Function hears the delete.
    w.tables.sets = w.tables.sets.filter((r) => r.$id !== "s1");
    const outcome = await cascadeHeldDelete(w.port, "sets", "s1");
    expect(outcome).toMatchObject({ action: "cascade-holds", done: true });
    expect(w.get("health_holds", "s1")).toBeUndefined();
    expect(w.files.size).toBe(0);
    expect(w.get("health_holds", "s2")).toBeDefined();
    expect(w.get("health_holds", "ses1")).toBeDefined();
  });

  it("removes a second hold under a derived id too, so nothing of the row is left", async () => {
    const { cascadeHeldDelete } = await import("./health-gate-fn");
    const { w, syncHealthVisibility } = await held();
    // Written again while the first hold waited: the second value gets its own hold.
    w.get("sets", "s2")!.notes = "A later note";
    await syncHealthVisibility(w.store, A);
    expect(w.seenBy(A, "health_holds").filter((h) => h.source_id === "s2")).toHaveLength(2);
    w.tables.sets = w.tables.sets.filter((r) => r.$id !== "s2");
    const outcome = await cascadeHeldDelete(w.port, "sets", "s2");
    expect(outcome).toMatchObject({ done: true });
    expect(w.seenBy(A, "health_holds").filter((h) => h.source_id === "s2")).toEqual([]);
  });

  it("does the same for a session's note", async () => {
    const { cascadeHeldDelete } = await import("./health-gate-fn");
    const { w } = await held();
    w.tables.sessions = [];
    expect(await cascadeHeldDelete(w.port, "sessions", "ses1")).toMatchObject({ done: true });
    expect(w.get("health_holds", "ses1")).toBeUndefined();
  });

  it("does not take a hold that names a row of the other table with the same id", async () => {
    const { cascadeHeldDelete } = await import("./health-gate-fn");
    const { w } = await held();
    await cascadeHeldDelete(w.port, "sessions", "s1");
    expect(w.get("health_holds", "s1")).toBeDefined();
  });

  it("answers allow for a table that has no holds, and does nothing for a set with none", async () => {
    const { cascadeHeldDelete } = await import("./health-gate-fn");
    const w = new HealthWorld(A, C);
    expect(await cascadeHeldDelete(w.port, "bodyweight_entries", "x")).toMatchObject({ action: "allow" });
    expect(await cascadeHeldDelete(w.port, "sets", "none")).toMatchObject({ action: "cascade-holds", done: true });
    expect(w.log).toEqual([]);
  });

  it("reports not done, and keeps the hold, when a file cannot be deleted, so the Function answers 500", async () => {
    const { cascadeHeldDelete } = await import("./health-gate-fn");
    const { w } = await held();
    w.port.deleteFile = async () => {
      throw new Error("storage down");
    };
    const outcome = await cascadeHeldDelete(w.port, "sets", "s1");
    expect(outcome).toMatchObject({ action: "cascade-holds", done: false });
    expect(w.get("health_holds", "s1")).toBeDefined();
  });
});

describe("the Function's consent read (B1)", () => {
  it("asks for the newest rows first, so the latest word is in the page however long the history", async () => {
    const { restPort } = await import("./health-gate-fn");
    const listRows = vi.fn(async () => []);
    const port = restPort(
      { writer: new HealthWorld(A, C).writer, listRows, getRow: async () => null, setFilePermissions: async () => "ok", deleteFile: async () => {} },
      "sticksnboulders",
    );
    await port.listConsents(A);
    expect(listRows).toHaveBeenCalledWith("consents", { user_id: A }, 200, { orderDesc: "accepted_at" });
  });
});
