// @vitest-environment node
import { appwrite, resetAppwrite, type Row } from "@/app/api/route-test-kit";
import { profilePermissions, sessionPermissions, setPermissions, exercisePermissions, programPermissions } from "./policy";
import { adminEmailOutbox } from "./email-outbox-producer-admin";
import { runWeekly } from "@/lib/email/weekly/generate";
import { MAX_SETS, appwriteWeeklySource } from "./weekly-source-admin";

/**
 * The Appwrite-backed source and the generator, end to end, against the route
 * kit's in-memory instance. Reads only, except the outbox rows the generator
 * writes. Nothing here is sent anywhere.
 */

vi.mock("node-appwrite", async (actual) => (await import("@/app/api/route-test-kit")).fakeNodeAppwrite(await actual<object>()));

const { Client } = await import("node-appwrite");
const DB = "sticksnboulders";
const client = () => new Client().setKey("server-key");

const profile = (userId: string, name: string): Row => ({ $id: userId, user_id: userId, display_name: name, $permissions: profilePermissions({ athleteId: userId }) });
const session = (id: string, athleteId: string, startedAt: string, finished = true): Row => ({
  $id: id,
  athlete_id: athleteId,
  started_at: startedAt,
  finished_at: finished ? startedAt : null,
  $permissions: sessionPermissions({ athleteId }),
});
let n = 0;
const set = (sessionId: string, athleteId: string, exerciseId: string, load: number, reps: number, at: string, perms?: string[]): Row => ({
  $id: `set${++n}`,
  client_set_id: `c${n}`,
  session_id: sessionId,
  athlete_id: athleteId,
  exercise_id: exerciseId,
  set_index: n,
  load_kg: load,
  reps,
  rpe: 8,
  is_warmup: false,
  e1rm_kg: load * (1 + reps / 30),
  logged_at: at,
  $permissions: perms ?? setPermissions({ athleteId }),
});

beforeEach(() => {
  resetAppwrite();
  n = 0;
  appwrite.tables.exercises = [
    { $id: "sq", name: "Squat", normalised_name: "squat", is_global: true, $permissions: exercisePermissions({ athleteId: "library", isGlobal: true }) },
  ];
});

const NOW = new Date("2026-12-13T18:00:05Z");
const go = (over: Partial<Parameters<typeof runWeekly>[0]> = {}) => {
  const c = client();
  return runWeekly({ source: appwriteWeeklySource(c, DB), outbox: adminEmailOutbox(c, DB), now: NOW, dryRun: false, log: () => {}, ...over });
};

describe("the generator over Appwrite rows", () => {
  it("queues the athlete who finished a session, and not the one who only started one", async () => {
    appwrite.tables.profiles = [profile("a1", "Sam Example"), profile("a2", "Alex Example"), profile("a3", "Quiet Example")];
    appwrite.tables.sessions = [session("s1", "a1", "2026-12-08T09:00:00Z"), session("s2", "a2", "2026-12-08T09:00:00Z", false)];
    appwrite.tables.sets = [set("s1", "a1", "sq", 100, 5, "2026-12-08T09:20:00Z")];
    const result = await go();
    expect(result).toMatchObject({ candidates: 3, eligible: 1, created: 1, noSession: 2, failed: 0 });
    expect(appwrite.tables.email_outbox).toEqual([
      expect.objectContaining({ kind: "weekly_summary", recipient_id: "a1", subject_id: "2026-12-07", seq: 1, status: "pending", due_at: NOW.toISOString() }),
    ]);
    expect(appwrite.writes.every((w) => w.tableId === "email_outbox")).toBe(true);
    expect(JSON.stringify(appwrite.writes)).not.toMatch(/Sam|Example/);
  });

  it("a dry run reads and writes nothing", async () => {
    appwrite.tables.profiles = [profile("a1", "Sam Example")];
    appwrite.tables.sessions = [session("s1", "a1", "2026-12-08T09:00:00Z")];
    appwrite.tables.sets = [set("s1", "a1", "sq", 100, 5, "2026-12-08T09:20:00Z")];
    expect(await go({ dryRun: true })).toMatchObject({ eligible: 1, created: 0 });
    expect(appwrite.writes).toEqual([]);
  });

  it("a rerun creates nothing: the second create is a 409", async () => {
    appwrite.tables.profiles = [profile("a1", "Sam Example")];
    appwrite.tables.sessions = [session("s1", "a1", "2026-12-08T09:00:00Z")];
    appwrite.tables.sets = [set("s1", "a1", "sq", 100, 5, "2026-12-08T09:20:00Z")];
    await go();
    expect(await go()).toMatchObject({ created: 0, alreadyQueued: 1 });
    expect(appwrite.tables.email_outbox).toHaveLength(1);
  });

  it("reads each athlete's own rows only", async () => {
    appwrite.tables.profiles = [profile("a1", "Sam Example"), profile("a2", "Alex Example")];
    appwrite.tables.sessions = [session("s1", "a1", "2026-12-08T09:00:00Z")];
    expect(await go()).toMatchObject({ eligible: 1 });
    expect(appwrite.tables.email_outbox?.map((r) => r.recipient_id)).toEqual(["a1"]);
  });

  it("ignores a forged session written around the stamp, and a profile squatting on another id", async () => {
    appwrite.tables.profiles = [profile("a1", "Sam Example"), { ...profile("a2", "Squatter"), $id: "somebody_else" }];
    appwrite.tables.sessions = [
      { ...session("s1", "a1", "2026-12-08T09:00:00Z"), $permissions: sessionPermissions({ athleteId: "mallory" }) },
      session("s2", "a2", "2026-12-08T09:00:00Z"),
    ];
    const result = await go();
    expect(result).toMatchObject({ candidates: 1, eligible: 0, created: 0 });
  });

  it("a forged set does not count towards the week", async () => {
    appwrite.tables.profiles = [profile("a1", "Sam Example")];
    appwrite.tables.sessions = [session("s1", "a1", "2026-12-08T09:00:00Z")];
    appwrite.tables.sets = [
      set("s1", "a1", "sq", 100, 5, "2026-12-08T09:20:00Z"),
      set("s1", "a1", "sq", 400, 5, "2026-12-08T09:30:00Z", setPermissions({ athleteId: "mallory" })),
    ];
    const c = client();
    const source = appwriteWeeklySource(c, DB);
    const { rows } = await source.sets("a1", new Date("2026-12-14T00:00:00Z"));
    expect(rows.map((r) => r.loadKg)).toEqual([100]);
  });
});

