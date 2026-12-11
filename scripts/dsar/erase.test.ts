// @vitest-environment node
import { circleTeamId } from "../../appwrite/documents/circle";
import { programPermissions, referenceMaxPermissions } from "../../appwrite/documents/policy";
import { consentSubjectId, ERASED_PLACEHOLDER } from "./scope";
import { applyErasure, nothingLeft, planErasure, refusal, summarise } from "./erase";
import { A, B, C, Z, mentions, world } from "./fixtures";

/**
 * The erasure against an in-memory instance. Never a live one: these prove the
 * order, the scope and the re-run, which is everything that cannot be checked
 * by reading a real instance afterwards without having already erased someone.
 */

describe("dry run", () => {
  it("plans without touching anything", async () => {
    const store = world();
    const before = store.snapshot();
    const plan = await planErasure(store, A);
    summarise(plan);
    refusal(plan, { yes: false, coachOk: false });
    expect(store.mutations).toEqual([]);
    expect(store.snapshot()).toEqual(before);
  });

  it("counts every table, bucket and membership for an athlete", async () => {
    const plan = await planErasure(world(), A);
    const summary = summarise(plan);
    expect(summary.tables).toEqual({
      comment_reactions: { delete: 1, anonymise: 0, retain: 0 },
      set_comments: { delete: 2, anonymise: 0, retain: 0 },
      thread_reads: { delete: 1, anonymise: 0, retain: 0 },
      set_reviews: { delete: 1, anonymise: 0, retain: 0 },
      sets: { delete: 2, anonymise: 0, retain: 0 },
      sessions: { delete: 1, anonymise: 0, retain: 0 },
      stats_rollups: { delete: 1, anonymise: 0, retain: 0 },
      bodyweight_entries: { delete: 1, anonymise: 0, retain: 0 },
      sick_days: { delete: 1, anonymise: 0, retain: 0 },
      reference_maxes: { delete: 2, anonymise: 0, retain: 0 },
      prescriptions: { delete: 0, anonymise: 1, retain: 0 },
      program_days: { delete: 0, anonymise: 1, retain: 0 },
      program_weeks: { delete: 0, anonymise: 1, retain: 0 },
      program_blocks: { delete: 0, anonymise: 1, retain: 0 },
      programs: { delete: 0, anonymise: 1, retain: 0 },
      exercises: { delete: 1, anonymise: 0, retain: 0 },
      coach_athlete_links: { delete: 1, anonymise: 0, retain: 0 },
      push_subscriptions: { delete: 1, anonymise: 0, retain: 0 },
      // A's switches and the email planned FOR A go; the coach's row about A's session is the coach's.
      email_prefs: { delete: 1, anonymise: 0, retain: 0 },
      email_outbox: { delete: 1, anonymise: 0, retain: 0 },
      api_requests: { delete: 1, anonymise: 0, retain: 0 },
      api_tokens: { delete: 1, anonymise: 0, retain: 0 },
      consents: { delete: 0, anonymise: 1, retain: 0 },
      access_codes: { delete: 0, anonymise: 1, retain: 0 },
      health_holds: { delete: 1, anonymise: 0, retain: 0 },
      profiles: { delete: 1, anonymise: 0, retain: 0 },
    });
    // clipB1 is pointed at by setA2 but stamped to B: never in scope.
    expect(summary.buckets).toEqual({ set_videos: 2, set_video_posters: 1, set_video_proxies: 1, avatars: 1 });
    expect(plan.foreignFiles.map((f) => f.fileId)).toEqual(["clipB1"]);
    expect(plan.coachedAthletes).toEqual([]);
    expect(summary.memberships).toBe(1); // C, in A's circle
    expect(plan.circleExists).toBe(true);
  });

  it("orders children before parents", async () => {
    const plan = await planErasure(world(), A);
    const at = (table: string) => plan.rows.findIndex((r) => r.tableId === table);
    expect(at("comment_reactions")).toBeLessThan(at("set_comments"));
    expect(at("sets")).toBeLessThan(at("sessions"));
    expect(at("prescriptions")).toBeLessThan(at("programs"));
    expect(at("profiles")).toBe(plan.rows.length - 1);
  });
});

