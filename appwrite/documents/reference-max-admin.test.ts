import {
  mayWriteFor,
  removeReferenceMax,
  setReferenceMax,
  type ReferenceMaxTables,
} from "./reference-max-admin";
import { circleTeamId } from "./circle";

const DB = "sticksnboulders";
const ATHLETE = "athlete_joey";
const COACH = "coach_ruairi";
const STRANGER = "coach_louis";
const EXERCISE = "ex-squat";

interface Row extends Record<string, unknown> {
  $id: string;
}

const activeLink = (coachId: string, athleteId: string): Row => ({
  $id: `link_${coachId}_${athleteId}`,
  coach_id: coachId,
  athlete_id: athleteId,
  status: "active",
});

/** Enough of Appwrite to exercise every branch, failures included. */
function harness(options: { links?: Row[]; maxes?: Row[]; exercises?: Row[] } = {}) {
  const links: Row[] = [...(options.links ?? [activeLink(COACH, ATHLETE)])];
  const maxes: Row[] = [...(options.maxes ?? [])];
  const exercises: Row[] = [...(options.exercises ?? [])];
  const writes: Array<{ op: string; data: Record<string, unknown>; permissions?: string[] }> = [];
  let nextId = 0;

  const tables: ReferenceMaxTables = {
    async listRows({ tableId, queries }) {
      if (tableId !== "coach_athlete_links" && tableId !== "reference_maxes") return { rows: [] };
      // The double reads the queries rather than ignoring them, so a missing
      // status filter in the module under test shows up as a test failure
      // rather than as a permissive stub.
      const wanted = Object.fromEntries(
        queries
          .map((q) => JSON.parse(q) as { method?: string; attribute?: string; values?: unknown[] })
          .filter((q) => q.method === "equal" && q.attribute)
          .map((q) => [q.attribute as string, q.values?.[0]]),
      );
      const source = tableId === "reference_maxes" ? maxes : links;
      return {
        rows: source.filter((row) =>
          Object.entries(wanted).every(([key, value]) => row[key] === value),
        ),
      };
    },
    async getRow({ tableId, rowId }) {
      const pool = tableId === "reference_maxes" ? maxes : tableId === "exercises" ? exercises : [];
      const row = pool.find((m) => m.$id === rowId);
      if (!row) throw Object.assign(new Error("not found"), { code: 404 });
      return row;
    },
    writer: {
      async createRow({ data, permissions }) {
        writes.push({ op: "create", data, permissions });
        return { $id: `max_${++nextId}` } as never;
      },
      async updateRow() {
        throw new Error("reference maxes are append-only");
      },
      async deleteRow({ rowId }) {
        writes.push({ op: "delete", data: { rowId } });
        const at = maxes.findIndex((m) => m.$id === rowId);
        if (at >= 0) maxes.splice(at, 1);
        return {} as never;
      },
    },
  };

  const deps = { newId: () => `max_${nextId + 1}`, now: () => new Date("2026-09-15T10:00:00.000Z") };
  return { tables, writes, maxes, deps };
}

const input = (over: Record<string, unknown> = {}) => ({
  athleteId: ATHLETE,
  exerciseId: EXERCISE,
  kind: "training" as const,
  valueKg: 180,
  ...over,
});

describe("who may set a max", () => {
  it("lets an athlete set their own", async () => {
    const { tables } = harness({ links: [] });
    expect(await mayWriteFor(tables, DB, ATHLETE, ATHLETE)).toBe(true);
  });

  it("lets an actively linked coach set their athlete's", async () => {
    const { tables } = harness();
    expect(await mayWriteFor(tables, DB, COACH, ATHLETE)).toBe(true);
  });

  it("refuses a coach who is not linked to them", async () => {
    const { tables } = harness();
    expect(await mayWriteFor(tables, DB, STRANGER, ATHLETE)).toBe(false);
  });

  /**
   * The link row is the source of truth for who coaches whom -- checked here
   * rather than circle membership, so a membership left behind by a half-
   * failed revoke is never mistaken for an authorisation.
   */
  it("refuses a coach whose link was revoked", async () => {
    const { tables } = harness({
      links: [{ ...activeLink(COACH, ATHLETE), status: "revoked" }],
    });
    expect(await mayWriteFor(tables, DB, COACH, ATHLETE)).toBe(false);
  });

  it("refuses an empty caller or athlete", async () => {
    const { tables } = harness();
    expect(await mayWriteFor(tables, DB, "", ATHLETE)).toBe(false);
    expect(await mayWriteFor(tables, DB, COACH, "")).toBe(false);
  });
});

