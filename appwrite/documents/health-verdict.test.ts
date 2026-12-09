import { athleteOfFile, gatedUploadOwner, healthFileVerdictFor, healthVerdictFor, isGatedWrite } from "./health-verdict";
import { bodyweightPermissions, commentPermissions, videoPermissions, withheldBodyweightPermissions } from "./policy";

const A = "athlete_a";

const weighIn = { $id: `${A}_20261202`, athlete_id: A, weight_kg: 90, $permissions: bodyweightPermissions({ athleteId: A }) };

describe("which writes the gate looks at", () => {
  it("every weigh-in, and a set or session only when it carries a note or a clip", () => {
    expect(isGatedWrite("bodyweight_entries", weighIn)).toBe(true);
    expect(isGatedWrite("sets", { athlete_id: A, load_kg: 100, notes: null })).toBe(false);
    expect(isGatedWrite("sets", { athlete_id: A, notes: "   " })).toBe(false);
    expect(isGatedWrite("sets", { athlete_id: A, notes: "knee" })).toBe(true);
    expect(isGatedWrite("sets", { athlete_id: A, video_file_id: "c" })).toBe(true);
    expect(isGatedWrite("sessions", { athlete_id: A, notes: "slept badly" })).toBe(true);
    // The call-in is not gated; its note is.
    expect(isGatedWrite("sick_days", { athlete_id: A, note: "flu" })).toBe(true);
    expect(isGatedWrite("sick_days", { athlete_id: A, note: null })).toBe(false);
    // The athlete's own reply is gated; a coach's comment is the coach's words.
    expect(isGatedWrite("set_comments", { athlete_id: A, author_id: A, body: "x" })).toBe(true);
    expect(isGatedWrite("set_comments", { athlete_id: A, author_id: "coach_c", body: "x" })).toBe(false);
  });
});

describe("healthVerdictFor", () => {
  it("leaves everything alone while the consent is held", () => {
    expect(healthVerdictFor("bodyweight_entries", weighIn, "create", true).action).toBe("allow");
    expect(healthVerdictFor("sets", { athlete_id: A, notes: "x" }, "update", true).action).toBe("allow");
  });

  it("removes a weigh-in CREATED while the athlete's withdrawal was in force", () => {
    expect(healthVerdictFor("bodyweight_entries", weighIn, "create", false, true).action).toBe("remove-row");
  });

  it("withholds, and never deletes, a weigh-in unless a withdrawal was in force when it was made (default), however late the Function runs", () => {
    expect(healthVerdictFor("bodyweight_entries", weighIn, "create", false).action).toBe("withhold-row");
    expect(healthVerdictFor("bodyweight_entries", weighIn, "create", false, false).action).toBe("withhold-row");
  });

  it("treats an athlete's own reply like a weigh-in, and a coach's comment as nothing", () => {
    const reply = { $id: "c1", athlete_id: A, author_id: A, body: "ok", $permissions: commentPermissions({ athleteId: A, authorId: A }) };
    expect(healthVerdictFor("set_comments", reply, "create", false, true).action).toBe("remove-row");
    expect(healthVerdictFor("set_comments", reply, "create", false).action).toBe("withhold-row");
    expect(healthVerdictFor("set_comments", reply, "update", false).action).toBe("withhold-row");
    const coach = { ...reply, author_id: "coach_c" };
    expect(healthVerdictFor("set_comments", coach, "create", false).action).toBe("allow");
  });

  it("holds a sick day's note and leaves the call-in", () => {
    expect(healthVerdictFor("sick_days", { athlete_id: A, note: "flu", starts_on: "2026-12-01" }, "create", false)).toMatchObject({
      action: "hold-fields", table: "sick_days", columns: ["notes"],
    });
  });

  it("withholds, and never deletes, a weigh-in UPDATED without consent", () => {
    expect(healthVerdictFor("bodyweight_entries", weighIn, "update", false).action).toBe("withhold-row");
  });

  it("has nothing to do for a weigh-in already out of the circle's sight", () => {
    const withheld = { ...weighIn, $permissions: withheldBodyweightPermissions({ athleteId: A }) };
    expect(healthVerdictFor("bodyweight_entries", withheld, "update", false).action).toBe("allow");
  });

  it("holds the health columns of a set and of a session, and names them", () => {
    const set = healthVerdictFor("sets", { athlete_id: A, notes: "knee", video_file_id: "c", load_kg: 100 }, "create", false);
    expect(set).toMatchObject({ action: "hold-fields", table: "sets", columns: ["notes", "video_file_id"] });
    expect(healthVerdictFor("sessions", { athlete_id: A, notes: "x" }, "update", false)).toMatchObject({ action: "hold-fields", table: "sessions", columns: ["notes"] });
  });

  it("does nothing for a row that names no athlete", () => {
    expect(healthVerdictFor("sets", { notes: "x" }, "create", false).action).toBe("allow");
  });
});

describe("uploads", () => {
  const clip = { $id: "clip1", $permissions: videoPermissions({ athleteId: A }) };

  it("names the athlete from the file's own delete stamp, which only they can hold", () => {
    expect(athleteOfFile(clip.$permissions)).toBe(A);
    expect(athleteOfFile(['read("users")'])).toBeNull();
  });

  it("looks at clips and posters, not at the worker's proxies or at pictures", () => {
    expect(gatedUploadOwner("set_videos", clip)).toBe(A);
    expect(gatedUploadOwner("set_video_posters", clip)).toBe(A);
    expect(gatedUploadOwner("set_video_proxies", clip)).toBeNull();
    expect(gatedUploadOwner("avatars", clip)).toBeNull();
  });

  it("removes an upload made after a withdrawal, and never one it could not judge", () => {
    expect(healthFileVerdictFor(false, true).action).toBe("remove-file");
    expect(healthFileVerdictFor(true).action).toBe("allow");
    expect(healthFileVerdictFor(null).action).toBe("allow");
  });

  it("withholds, and never removes, one uploaded while consent was held or before any consent row", () => {
    expect(healthFileVerdictFor(false).action).toBe("withhold-file");
    expect(healthFileVerdictFor(false, false).action).toBe("withhold-file");
  });
});