describe("--yes", () => {
  it("erases exactly the athlete, and nobody else", async () => {
    const store = world();
    const bRowsBefore = JSON.stringify([...store.rows.values()].flatMap((m) => [...m.values()]).filter((r) => r.athlete_id === B || r.user_id === B));
    const result = await applyErasure(store, await planErasure(store, A));

    expect(result.errors).toEqual([]);
    expect(result.stoppedAt).toBe("done");
    expect(result.accountRemoved).toBe(true);
    expect(result.circleRemoved).toBe(true);
    expect(store.accounts.has(A)).toBe(false);
    expect(store.teams.has(circleTeamId(A))).toBe(false);

    // Nothing left that names A, in a column or a permission.
    expect(mentions(store, A)).toEqual([]);

    // Both of A's maxes go: the coach's row and A's own self-reported one (v33).
    expect([...store.rows.get("reference_maxes")!.keys()]).toEqual(["rmB"]);

    // The program C wrote for A is now C's unassigned template, off the calendar.
    const program = store.rows.get("programs")!.get("prgA")!;
    expect(program.athlete_id).toBeNull();
    expect(program.start_on).toBeNull();
    expect(program.$permissions).toEqual(programPermissions({ coachId: C, athleteId: null }));
    expect(store.rows.get("program_days")!.get("prgA-day")!.scheduled_on).toBeNull();

    // Files: A's four gone, B's clip and C's picture kept.
    expect([...store.files.get("set_videos")!.keys()]).toEqual(["clipB1"]);
    expect([...store.files.get("avatars")!.keys()]).toEqual(["coachC_abcd1234"]);
    expect(store.files.get("set_video_posters")!.size).toBe(0);
    expect(store.files.get("set_video_proxies")!.size).toBe(0);

    // B, C and Z untouched: B's rows identical, C's comment on B kept, C still coaches B.
    expect(JSON.stringify([...store.rows.values()].flatMap((m) => [...m.values()]).filter((r) => r.athlete_id === B || r.user_id === B))).toBe(bRowsBefore);
    expect(store.rows.get("set_comments")!.has("cmtCB")).toBe(true);
    expect(store.rows.get("coach_athlete_links")!.has("lnkB")).toBe(true);
    expect(store.teams.get(circleTeamId(B))!.map((m) => m.userId).sort()).toEqual([B, C].sort());
    expect(store.accounts.has(Z)).toBe(true);
    expect(store.rows.get("exercises")!.has("exC")).toBe(true);
  });

  it("keeps the consent row as evidence, minimised: hashed id, no permissions, nothing added", async () => {
    const store = world();
    const before = { ...store.rows.get("consents")!.get("conA")! };
    await applyErasure(store, await planErasure(store, A));
    const after = store.rows.get("consents")!.get("conA")!;
    expect(after.user_id).toBe(consentSubjectId(A));
    expect(after.$permissions).toEqual([]);
    for (const key of ["kind", "version", "granted", "source", "accepted_at"]) expect(after[key]).toBe(before[key]);
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
  });

  it("clears the coach's free text on the anonymised program, and leaves the coach's own template alone", async () => {
    const store = world();
    await applyErasure(store, await planErasure(store, A));
    for (const [table, id] of [["programs", "prgA"], ["program_blocks", "prgA-blk"], ["program_weeks", "prgA-wk"], ["program_days", "prgA-day"], ["prescriptions", "prgA-rx"]]) {
      const row = store.rows.get(table)!.get(id)!;
      expect(row.notes, `${table}/${id}`).toBeNull();
      expect(row.athlete_id).toBeNull();
    }
    // Structure kept.
    expect(store.rows.get("programs")!.get("prgA")!.name).toBe("Block prgA");
    expect(store.rows.get("prescriptions")!.get("prgA-rx")!).toMatchObject({ set_count: 3, reps: 5, load: "75%" });
    // The coach's template and B's program untouched.
    expect(store.rows.get("programs")!.get("prgT")!.notes).toBe("Coach note on prgT");
    expect(store.rows.get("program_days")!.get("prgB-day")!.notes).toBe("Day note on prgB");
  });

  it("cuts access before it deletes anything, and deletes files before rows", async () => {
    const store = world();
    await applyErasure(store, await planErasure(store, A));
    const first = (prefix: string) => store.mutations.findIndex((m) => m.startsWith(prefix));
    const last = (prefix: string) => store.mutations.map((m) => m.startsWith(prefix)).lastIndexOf(true);
    expect(last("removeMembership")).toBeLessThan(first("removeFile"));
    expect(last("removeFile")).toBeLessThan(first("removeRow"));
    expect(last("removeRow")).toBeLessThan(first("removeTeam"));
    expect(store.mutations.at(-1)).toBe(`removeAccount ${A}`);
  });

  it("is a no-op the second time", async () => {
    const store = world();
    await applyErasure(store, await planErasure(store, A));
    const after = store.snapshot();
    store.mutations.length = 0;

    const again = await planErasure(store, A);
    expect(again.accountExists).toBe(false);
    expect(nothingLeft(again)).toBe(true);
    expect(again.circleExists).toBe(false);
    const result = await applyErasure(store, again);
    expect(result.errors).toEqual([]);
    expect(result.accountRemoved).toBe(false); // already gone: "absent", not an error
    expect(store.mutations).toEqual([`removeTeam ${circleTeamId(A)}`, `removeAccount ${A}`]);
    expect(store.snapshot()).toEqual(after);
  });
});

