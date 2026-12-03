import { athleteOfFile, gatedUploadOwner, healthFileVerdictFor, healthVerdictFor, isGatedWrite } from "./health-verdict";
import { bodyweightPermissions, videoPermissions, withheldBodyweightPermissions } from "./policy";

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
    expect(isGatedWrite("sick_days", { athlete_id: A, note: "flu" })).toBe(false);
    expect(isGatedWrite("set_comments", { athlete_id: A, body: "x" })).toBe(false);
  });
});

describe("healthVerdictFor", () => {
  it("leaves everything alone while the consent is held", () => {
    expect(healthVerdictFor("bodyweight_entries", weighIn, "create", true).action).toBe("allow");
    expect(healthVerdictFor("sets", { athlete_id: A, notes: "x" }, "update", true).action).toBe("allow");
  });

  it("removes a weigh-in CREATED without consent", () => {
    expect(healthVerdictFor("bodyweight_entries", weighIn, "create", false).action).toBe("remove-row");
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

  it("removes an upload made without consent, and never one it could not judge", () => {
    expect(healthFileVerdictFor(false).action).toBe("remove-file");
    expect(healthFileVerdictFor(true).action).toBe("allow");
    expect(healthFileVerdictFor(null).action).toBe("allow");
  });
});