describe("setting a max", () => {
  it("writes the row and records who decided the number", async () => {
    const { tables, writes, deps } = harness();
    const result = await setReferenceMax(tables, DB, COACH, input(), deps);

    expect(result).toMatchObject({ status: "created" });
    expect(writes[0].data).toMatchObject({
      athlete_id: ATHLETE,
      exercise_id: EXERCISE,
      kind: "training",
      value_kg: 180,
      // The coach, not the athlete it is about.
      recorded_by: COACH,
    });
  });

  it("stamps the athlete's circle, never the coach by name", async () => {
    const { tables, writes, deps } = harness();
    await setReferenceMax(tables, DB, COACH, input(), deps);
    const permissions = (writes[0].permissions ?? []).join(" ");
    expect(permissions).toContain(`team:${circleTeamId(ATHLETE)}`);
    expect(permissions).not.toContain(COACH);
  });

  /** The forgery this table's whole write path exists to prevent. */
  it("writes nothing when the caller does not coach the athlete", async () => {
    const { tables, writes, deps } = harness();
    const result = await setReferenceMax(tables, DB, STRANGER, input(), deps);
    expect(result).toEqual({ status: "not-allowed" });
    expect(writes).toHaveLength(0);
  });

  it("defaults the effective date to now, and keeps a given one", async () => {
    const { tables, writes, deps } = harness();
    await setReferenceMax(tables, DB, COACH, input(), deps);
    expect(writes[0].data.effective_from).toBe("2026-09-15T10:00:00.000Z");

    // A coach entering Monday's test on Wednesday means Monday.
    await setReferenceMax(
      tables,
      DB,
      COACH,
      input({ effectiveFrom: "2026-09-13T00:00:00.000Z" }),
      deps,
    );
    expect(writes[1].data.effective_from).toBe("2026-09-13T00:00:00.000Z");
    expect(writes[1].data.created_at).toBe("2026-09-15T10:00:00.000Z");
  });

  it("rejects a number that cannot be a max", async () => {
    const { tables, writes, deps } = harness();
    for (const valueKg of [0, -5, Number.NaN]) {
      expect(await setReferenceMax(tables, DB, COACH, input({ valueKg }), deps)).toMatchObject({
        status: "invalid",
      });
    }
    expect(writes).toHaveLength(0);
  });

  it("rejects a typo dressed as a world record", async () => {
    // 1800 for 180 is the realistic slip, and it would silently re-price every
    // percentage in the block.
    const { tables, deps } = harness();
    expect(await setReferenceMax(tables, DB, COACH, input({ valueKg: 1800 }), deps)).toMatchObject({
      status: "invalid",
    });
  });

  it("rejects an unreadable date rather than defaulting to now", async () => {
    const { tables, writes, deps } = harness();
    expect(
      await setReferenceMax(tables, DB, COACH, input({ effectiveFrom: "not a date" }), deps),
    ).toMatchObject({ status: "invalid" });
    expect(writes).toHaveLength(0);
  });

  it("rejects a max with no exercise", async () => {
    const { tables, deps } = harness();
    expect(await setReferenceMax(tables, DB, COACH, input({ exerciseId: "" }), deps)).toMatchObject({
      status: "invalid",
    });
  });
});