describe("a coach with linked athletes", () => {
  it("is refused without --coach-ok, and the refusal names the count", async () => {
    const plan = await planErasure(world(), C);
    expect(plan.coachedAthletes).toEqual([
      { athleteId: A, name: "Alex Athlete" },
      { athleteId: B, name: "Bea Athlete" },
    ]);
    expect(refusal(plan, { yes: true, coachOk: false })).toMatch(/coaches 2 linked athlete/);
    expect(refusal(plan, { yes: true, coachOk: true })).toBeNull();
  });

  it("with --coach-ok: revokes both links, deletes what the coach wrote, keeps the athletes' own data", async () => {
    const store = world();
    const result = await applyErasure(store, await planErasure(store, C));
    expect(result.errors).toEqual([]);
    expect(result.stoppedAt).toBe("done");

    // Access: out of both athletes' circles, both athletes still in their own.
    expect(store.teams.get(circleTeamId(A))!.map((m) => m.userId)).toEqual([A]);
    expect(store.teams.get(circleTeamId(B))!.map((m) => m.userId)).toEqual([B]);
    expect(store.rows.get("coach_athlete_links")!.size).toBe(0);

    // Everything the coach wrote is gone: programs (all three), comments, reviews, read marks, code.
    expect(store.rows.get("programs")!.size).toBe(0);
    expect(store.rows.get("prescriptions")!.size).toBe(0);
    expect([...store.rows.get("set_comments")!.keys()].sort()).toEqual(["cmtAA", "cmtBB"]);
    expect(store.rows.get("set_reviews")!.size).toBe(0);
    expect(store.rows.get("thread_reads")!.size).toBe(0);
    expect(store.rows.get("invite_codes")!.size).toBe(0);

    // The athletes' maxes stay, number and stamp unchanged; C's id is replaced.
    expect(store.rows.get("reference_maxes")!.get("rmA")!.recorded_by).toBe(ERASED_PLACEHOLDER);
    expect(store.rows.get("reference_maxes")!.get("rmB")!.recorded_by).toBe(ERASED_PLACEHOLDER);
    expect(store.rows.get("reference_maxes")!.get("rmB")!.value_kg).toBe(90);
    expect(store.rows.get("reference_maxes")!.get("rmB")!.$permissions).toEqual(referenceMaxPermissions({ athleteId: B }));
    expect(result.rowsAnonymised.reference_maxes).toBe(2);
    expect(result.rowsRetained).toBe(0);

    // And the athletes' own training is untouched.
    expect(store.rows.get("sets")!.size).toBe(4);
    expect(store.rows.get("profiles")!.has(A)).toBe(true);
    expect([...store.files.get("avatars")!.keys()]).toEqual(["athA_abcd1234"]);

    // Nothing names or grants C any more.
    expect(mentions(store, C)).toEqual([]);
    expect(store.accounts.has(C)).toBe(false);
  });

  it("notices other people's lines using the coach's custom exercise", async () => {
    const plan = await planErasure(world(), C);
    // setB1 uses exC. The coach's own prescriptions do not count.
    expect(plan.exerciseReferences).toBe(1);
  });
});

