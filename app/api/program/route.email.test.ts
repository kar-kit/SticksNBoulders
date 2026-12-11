// @vitest-environment node
import { appwrite, jwtFor, resetAppwrite, routeRequest } from "../route-test-kit";

/**
 * POST /api/program as a producer of "program updated" emails (design row 2).
 * Real route, real program-admin, real classifier; only node-appwrite is the
 * kit's in-memory fake. Nothing is ever sent: the outbox row is the whole
 * effect, and there is no flusher here.
 */

vi.mock("node-appwrite", async (actual) =>
  (await import("@/app/api/route-test-kit")).fakeNodeAppwrite(await actual<object>()),
);
vi.mock("@/appwrite/env", async () => (await import("@/app/api/route-test-kit")).fakeEnv);

const { POST } = await import("./route");

const ATHLETE = "athlete_joey";
const COACH = "coach_ruairi";
const NOW = new Date("2026-12-11T10:00:00Z");

const rows = () => appwrite.tables.email_outbox ?? [];
const outboxWrites = () => appwrite.writes.filter((w) => w.tableId === "email_outbox");

async function call(caller: string, body: Record<string, unknown>) {
  const response = await POST(routeRequest("/api/program", { jwt: jwtFor(caller), body }));
  return { status: response.status, body: (await response.json()) as { rowId?: string } };
}
async function ok(caller: string, body: Record<string, unknown>): Promise<string> {
  const result = await call(caller, body);
  if (result.status !== 200 || !result.body.rowId) throw new Error(`${String(body.op)} -> ${result.status}`);
  return result.body.rowId;
}

/** A program for `athleteId`, with one block, one week (status as given) and one day. */
async function seed(coach: string, athleteId: string | null, weekStatus: "draft" | "published" = "draft") {
  const programId = await ok(coach, { op: "createProgram", athleteId, name: "Block 1" });
  const blockId = await ok(coach, { op: "addBlock", programId, name: "Volume" });
  const weekId = await ok(coach, { op: "addWeek", blockId, status: weekStatus });
  const dayId = await ok(coach, { op: "addDay", weekId, label: "Squat day" });
  return { programId, blockId, weekId, dayId };
}

beforeEach(() => {
  resetAppwrite();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  process.env.EMAIL_OUTBOX_PRODUCERS = "on";
  vi.spyOn(console, "error").mockImplementation(() => {});
  appwrite.tables.coach_athlete_links = [{ $id: "link_1", coach_id: COACH, athlete_id: ATHLETE, status: "active" }];
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete process.env.EMAIL_OUTBOX_PRODUCERS;
});

describe("with EMAIL_OUTBOX_PRODUCERS off", () => {
  it("publishing queues nothing and the outbox table is never touched", async () => {
    delete process.env.EMAIL_OUTBOX_PRODUCERS;
    const { weekId } = await seed(COACH, ATHLETE);
    await ok(COACH, { op: "publishWeek", weekId });
    expect(rows()).toEqual([]);
    expect(appwrite.adminReads).not.toContain("email_outbox");
  });
});

describe("drafts", () => {
  it("building a draft program, week and day queues nothing", async () => {
    await seed(COACH, ATHLETE);
    expect(rows()).toEqual([]);
  });

  it("editing a draft week of a draft program queues nothing", async () => {
    const { dayId, weekId } = await seed(COACH, ATHLETE);
    await ok(COACH, { op: "updateDay", dayId, label: "Heavy squat" });
    await ok(COACH, { op: "addDay", weekId, label: "Bench day" });
    expect(rows()).toEqual([]);
  });

  it("publishing a week of an assigned program publishes the program with it: one email, 15 minutes out", async () => {
    const { weekId, programId } = await seed(COACH, ATHLETE);
    await ok(COACH, { op: "publishWeek", weekId });
    expect(rows()).toEqual([
      expect.objectContaining({
        kind: "program_updated",
        recipient_id: ATHLETE,
        subject_id: programId,
        ref_id: weekId,
        seq: 1,
        status: "pending",
        due_at: new Date(NOW.getTime() + 15 * 60_000).toISOString(),
      }),
    ]);
  });

  it("publishing the whole program marks it as a whole-program publish (ref = the program)", async () => {
    const { programId } = await seed(COACH, ATHLETE);
    await ok(COACH, { op: "publishProgram", programId });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ subject_id: programId, ref_id: programId });
  });
});