describe("removing a max", () => {
  const existing = (): Row => ({
    $id: "max_1",
    athlete_id: ATHLETE,
    exercise_id: EXERCISE,
    kind: "training",
    value_kg: 180,
  });

  it("removes the coach's own typo", async () => {
    const { tables, maxes } = harness({ maxes: [existing()] });
    expect(await removeReferenceMax(tables, DB, COACH, "max_1")).toEqual({ status: "removed" });
    expect(maxes).toHaveLength(0);
  });

  /**
   * Whose row it is comes from the row, not from the caller. Trusting a
   * caller's claim would make every max deletable by anyone who knows an id.
   */
  it("refuses a stranger, and leaves the row alone", async () => {
    const { tables, maxes } = harness({ maxes: [existing()] });
    expect(await removeReferenceMax(tables, DB, STRANGER, "max_1")).toEqual({
      status: "not-allowed",
    });
    expect(maxes).toHaveLength(1);
  });

  it("says a missing row is gone rather than failing", async () => {
    const { tables } = harness();
    expect(await removeReferenceMax(tables, DB, COACH, "nope")).toEqual({ status: "gone" });
  });

  /**
   * The athlete may take back their own word and nothing else. The UI hides
   * Remove on a coach's number, and this is the check that holds when a client
   * calls DELETE directly.
   */
  it("lets the athlete remove their own self-reported row", async () => {
    const { tables, maxes } = harness({
      maxes: [{ ...existing(), kind: "tested", source: "self_reported", recorded_by: ATHLETE }],
    });
    expect(await removeReferenceMax(tables, DB, ATHLETE, "max_1")).toEqual({ status: "removed" });
    expect(maxes).toHaveLength(0);
  });

  it("refuses the athlete a coach's row, of any kind, and leaves it alone", async () => {
    for (const row of [
      { ...existing(), recorded_by: COACH },
      { ...existing(), kind: "tested", recorded_by: COACH },
      { ...existing(), kind: "tested", recorded_by: COACH, source: undefined },
    ]) {
      const { tables, maxes } = harness({ maxes: [row] });
      expect(await removeReferenceMax(tables, DB, ATHLETE, "max_1")).toEqual({ status: "not-allowed" });
      expect(maxes).toHaveLength(1);
    }
  });

  it("lets a linked coach remove an athlete's reported row, as before", async () => {
    const { tables, maxes } = harness({
      maxes: [{ ...existing(), kind: "tested", source: "self_reported", recorded_by: ATHLETE }],
    });
    expect(await removeReferenceMax(tables, DB, COACH, "max_1")).toEqual({ status: "removed" });
    expect(maxes).toHaveLength(0);
  });
});