describe("edge cases", () => {
  it("a user with no data: only the account (and its circle) go", async () => {
    const store = world();
    store.addAccount("newbie", "New Person", "new@private.test");
    const before = store.snapshot();
    const plan = await planErasure(store, "newbie");
    expect(plan.rows).toEqual([]);
    expect(plan.files).toEqual([]);
    expect(nothingLeft(plan)).toBe(true);
    const result = await applyErasure(store, plan);
    expect(result.errors).toEqual([]);
    expect(store.accounts.has("newbie")).toBe(false);
    expect({ ...store.snapshot(), accounts: before.accounts.filter((a) => a !== "newbie") }).toEqual({
      ...before,
      accounts: before.accounts.filter((a) => a !== "newbie"),
    });
  });

  it("an id nobody has: nothing to do, nothing done", async () => {
    const store = world();
    const plan = await planErasure(store, "nobody");
    expect(plan.accountExists).toBe(false);
    expect(nothingLeft(plan)).toBe(true);
    expect(plan.circleExists).toBe(false);
    expect(store.mutations).toEqual([]);
  });

  it("a failure part-way stops before the circle and account, and a re-run finishes", async () => {
    const store = world();
    let failed = false;
    store.failWhen = (op) => {
      if (!failed && op.startsWith("removeRow sets/")) {
        failed = true;
        return true;
      }
      return false;
    };
    const first = await applyErasure(store, await planErasure(store, A));
    expect(first.errors).toHaveLength(1);
    expect(first.stoppedAt).toBe("files-and-rows");
    expect(first.accountRemoved).toBe(false);
    expect(store.accounts.has(A)).toBe(true);
    expect(store.teams.has(circleTeamId(A))).toBe(true);
    // The rest of the rows went anyway; one set is left for the re-run.
    expect(mentions(store, A)).toEqual(["sets/setA1"]);

    const retry = await applyErasure(store, await planErasure(store, A));
    expect(retry.errors).toEqual([]);
    expect(retry.stoppedAt).toBe("done");
    expect(mentions(store, A)).toEqual([]);
    expect(store.accounts.has(A)).toBe(false);

    // Same end state as a clean run.
    const clean = world();
    await applyErasure(clean, await planErasure(clean, A));
    expect(store.snapshot()).toEqual(clean.snapshot());
  });

  it("a failure removing access deletes nothing at all", async () => {
    const store = world();
    store.failWhen = (op) => op.startsWith("removeMembership");
    const before = store.snapshot();
    const result = await applyErasure(store, await planErasure(store, A));
    expect(result.stoppedAt).toBe("access");
    expect(result.errors.length).toBeGreaterThan(0);
    expect(store.snapshot()).toEqual(before);
  });

  it("stops at verify when something was written meanwhile", async () => {
    const store = world();
    const plan = await planErasure(store, A);
    // A rollup Function firing late, after the plan was read.
    store.addRow("stats_rollups", { $id: "late", $permissions: [], athlete_id: A, exercise_id: "exSquat", week_start: "2026-10-05T00:00:00.000Z", set_count: 1, volume_reps: 1, tonnage_kg: 1, rebuilt_at: "2026-10-06T00:00:00.000Z" });
    const result = await applyErasure(store, plan);
    expect(result.stoppedAt).toBe("verify");
    expect(store.accounts.has(A)).toBe(true);
    const retry = await applyErasure(store, await planErasure(store, A));
    expect(retry.stoppedAt).toBe("done");
    expect(mentions(store, A)).toEqual([]);
  });
});