describe("sets: paging and the cap", () => {
  it("reads every page, oldest first, and says the read is complete", async () => {
    appwrite.tables.sets = Array.from({ length: 230 }, (_, i) => set("s", "a1", "sq", 60 + i, 5, new Date(Date.UTC(2026, 10, 1, 9, i)).toISOString()));
    const { rows, complete } = await appwriteWeeklySource(client(), DB).sets("a1", new Date("2026-12-14T00:00:00Z"));
    expect(complete).toBe(true);
    expect(rows).toHaveLength(230);
    expect(rows[0].loadKg).toBe(60);
    expect(rows.at(-1)?.loadKg).toBe(289);
  });

  it("stops at the cap and marks the read incomplete, so no record is claimed", async () => {
    expect(MAX_SETS).toBe(5000);
    appwrite.tables.sets = Array.from({ length: 5100 }, (_, i) => set("s", "a1", "sq", 60, 5, new Date(Date.UTC(2025, 0, 1, 0, i)).toISOString()));
    const { rows, complete } = await appwriteWeeklySource(client(), DB).sets("a1", new Date("2026-12-14T00:00:00Z"));
    expect(complete).toBe(false);
    expect(rows.length).toBeGreaterThanOrEqual(5000);
  });
});

describe("'of N planned' from the athlete's published program", () => {
  const owner = (athleteId: string) => programPermissions({ coachId: "coach", athleteId });
  const week = (id: string, status: "draft" | "published"): Row => ({ $id: id, program_id: "p1", athlete_id: "a1", block_id: "b1", position: 0, status, $permissions: owner("a1") });
  const day = (id: string, weekId: string, scheduledOn: string | null, programId = "p1"): Row => ({
    $id: id,
    program_id: programId,
    athlete_id: "a1",
    block_id: "b1",
    week_id: weekId,
    position: 0,
    scheduled_on: scheduledOn,
    $permissions: owner("a1"),
  });
  const program = (id: string, status: "draft" | "published" | "archived", athleteId = "a1"): Row => ({
    $id: id,
    coach_id: "coach",
    athlete_id: athleteId,
    name: "Block",
    status,
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
    $permissions: owner(athleteId),
  });
  const planned = () => appwriteWeeklySource(client(), DB).plannedSessions("a1", "2026-12-07", "2026-12-13");

  it("counts the published days dated in that Monday to Sunday", async () => {
    appwrite.tables.programs = [program("p1", "published")];
    appwrite.tables.program_weeks = [week("w1", "published"), week("w2", "published")];
    appwrite.tables.program_days = [
      day("d1", "w1", "2026-12-07"),
      day("d2", "w1", "2026-12-09"),
      day("d3", "w1", "2026-12-13"),
      day("d4", "w2", "2026-12-14"), // next week
      day("d5", "w1", "2026-12-06"), // the Sunday before
    ];
    expect(await planned()).toBe(3);
  });

  it("does not count a day the athlete cannot see: a draft week, a draft program, or someone else's program", async () => {
    appwrite.tables.programs = [program("p1", "published"), program("p2", "draft"), program("p3", "published", "someone_else")];
    appwrite.tables.program_weeks = [week("w1", "published"), week("wd", "draft"), { ...week("w3", "published"), program_id: "p2" }, { ...week("w4", "published"), program_id: "p3" }];
    appwrite.tables.program_days = [
      day("d1", "w1", "2026-12-07"),
      day("d2", "wd", "2026-12-08"),
      day("d3", "w3", "2026-12-09", "p2"),
      day("d4", "w4", "2026-12-10", "p3"),
    ];
    expect(await planned()).toBe(1);
  });

  it("is null, never zero or a guess, when there is no published day that week", async () => {
    appwrite.tables.programs = [program("p1", "draft")];
    appwrite.tables.program_weeks = [week("w1", "published")];
    appwrite.tables.program_days = [day("d1", "w1", "2026-12-07"), day("d2", "w1", null)];
    expect(await planned()).toBeNull();
    appwrite.tables.program_days = [];
    expect(await planned()).toBeNull();
  });
});