describe("edits to published work", () => {
  it("an edit to a published week queues an email, with no ref (week-edited)", async () => {
    const { dayId, programId } = await seed(COACH, ATHLETE, "published");
    // Not published yet: the seed week is, the program is still a draft.
    expect(rows()).toEqual([]);
    await ok(COACH, { op: "updateProgram", programId, status: "published" });
    appwrite.tables.email_outbox = [];
    await ok(COACH, { op: "updateDay", dayId, label: "Heavy squat" });
    expect(rows()).toEqual([expect.objectContaining({ kind: "program_updated", recipient_id: ATHLETE, status: "pending" })]);
    expect(rows()[0].ref_id).toBeUndefined();
  });

  it("a burst of edits stays one row, due 15 minutes after the last", async () => {
    const { dayId, weekId, programId } = await seed(COACH, ATHLETE, "published");
    await ok(COACH, { op: "publishProgram", programId });
    appwrite.tables.email_outbox = [];
    await ok(COACH, { op: "updateDay", dayId, label: "a" });
    vi.setSystemTime(new Date(NOW.getTime() + 4 * 60_000));
    await ok(COACH, { op: "addDay", weekId, label: "b" });
    vi.setSystemTime(new Date(NOW.getTime() + 8 * 60_000));
    await ok(COACH, { op: "updateDay", dayId, label: "c" });
    expect(rows()).toHaveLength(1);
    expect(rows()[0].due_at).toBe(new Date(NOW.getTime() + 23 * 60_000).toISOString());
  });

  it("an edit once the earlier email has been sent opens a second row (seq 2)", async () => {
    const { dayId, programId } = await seed(COACH, ATHLETE, "published");
    await ok(COACH, { op: "publishProgram", programId });
    rows()[0].status = "sent";
    await ok(COACH, { op: "updateDay", dayId, label: "later" });
    expect(rows().map((r) => [r.seq, r.status])).toEqual([[1, "sent"], [2, "pending"]]);
  });

  it("unpublishing a week queues nothing", async () => {
    const { weekId, programId } = await seed(COACH, ATHLETE, "published");
    await ok(COACH, { op: "publishProgram", programId });
    appwrite.tables.email_outbox = [];
    await ok(COACH, { op: "updateWeek", weekId, status: "draft" });
    expect(rows()).toEqual([]);
  });
});

describe("who it is for", () => {
  it("a coach programming themselves is never emailed", async () => {
    const { weekId, dayId } = await seed(COACH, COACH);
    await ok(COACH, { op: "publishWeek", weekId });
    await ok(COACH, { op: "updateDay", dayId, label: "mine" });
    expect(rows()).toEqual([]);
  });

  it("a template (no athlete) is never emailed", async () => {
    const { dayId } = await seed(COACH, null, "published");
    await ok(COACH, { op: "updateDay", dayId, label: "tweak" });
    expect(rows()).toEqual([]);
  });
});

describe("it never gets in the way of the write", () => {
  it("a refused write (a stranger) queues nothing", async () => {
    const { weekId } = await seed(COACH, ATHLETE);
    const result = await call("user_stranger", { op: "publishWeek", weekId });
    expect(result.status).toBe(403);
    expect(rows()).toEqual([]);
  });

  it("an invalid op is still a 400 and queues nothing", async () => {
    expect((await call(COACH, { op: "publishWeek" })).status).toBe(400);
    expect(rows()).toEqual([]);
  });

  it("an outbox that fails (v34 not applied) leaves the publish a 200, and the program published", async () => {
    const { weekId } = await seed(COACH, ATHLETE);
    const { TablesDB } = (await import("node-appwrite")) as unknown as { TablesDB: { prototype: { createRow: (p: { tableId: string }) => Promise<unknown> } } };
    const real = TablesDB.prototype.createRow;
    vi.spyOn(TablesDB.prototype, "createRow").mockImplementation(function (this: unknown, p) {
      if (p.tableId === "email_outbox") return Promise.reject(Object.assign(new Error("table not found"), { code: 404 }));
      return real.call(this, p);
    });
    const result = await call(COACH, { op: "publishWeek", weekId });
    expect(result.status).toBe(200);
    expect(appwrite.tables.program_weeks.find((w) => w.$id === weekId)?.status).toBe("published");
    expect(appwrite.tables.programs[0].status).toBe("published");
    expect(rows()).toEqual([]);
    expect(outboxWrites()).toEqual([]);
  });

  it("a planning failure after the write (classifier or outbox client throws) is logged and never a 500", async () => {
    const { weekId } = await seed(COACH, ATHLETE);
    const events = await import("@/lib/email/producers/program-events");
    vi.spyOn(events, "classifyProgramOp").mockImplementation(() => {
      throw new Error("classifier blew up");
    });
    const result = await call(COACH, { op: "publishWeek", weekId });
    expect(result.status).toBe(200);
    expect(appwrite.tables.program_weeks.find((w) => w.$id === weekId)?.status).toBe("published");
    expect(rows()).toEqual([]);
    expect(console.error).toHaveBeenCalledWith("[program] email not planned", expect.any(Error));
  });

  it("an unreadable state before the write plans no email and does not fail the write", async () => {
    const { weekId } = await seed(COACH, ATHLETE);
    const events = await import("@/lib/email/producers/program-events");
    vi.spyOn(events, "readProgramFacts").mockRejectedValue(new Error("facts unreadable"));
    const result = await call(COACH, { op: "publishWeek", weekId });
    expect(result.status).toBe(200);
    expect(appwrite.tables.program_weeks.find((w) => w.$id === weekId)?.status).toBe("published");
    expect(rows()).toEqual([]);
  });

  it("stores no name, no address and no program text in the row", async () => {
    const { weekId } = await seed(COACH, ATHLETE);
    await ok(COACH, { op: "publishWeek", weekId });
    expect(JSON.stringify(outboxWrites())).not.toMatch(/Block 1|Squat day|Volume|@/);
    expect(outboxWrites().every((w) => (w.permissions ?? []).length === 0)).toBe(true);
  });
});