describe("early-access codes (v29)", () => {
  const codes = (store: ReturnType<typeof world>) => store.rows.get("access_codes")!;

  it("erasing an athlete keeps the code they claimed, spent, with them taken out of it", async () => {
    const store = world();
    const result = await applyErasure(store, await planErasure(store, A));
    expect(result.errors).toEqual([]);
    expect(result.rowsAnonymised.access_codes).toBe(1);
    expect(result.rowsDeleted.access_codes).toBeUndefined();

    const row = codes(store).get("EA-4F7K2X9M")!;
    expect(row.claimed_by).toBe(ERASED_PLACEHOLDER);
    // Joey's note about who it was for is a first name, which is the person.
    expect(row.label).toBeNull();
    // Still spent: erasing somebody must not reopen the door they came through.
    expect(row.uses).toBe(1);
    expect(row.claimed_at).toBe("2026-09-21T00:00:00.000Z");
    expect(row.status).toBe("active");
    expect(row.coach_id).toBe(C);
    expect(row.$permissions).toEqual([]);
  });

  it("erasing an athlete touches no other code", async () => {
    const store = world();
    const before = ["EA-8HJQ3W2N", "EA-PQRSTVWX", "EA-23456789"].map((id) => JSON.stringify(codes(store).get(id)));
    await applyErasure(store, await planErasure(store, A));
    expect(["EA-8HJQ3W2N", "EA-PQRSTVWX", "EA-23456789"].map((id) => JSON.stringify(codes(store).get(id)))).toEqual(before);
    expect(codes(store).size).toBe(4);
  });

  it("erasing a coach keeps every code issued for them, with the coach taken out and the claimants left", async () => {
    const store = world();
    const result = await applyErasure(store, await planErasure(store, C));
    expect(result.errors).toEqual([]);
    expect(result.rowsAnonymised.access_codes).toBe(3);

    for (const id of ["EA-4F7K2X9M", "EA-8HJQ3W2N", "EA-PQRSTVWX"]) {
      expect(codes(store).get(id)!.coach_id, id).toBe(ERASED_PLACEHOLDER);
    }
    // The people they let in are not the ones being erased.
    expect(codes(store).get("EA-4F7K2X9M")!.claimed_by).toBe(A);
    expect(codes(store).get("EA-4F7K2X9M")!.label).toBe("Alex");
    expect(codes(store).get("EA-8HJQ3W2N")!.claimed_by).toBe(B);
    // The unclaimed one survives as a live code for nobody's coach.
    expect(codes(store).get("EA-PQRSTVWX")).toMatchObject({ uses: 0, status: "active", label: "Next friend" });
    // And the coach's invite code is still deleted, as before.
    expect(store.rows.get("invite_codes")!.size).toBe(0);
    expect(mentions(store, C)).toEqual([]);
  });

  it("a person who is both the coach on a code and its claimant has both columns replaced", async () => {
    const store = world();
    store.addRow("access_codes", { $id: "EA-SELF2222", $permissions: [], created_at: "2026-09-20T00:00:00.000Z", expires_at: "2026-10-04T00:00:00.000Z", status: "active", uses: 1, coach_id: Z, claimed_by: Z, claimed_at: "2026-09-20T01:00:00.000Z", label: "me" });
    const plan = await planErasure(store, Z);
    expect(plan.rows.find((r) => r.rowId === "EA-SELF2222")).toMatchObject({ action: "anonymise", columns: ["coach_id", "claimed_by"] });
    await applyErasure(store, plan);
    expect(codes(store).get("EA-SELF2222")).toMatchObject({ coach_id: ERASED_PLACEHOLDER, claimed_by: ERASED_PLACEHOLDER, label: null, uses: 1 });
    expect(mentions(store, Z)).toEqual([]);
  });

  it("leaves nothing for a second run to do, and does not rewrite an anonymised row", async () => {
    const store = world();
    await applyErasure(store, await planErasure(store, A));
    store.mutations.length = 0;
    const again = await planErasure(store, A);
    expect(again.rows.filter((r) => r.tableId === "access_codes")).toEqual([]);
    expect(nothingLeft(again)).toBe(true);
  });

  it("a failure anonymising a code stops the run before the account, and a re-run finishes", async () => {
    const store = world();
    let failed = false;
    store.failWhen = (op) => {
      if (!failed && op.startsWith("patchRow access_codes/")) {
        failed = true;
        return true;
      }
      return false;
    };
    const first = await applyErasure(store, await planErasure(store, A));
    expect(first.errors).toHaveLength(1);
    expect(store.accounts.has(A)).toBe(true);
    expect(codes(store).get("EA-4F7K2X9M")!.claimed_by).toBe(A);

    const retry = await applyErasure(store, await planErasure(store, A));
    expect(retry.errors).toEqual([]);
    expect(codes(store).get("EA-4F7K2X9M")!.claimed_by).toBe(ERASED_PLACEHOLDER);
    expect(store.accounts.has(A)).toBe(false);
  });
});