/** v33: the athlete's own unproven word, written at onboarding. */
describe("a self-reported max", () => {
  const squat = (over: Record<string, unknown> = {}): Row =>
    ({
      name: "Squat",
      normalised_name: "squat",
      is_global: true,
      ...over,
      $id: EXERCISE,
    }) as Row;
  const report = (over: Record<string, unknown> = {}) =>
    input({ kind: "tested", source: "self_reported", valueKg: 220, ...over });

  it("is written as a tested row carrying the marker, by the athlete, from now", async () => {
    const { tables, writes, deps } = harness({ exercises: [squat()] });
    const result = await setReferenceMax(tables, DB, ATHLETE, report(), deps);

    expect(result).toMatchObject({ status: "created" });
    expect(writes[0].data).toMatchObject({
      athlete_id: ATHLETE,
      exercise_id: EXERCISE,
      kind: "tested",
      value_kg: 220,
      source: "self_reported",
      recorded_by: ATHLETE,
      effective_from: "2026-09-15T10:00:00.000Z",
    });
  });

  it("is stamped like any max: the athlete and their circle read it, so the coach sees it", async () => {
    const { tables, writes, deps } = harness({ exercises: [squat()] });
    await setReferenceMax(tables, DB, ATHLETE, report(), deps);
    const permissions = (writes[0].permissions ?? []).join(" ");
    expect(permissions).toContain(`team:${circleTeamId(ATHLETE)}`);
    expect(permissions).toContain(`user:${ATHLETE}`);
  });

  it("ignores a date: it is always from now, never backdated or held for later", async () => {
    const { tables, writes, deps } = harness({ exercises: [squat()] });
    await setReferenceMax(tables, DB, ATHLETE, report({ effectiveFrom: "2030-01-01T00:00:00.000Z" }), deps);
    expect(writes[0].data.effective_from).toBe("2026-09-15T10:00:00.000Z");
  });

  it("is never written for somebody else, a coach included", async () => {
    const { tables, writes, deps } = harness({ exercises: [squat()] });
    expect(await setReferenceMax(tables, DB, COACH, report(), deps)).toEqual({ status: "not-allowed" });
    expect(await setReferenceMax(tables, DB, STRANGER, report(), deps)).toEqual({ status: "not-allowed" });
    expect(writes).toHaveLength(0);
  });

  it("is only a tested max", async () => {
    const { tables, writes, deps } = harness({ exercises: [squat()] });
    expect(await setReferenceMax(tables, DB, ATHLETE, report({ kind: "training" }), deps)).toMatchObject({
      status: "invalid",
    });
    expect(writes).toHaveLength(0);
  });

  it("is only for a global competition lift: not a variation, not a hand-typed lift, not a missing one", async () => {
    for (const exercise of [
      squat({ name: "Pause Squat", normalised_name: "pause squat" }),
      squat({ is_global: false, owner_id: ATHLETE }),
    ]) {
      const { tables, writes, deps } = harness({ exercises: [exercise] });
      expect(await setReferenceMax(tables, DB, ATHLETE, report(), deps)).toMatchObject({ status: "invalid" });
      expect(writes).toHaveLength(0);
    }
    const none = harness();
    expect(await setReferenceMax(none.tables, DB, ATHLETE, report(), none.deps)).toMatchObject({ status: "invalid" });
  });

  it("is refused over 600 kg, as any max is, and writes nothing", async () => {
    const { tables, writes, deps } = harness({ exercises: [squat()] });
    expect(await setReferenceMax(tables, DB, ATHLETE, report({ valueKg: 601 }), deps)).toMatchObject({
      status: "invalid",
    });
    expect(writes).toHaveLength(0);
  });

  it("is refused over a row from anyone, of any kind: a coach's earlier number is never shadowed", async () => {
    for (const kind of ["tested", "training"]) {
      const { tables, writes, deps } = harness({
        exercises: [squat()],
        maxes: [{ $id: "max_9", athlete_id: ATHLETE, exercise_id: EXERCISE, kind, value_kg: 180, recorded_by: COACH }],
      });
      expect(await setReferenceMax(tables, DB, ATHLETE, report(), deps)).toEqual({ status: "exists" });
      expect(writes).toHaveLength(0);
    }
  });

  it("is refused over an earlier self-reported row too: one word per lift", async () => {
    const { tables, writes, deps } = harness({
      exercises: [squat()],
      maxes: [
        { $id: "max_9", athlete_id: ATHLETE, exercise_id: EXERCISE, kind: "tested", source: "self_reported", value_kg: 200 },
      ],
    });
    expect(await setReferenceMax(tables, DB, ATHLETE, report(), deps)).toEqual({ status: "exists" });
    expect(writes).toHaveLength(0);
  });

  it("does not look at another athlete's rows or another lift's", async () => {
    const { tables, deps } = harness({
      exercises: [squat()],
      maxes: [
        { $id: "max_1", athlete_id: "someone_else", exercise_id: EXERCISE, kind: "tested", value_kg: 300 },
        { $id: "max_2", athlete_id: ATHLETE, exercise_id: "ex-bench", kind: "tested", value_kg: 150 },
      ],
    });
    expect(await setReferenceMax(tables, DB, ATHLETE, report(), deps)).toMatchObject({ status: "created" });
  });

  it("leaves a coach's own write exactly as it was: no marker on the row, so it works before v33 is applied", async () => {
    const { tables, writes, deps } = harness();
    await setReferenceMax(tables, DB, COACH, input({ kind: "tested" }), deps);
    expect(writes[0].data).not.toHaveProperty("source");
  });
});
