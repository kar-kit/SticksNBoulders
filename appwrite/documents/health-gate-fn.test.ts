import { cascadeHeldDelete, consentStanding, enforceFile, enforceRow, gateOn } from "./health-gate-fn";
import { HealthWorld } from "./health-test-kit";
import { videoPermissions } from "./policy";
import { syncHealthVisibility } from "./health-sync";

/**
 * A client that goes round the browser. The athlete's session may create a
 * set, a session or a weigh-in (the table's permission says so), so the write
 * lands; the validate-row Function then runs this, and what a coach can read
 * afterwards is the answer.
 */

const A = "athlete_a";
const C = "coach_c";

describe("a write that bypasses the UI, without the consent", () => {
  it("a weigh-in created straight against Appwrite after the athlete withdrew is removed", async () => {
    const w = new HealthWorld(A, C);
    w.consentAt("health", true, "2026-11-30T09:00:00.000Z");
    w.consentAt("health", false, "2026-12-01T09:00:00.000Z");
    const row = w.addWeighIn("20261202");
    expect(w.coachSees("bodyweight_entries")).toHaveLength(1); // visible until the Function runs
    const outcome = await enforceRow(w.port, "bodyweight_entries", row, "create");
    expect(outcome).toMatchObject({ action: "remove-row", done: true });
    expect(w.coachSees("bodyweight_entries")).toEqual([]);
    expect(w.seenBy(A, "bodyweight_entries")).toEqual([]);
  });

  it("a weigh-in from an account with no consent row at all is withheld, never removed", async () => {
    const w = new HealthWorld(A, C);
    const row = w.addWeighIn("20261202");
    const outcome = await enforceRow(w.port, "bodyweight_entries", row, "create");
    expect(outcome).toMatchObject({ action: "withhold-row", done: true });
    expect(w.coachSees("bodyweight_entries")).toEqual([]);
    expect(w.seenBy(A, "bodyweight_entries")).toHaveLength(1);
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

  it("a clip uploaded round the browser after the athlete withdrew is deleted from storage", async () => {
    const w = new HealthWorld(A, C);
    w.consentAt("health", true, "2026-11-30T09:00:00.000Z");
    w.consentAt("health", false, "2026-12-01T09:00:00.000Z");
    w.addClip("clip9", false);
    const file = { $id: "clip9", $createdAt: "2026-12-02T00:00:00.000Z", $permissions: videoPermissions({ athleteId: A }) };
    expect(await enforceFile(w.port, "set_videos", file)).toMatchObject({ action: "remove-file", done: true });
    expect(w.files.has("set_videos/clip9")).toBe(false);
  });

  it("a clip from an account with no consent row at all is withheld, never deleted", async () => {
    const w = new HealthWorld(A, C);
    w.addClip("clip9", false);
    const file = { $id: "clip9", $createdAt: "2026-12-02T00:00:00.000Z", $permissions: videoPermissions({ athleteId: A }) };
    expect(await enforceFile(w.port, "set_videos", file)).toMatchObject({ action: "withhold-file", done: true });
    expect(w.files.has("set_videos/clip9")).toBe(true);
    expect(w.fileReadableBy("set_videos", "clip9", C)).toBe(false);
    expect(w.fileReadableBy("set_videos", "clip9", A)).toBe(true);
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
    const { w } = await held();
    // The set itself is gone (the athlete deleted it); the Function hears the delete.
    w.tables.sets = w.tables.sets.filter((r) => r.$id !== "s1");
    const outcome = await cascadeHeldDelete(w.port, "sets", "s1", A);
    expect(outcome).toMatchObject({ action: "cascade-holds", done: true });
    expect(w.get("health_holds", "s1")).toBeUndefined();
    expect(w.files.size).toBe(0);
    expect(w.get("health_holds", "s2")).toBeDefined();
    expect(w.get("health_holds", "ses1")).toBeDefined();
  });

  it("removes a second hold under a derived id too, so nothing of the row is left", async () => {
    const { w, syncHealthVisibility } = await held();
    // Written again while the first hold waited: the second value gets its own hold.
    w.get("sets", "s2")!.notes = "A later note";
    await syncHealthVisibility(w.store, A);
    expect(w.seenBy(A, "health_holds").filter((h) => h.source_id === "s2")).toHaveLength(2);
    w.tables.sets = w.tables.sets.filter((r) => r.$id !== "s2");
    const outcome = await cascadeHeldDelete(w.port, "sets", "s2", A);
    expect(outcome).toMatchObject({ done: true });
    expect(w.seenBy(A, "health_holds").filter((h) => h.source_id === "s2")).toEqual([]);
  });

  it("does the same for a session's note", async () => {
    const { w } = await held();
    w.tables.sessions = [];
    expect(await cascadeHeldDelete(w.port, "sessions", "ses1", A)).toMatchObject({ done: true });
    expect(w.get("health_holds", "ses1")).toBeUndefined();
  });

  it("does not take a hold that names a row of the other table with the same id", async () => {
    const { w } = await held();
    await cascadeHeldDelete(w.port, "sessions", "s1", A);
    expect(w.get("health_holds", "s1")).toBeDefined();
  });

  it("answers allow for a table that has no holds, and does nothing for a set with none", async () => {
    const w = new HealthWorld(A, C);
    expect(await cascadeHeldDelete(w.port, "bodyweight_entries", "x", A)).toMatchObject({ action: "allow" });
    expect(await cascadeHeldDelete(w.port, "sets", "none", A)).toMatchObject({ action: "cascade-holds", done: true });
    expect(w.log).toEqual([]);
  });

  it("reports not done, and keeps the hold, when a file cannot be deleted, so the Function answers 500", async () => {
    const { w } = await held();
    w.port.deleteFile = async () => {
      throw new Error("storage down");
    };
    const outcome = await cascadeHeldDelete(w.port, "sets", "s1", A);
    expect(outcome).toMatchObject({ action: "cascade-holds", done: false });
    expect(w.get("health_holds", "s1")).toBeDefined();
  });
});

describe("the Function's consent read (B1)", () => {
  it("asks for the newest rows first, so the latest word is in the page however long the history", async () => {
    const { restPort } = await import("./health-gate-fn");
    const listRows = vi.fn(async () => []);
    const port = restPort(
      { writer: new HealthWorld(A, C).writer, listRows, getRow: async () => null, setFilePermissions: async () => "ok", getFilePermissions: async () => null, deleteFile: async () => {} },
      "sticksnboulders",
    );
    await port.listConsents(A);
    expect(listRows).toHaveBeenCalledWith("consents", { user_id: A }, 200, { orderDesc: "accepted_at" });
  });
});


describe("a write the Function sees after the consent was withdrawn (consent at creation time)", () => {
  /** Granted, a weigh-in and a clip made, then withdrawn: the Function is behind. */
  function lateWorld() {
    const w = new HealthWorld(A, C);
    w.consentAt("health", true, "2026-11-01T09:00:00.000Z");
    w.consentAt("health", false, "2026-12-02T12:00:00.000Z");
    return w;
  }

  it("withholds a weigh-in created while the consent was held, and deletes nothing", async () => {
    const w = lateWorld();
    const row = w.addWeighIn("20261201");
    row.$createdAt = "2026-12-01T10:00:00.000Z";
    const outcome = await enforceRow(w.port, "bodyweight_entries", row, "create");
    expect(outcome).toMatchObject({ action: "withhold-row", done: true });
    expect(w.seenBy(A, "bodyweight_entries")).toHaveLength(1);
    expect(w.coachSees("bodyweight_entries")).toEqual([]);
    expect(w.log.some((l) => l.startsWith("delete"))).toBe(false);
  });

  it("still deletes one created after the withdrawal", async () => {
    const w = lateWorld();
    const row = w.addWeighIn("20261203");
    row.$createdAt = "2026-12-03T10:00:00.000Z";
    expect(await enforceRow(w.port, "bodyweight_entries", row, "create")).toMatchObject({ action: "remove-row", done: true });
    expect(w.seenBy(A, "bodyweight_entries")).toEqual([]);
  });

  it("withholds a clip uploaded while the consent was held, and deletes one uploaded after", async () => {
    const w = lateWorld();
    w.addClip("lawful", false);
    w.addClip("unlawful", false);
    const stamp = videoPermissions({ athleteId: A });
    expect(await enforceFile(w.port, "set_videos", { $id: "lawful", $createdAt: "2026-12-01T10:00:00.000Z", $permissions: stamp })).toMatchObject({ action: "withhold-file", done: true });
    expect(w.files.has("set_videos/lawful")).toBe(true);
    expect(w.fileReadableBy("set_videos", "lawful", C)).toBe(false);
    expect(w.fileReadableBy("set_videos", "lawful", A)).toBe(true);
    expect(await enforceFile(w.port, "set_videos", { $id: "unlawful", $createdAt: "2026-12-03T10:00:00.000Z", $permissions: stamp })).toMatchObject({ action: "remove-file", done: true });
    expect(w.files.has("set_videos/unlawful")).toBe(false);
  });

  it("never deletes when it cannot tell when the row was created", async () => {
    const w = new HealthWorld(A, C);
    const row = w.addWeighIn("20261202");
    delete row.$createdAt;
    expect(await enforceRow(w.port, "bodyweight_entries", row, "create")).toMatchObject({ action: "withhold-row" });
    expect(w.seenBy(A, "bodyweight_entries")).toHaveLength(1);
  });

  it("an account restored while the gate is on: every old row is withheld or held, none deleted, for a withdrawn account", async () => {
    const w = lateWorld();
    for (const day of ["20261105", "20261110", "20261120"]) {
      const row = w.addWeighIn(day);
      row.$createdAt = `2026-11-${day.slice(6)}T08:00:00.000Z`;
      await enforceRow(w.port, "bodyweight_entries", row, "create");
    }
    expect(w.seenBy(A, "bodyweight_entries")).toHaveLength(3);
    expect(w.coachSees("bodyweight_entries")).toEqual([]);
  });
});

describe("a wording version the Function does not know (version skew)", () => {
  it("does nothing for a grant to another wording: not deleted, not withheld, not held", async () => {
    const w = new HealthWorld(A, C);
    w.consent("health", true, "2099-01-01"); // the app moved on; this bundle did not
    const weigh = w.addWeighIn("20261202");
    const set = w.addSet("s1", { notes: "Knee" });
    expect(await enforceRow(w.port, "bodyweight_entries", weigh, "create")).toMatchObject({ action: "allow" });
    expect(await enforceRow(w.port, "sets", set, "create")).toMatchObject({ action: "allow" });
    const file = { $id: "c", $createdAt: "2026-12-02T00:00:00.000Z", $permissions: videoPermissions({ athleteId: A }) };
    w.addClip("c", false);
    expect(await enforceFile(w.port, "set_videos", file)).toMatchObject({ action: "allow" });
    expect(w.coachSees("bodyweight_entries")).toHaveLength(1);
    expect(w.files.has("set_videos/c")).toBe(true);
    expect(w.log).toEqual([]);
  });

  it("reads the wording from the port when the deploy names it, so a bump needs no rebuild", async () => {
    const w = new HealthWorld(A, C);
    w.consent("health", true, "2099-01-01");
    expect((await consentStanding({ ...w.port, healthVersion: "2099-01-01" }, A, null)).held).toBe(true);
    expect((await consentStanding(w.port, A, null)).held).toBeNull();
  });

  it("still acts on a withdrawal and on never agreeing, whatever the wording", async () => {
    const w = new HealthWorld(A, C);
    expect((await consentStanding(w.port, A, null)).held).toBe(false);
    w.consent("health", true, "2099-01-01");
    w.consent("health", false, "2099-01-01");
    expect((await consentStanding(w.port, A, null)).held).toBe(false);
  });
});

describe("a clip pointer at somebody else's file (the authorisation hole)", () => {
  const B = "athlete_b";
  function attack() {
    const w = new HealthWorld(A, C);
    // B's real clip, poster and proxy, stamped as B's and readable by B's coach.
    w.addClip("bclip", true, B);
    const stampB = JSON.stringify([...w.files.values()].filter((f) => f.$id.startsWith("bclip")));
    // A writes their own set, pointing at B's clip, poster and proxy.
    w.addSet("evil", { video_file_id: "bclip", video_poster_id: "bclip_poster", video_proxy_id: "bclip_proxy" });
    return { w, stampB };
  }

  it("the Function holds A's row and leaves B's files exactly as they were", async () => {
    const { w, stampB } = attack();
    const outcome = await enforceRow(w.port, "sets", w.get("sets", "evil")!, "create");
    expect(outcome).toMatchObject({ action: "hold-fields", done: true });
    expect(JSON.stringify([...w.files.values()].filter((f) => f.$id.startsWith("bclip")))).toBe(stampB);
    expect(w.get("sets", "evil")?.video_file_id ?? null).toBeNull();
  });

  it("the sync restamps none of B's files, on withdrawal or on re-grant", async () => {
    const { w, stampB } = attack();
    await syncHealthVisibility(w.store, A);
    expect(JSON.stringify([...w.files.values()].filter((f) => f.$id.startsWith("bclip")))).toBe(stampB);
    w.consent("health", true);
    await syncHealthVisibility(w.store, A);
    expect(JSON.stringify([...w.files.values()].filter((f) => f.$id.startsWith("bclip")))).toBe(stampB);
  });

  it("deleting A's set deletes none of B's files, even with a hold that names them", async () => {
    const { w, stampB } = attack();
    await syncHealthVisibility(w.store, A);
    w.tables.sets = w.tables.sets.filter((r) => r.$id !== "evil");
    expect(await cascadeHeldDelete(w.port, "sets", "evil", A)).toMatchObject({ done: true });
    expect(JSON.stringify([...w.files.values()].filter((f) => f.$id.startsWith("bclip")))).toBe(stampB);
    expect(w.log.some((l) => l.startsWith("delete file"))).toBe(false);
  });

  it("a forged set naming A, pointing at A's own clip, is not held and its deletion takes nothing of A's", async () => {
    const w = new HealthWorld(A, C);
    w.addClip("aclip");
    // Written by B's session: B's stamp, A's name in the columns.
    w.addSet("forged", { video_file_id: "aclip", notes: "B wrote this", $permissions: [`read("team:circle_${A}")`, `update("user:${B}")`, `delete("user:${B}")`] });
    await syncHealthVisibility(w.store, A);
    expect(w.get("health_holds", "forged")).toBeUndefined();
    expect(w.get("sets", "forged")?.notes).toBe("B wrote this"); // not this athlete's row: left as it is
    // Even if a hold for it exists, the Function's cascade for a forged row does nothing.
    const { deletedRowIsAuthentic } = await import("./health-gate-fn");
    expect(deletedRowIsAuthentic("sets", w.get("sets", "forged")!)).toBe(false);
  });

  it("a hold belonging to another athlete is not taken by a delete that names this one", async () => {
    const w = new HealthWorld(A, C);
    w.tables.health_holds = [{ $id: "x1", athlete_id: B, source_table: "sets", source_id: "x1", video_file_id: "bclip", held_at: "2026-12-01T00:00:00.000Z", $permissions: [`read("user:${B}")`] }];
    w.addClip("bclip", false, B);
    await cascadeHeldDelete(w.port, "sets", "x1", A);
    expect(w.get("health_holds", "x1")).toBeDefined();
    expect(w.files.has("set_videos/bclip")).toBe(true);
  });
});

describe("sick-day notes and an athlete's replies", () => {
  it("a sick day written round the browser keeps its call-in and loses the note to a hold", async () => {
    const w = new HealthWorld(A, C);
    const row = w.addSickDay("sick1", { note: "Flu, back Thursday" });
    expect(await enforceRow(w.port, "sick_days", row, "create")).toMatchObject({ action: "hold-fields", done: true });
    const seen = w.coachSees("sick_days")[0];
    expect(seen).toMatchObject({ starts_on: "2026-12-01", ends_on: "2026-12-03" });
    expect(seen.note ?? null).toBeNull();
    expect(w.seenBy(A, "health_holds")[0]).toMatchObject({ source_table: "sick_days", notes: "Flu, back Thursday" });
    expect(w.coachSees("health_holds")).toEqual([]);
  });

  it("an athlete's reply created after a withdrawal is removed; withheld when created under consent or with no consent row", async () => {
    const none = new HealthWorld(A, C);
    const noRow = none.addComment("c0");
    expect(await enforceRow(none.port, "set_comments", noRow, "create")).toMatchObject({ action: "withhold-row", done: true });
    expect(none.get("set_comments", "c0")).toBeDefined();
    expect(none.coachSees("set_comments")).toEqual([]);

    const w = new HealthWorld(A, C);
    w.consentAt("health", true, "2026-11-30T09:00:00.000Z");
    w.consentAt("health", false, "2026-12-01T09:00:00.000Z");
    const reply = w.addComment("c1");
    expect(await enforceRow(w.port, "set_comments", reply, "create")).toMatchObject({ action: "remove-row", done: true });
    expect(w.get("set_comments", "c1")).toBeUndefined();

    const late = new HealthWorld(A, C);
    late.consentAt("health", true, "2026-11-30T09:00:00.000Z");
    late.consentAt("health", false, "2026-12-02T12:00:00.000Z");
    const row = late.addComment("c2", { $createdAt: "2026-12-01T10:00:00.000Z" });
    expect(await enforceRow(late.port, "set_comments", row, "create")).toMatchObject({ action: "withhold-row", done: true });
    expect(late.coachSees("set_comments")).toEqual([]);
    expect(late.seenBy(A, "set_comments")).toHaveLength(1);
  });

  it("a coach's own comment is never touched", async () => {
    const w = new HealthWorld(A, C);
    const note = w.addComment("coach1", { author_id: C });
    expect(await enforceRow(w.port, "set_comments", note, "create")).toMatchObject({ action: "allow" });
    expect(w.coachSees("set_comments")).toHaveLength(1);
  });
});
