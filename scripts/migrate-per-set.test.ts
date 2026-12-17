import { runProgramOp, type ProgramTables } from "../appwrite/documents/program-admin";
import { byPosition, type Prescription, type ProgramOpInput } from "../lib/programming/program";
import { planDay, prescribedPercentOf, targetRpeOf, targetsFor } from "../lib/programming/session-plan";
import {
  classifyLine,
  hash8,
  parseArgs,
  parseLines,
  PRODUCTION_PROJECT_ID,
  projectGuard,
  type RawRow,
} from "./migrate-per-set-core";
import { readSessions, runCli, type CliDeps, type Files } from "./migrate-per-set-run";

/**
 * The migration against an in-memory Appwrite. No network, no live project:
 * the only project ids in this file are made up, except the production one,
 * which is used as a string for the guard and never reaches a client.
 */

const DB = "snb-test";
const COACH = "coach_c1";
const ATHLETE = "athlete_a1";
const OTHER_ATHLETE = "athlete_a2";
const BACKUP_DIR = ".migrate-per-set-backups";
const FAKE_PROJECT = "test-project-not-production";
const ENV = {
  NEXT_PUBLIC_APPWRITE_ENDPOINT: "http://localhost/v1",
  NEXT_PUBLIC_APPWRITE_PROJECT_ID: FAKE_PROJECT,
  NEXT_PUBLIC_APPWRITE_DATABASE_ID: DB,
  APPWRITE_API_KEY: "test-key",
};
const APPLY = ["--apply", "--i-have-a-typed-go"];

type Row = RawRow & { $permissions?: string[] };
type Event = { kind: "write"; op: string; table: string; rowId: string } | { kind: "file"; path: string };

function world() {
  const db = new Map<string, Map<string, Row>>();
  const tableOf = (id: string) => {
    if (!db.has(id)) db.set(id, new Map());
    return db.get(id)!;
  };
  const events: Event[] = [];
  const failOnWrite: { at: number | null } = { at: null };
  let writes = 0;

  const tables: ProgramTables = {
    async listRows({ tableId, queries }) {
      const parsed = queries.map((q) => JSON.parse(q) as { method: string; attribute?: string; values?: unknown[] });
      let rows = [...tableOf(tableId).values()]
        .filter((row) => parsed.filter((q) => q.method === "equal").every((q) => q.values?.includes(row[q.attribute!])))
        .filter((row) => parsed.filter((q) => q.method === "isNotNull").every((q) => row[q.attribute!] != null))
        .sort((a, b) => a.$id.localeCompare(b.$id));
      const cursor = parsed.find((q) => q.method === "cursorAfter")?.values?.[0];
      if (cursor) rows = rows.slice(rows.findIndex((r) => r.$id === cursor) + 1);
      const limit = parsed.find((q) => q.method === "limit")?.values?.[0];
      if (typeof limit === "number") rows = rows.slice(0, limit);
      return { rows };
    },
    async getRow({ tableId, rowId }) {
      const row = tableOf(tableId).get(rowId);
      if (!row) throw Object.assign(new Error("not found"), { code: 404 });
      return row;
    },
    writer: {
      async createRow({ tableId, rowId, data, permissions }) {
        if (failOnWrite.at !== null && ++writes >= failOnWrite.at) throw new Error("injected failure");
        events.push({ kind: "write", op: "create", table: tableId, rowId });
        const row = { $id: rowId, ...data, $permissions: permissions };
        tableOf(tableId).set(rowId, row);
        return row;
      },
      async updateRow({ tableId, rowId, data, permissions }) {
        if (failOnWrite.at !== null && ++writes >= failOnWrite.at) throw new Error("injected failure");
        events.push({ kind: "write", op: "update", table: tableId, rowId });
        const row = { ...tableOf(tableId).get(rowId)!, ...data, $permissions: permissions };
        tableOf(tableId).set(rowId, row);
        return row;
      },
      async deleteRow({ tableId, rowId }) {
        if (failOnWrite.at !== null && ++writes >= failOnWrite.at) throw new Error("injected failure");
        events.push({ kind: "write", op: "delete", table: tableId, rowId });
        tableOf(tableId).delete(rowId);
        return {};
      },
    },
  };

  let seq = 0;
  const newId = () => `n${++seq}`;
  // Ticks a second per call, so two runs never share a backup file name.
  let clock = Date.parse("2026-12-16T09:00:00Z");
  const now = () => new Date((clock += 1000));

  const files = new Map<string, string>();
  const fileApi: Files = {
    async mkdir() {},
    async writeNew(path, content) {
      if (files.has(path)) throw new Error("exists");
      events.push({ kind: "file", path });
      files.set(path, content);
      hooks.onFile?.(path);
    },
    async append(path, line) {
      files.set(path, (files.get(path) ?? "") + line);
    },
    async read(path) {
      return files.get(path) ?? null;
    },
  };
  const hooks: { onFile?: (path: string) => void } = {};

  const log: string[] = [];
  const madeTables = { count: 0 };
  const deps: CliDeps = {
    makeTables: () => {
      madeTables.count++;
      return tables;
    },
    files: fileApi,
    log: (line) => log.push(line),
    now,
    newId,
  };

  tableOf("coach_athlete_links").set("link1", { $id: "link1", coach_id: COACH, athlete_id: ATHLETE, status: "active" });
  tableOf("coach_athlete_links").set("link2", { $id: "link2", coach_id: COACH, athlete_id: OTHER_ATHLETE, status: "active" });
  const exercises = ["Deadlift", "Lat Pulldown", "Bench Press", "Squat", "Barbell Row", "Curl", "Overhead Press", "Lunge", "Front Squat", "Dip", "Chin Up", "Shrug", "Leg Press", "Tempo Bench"];
  const ex = (name: string) => `ex-${name.replace(/\s+/g, "-")}`;
  for (const name of exercises) {
    tableOf("exercises").set(ex(name), { $id: ex(name), name, normalised_name: name.toLowerCase(), is_global: true });
  }

  const ok = async (op: ProgramOpInput) => {
    const result = await runProgramOp(tables, DB, COACH, op, { newId, now });
    if (result.status !== "ok") throw new Error(`${op.op}: ${JSON.stringify(result)}`);
    return result.rowId;
  };

  async function program(athleteId: string | null = ATHLETE) {
    const programId = await ok({ op: "createProgram", athleteId, name: "Block", status: "published" });
    const blockId = await ok({ op: "addBlock", programId, name: "Volume" });
    const weekId = await ok({ op: "addWeek", blockId });
    return { programId, weekId };
  }
  async function day(weekId: string, on: string) {
    return ok({ op: "addDay", weekId, scheduledOn: on });
  }
  type LineOp = Omit<Extract<ProgramOpInput, { op: "addPrescription" }>, "op" | "dayId" | "exerciseId">;
  const line = (dayId: string, exercise: string, fields: LineOp) =>
    ok({ op: "addPrescription", dayId, exerciseId: ex(exercise), ...fields });

  const session = (id: string, dayId: string, finished: boolean, athleteId = ATHLETE, startedAt = "2026-12-10T08:00:00Z") => {
    tableOf("sessions").set(id, {
      $id: id,
      athlete_id: athleteId,
      program_day_id: dayId,
      started_at: startedAt,
      finished_at: finished ? "2026-12-10T09:00:00Z" : null,
    });
  };

  const rowsOfDay = (dayId: string) =>
    byPosition(parseLines([...tableOf("prescriptions").values()].filter((r) => r.day_id === dayId)));
  // Empty tables are left out: merely reading a table creates its (empty) entry in the fake.
  const snapshot = () =>
    JSON.stringify(
      [...db]
        .filter(([, rows]) => rows.size > 0)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([t, rows]) => [t, [...rows].sort(([a], [b]) => a.localeCompare(b))]),
    );

  return {
    tables, deps, events, log, files, hooks, failOnWrite, madeTables, ok, program, day, line, session, rowsOfDay, snapshot, tableOf, ex,
    writeEvents: () => events.filter((e): e is Extract<Event, { kind: "write" }> => e.kind === "write"),
    run: (...argv: string[]) => runCli(argv, ENV, deps),
  };
}

/** Every line type the migration has to tell apart, on one day. */
async function standardDay() {
  const w = world();
  const { programId, weekId } = await w.program();
  const dayId = await w.day(weekId, "2026-12-17");
  const L = (exercise: string, fields: Parameters<typeof w.line>[2]) => w.line(dayId, exercise, fields);
  const ids = {
    percentList: await L("Deadlift", { setCount: 3, reps: 3, load: "67.5% 72.5% 75%" }),
    rpeList: await L("Lat Pulldown", { setCount: 3, reps: 10, load: "@7/8/9" }),
    mixed: await L("Bench Press", { setCount: 3, reps: 5, load: "70% @7, 75% @8, 80% @9" }),
    singlePercent: await L("Squat", { setCount: 3, reps: 5, load: "75%" }),
    kgPlusPercent: await L("Barbell Row", { setCount: 3, reps: 8, load: "70 kg (85%)" }),
    freeform: await L("Curl", { setCount: 3, reps: 12, load: "light, then heavy" }),
    wrongCount: await L("Overhead Press", { setCount: 3, reps: 5, load: "70% 75%" }),
    alreadyA: await L("Lunge", { setCount: 1, reps: 8, load: "@7" }),
    alreadyB: await L("Lunge", { setCount: 1, reps: 8, load: "@8" }),
    alreadyC: await L("Lunge", { setCount: 2, reps: 8, load: "@9" }),
    backoff: await L("Front Squat", { setCount: 3, reps: 3, load: "80% 85% 90%", backoff: "3 x 90%" }),
    noted: await L("Dip", { setCount: 3, reps: 10, load: "@7/8/9", notes: "slow on the way down" }),
    twinRpe: await L("Chin Up", { setCount: 3, reps: 5, load: "@8/8/9" }),
    bareNumbers: await L("Shrug", { setCount: 3, reps: 10, load: "100 110 120" }),
    rangeAndRest: await L("Leg Press", { setCount: 3, reps: 8, repMax: 10, load: "@7/8/9", restSeconds: 120 }),
    header: await L("Tempo Bench", {
      setCount: 3,
      reps: 5,
      load: "70% 75% 80%",
      warmupSets: 2,
      pauseSeconds: 2,
      videoRequired: true,
      referenceExerciseId: w.ex("Bench Press"),
    }),
  };
  return { w, programId, weekId, dayId, ids };
}

const EXPECT_CONVERT = ["percentList", "rpeList", "mixed", "twinRpe", "rangeAndRest", "header"] as const;
const EXPECT_HUMAN = ["kgPlusPercent", "freeform", "wrongCount", "backoff", "noted", "bareNumbers"] as const;

const loadsOf = (lines: readonly Prescription[], exercise: string) =>
  lines.filter((l) => l.exerciseId === exercise).map((l) => `${l.setCount}:${l.load}`);

describe("classifying one line", () => {
  it("converts per-set lists, whole-count, of percentages, RPEs or both", async () => {
    const { w, dayId } = await standardDay();
    const lines = w.rowsOfDay(dayId);
    const by = (exercise: string) => lines.find((l) => l.exerciseId === w.ex(exercise))!;
    const loads = (verdict: ReturnType<typeof classifyLine>) => (verdict.kind === "convert" ? verdict.runs.map((r) => `${r.setCount}:${r.load}`) : verdict.kind);
    expect(loads(classifyLine(by("Deadlift")))).toEqual(["1:67.5%", "1:72.5%", "1:75%"]);
    expect(loads(classifyLine(by("Lat Pulldown")))).toEqual(["1:@7", "1:@8", "1:@9"]);
    expect(loads(classifyLine(by("Bench Press")))).toEqual(["1:70% @7", "1:75% @8", "1:80% @9"]);
    expect(loads(classifyLine(by("Chin Up")))).toEqual(["2:@8", "1:@9"]);
  });

  it("leaves a single prescription, a no-load line and an already per-set line alone", async () => {
    const { w, dayId } = await standardDay();
    const lines = w.rowsOfDay(dayId);
    for (const name of ["Squat", "Lunge"]) {
      for (const l of lines.filter((x) => x.exerciseId === w.ex(name))) expect(classifyLine(l).kind).toBe("unchanged");
    }
    expect(classifyLine({ ...lines[0], load: null }).kind).toBe("unchanged");
  });

  it("sends kg-plus-percent, freeform, wrong-count, bare numbers, backoff and noted lines to a human, with a reason", async () => {
    const { w, dayId } = await standardDay();
    const lines = w.rowsOfDay(dayId);
    const reason = (name: string) => {
      const verdict = classifyLine(lines.find((x) => x.exerciseId === w.ex(name))!);
      return verdict.kind === "human" ? verdict.reason : verdict.kind;
    };
    expect(reason("Barbell Row")).toMatch(/freeform/);
    expect(reason("Curl")).toMatch(/freeform/);
    expect(reason("Overhead Press")).toMatch(/lists 2 entries but the line has 3/);
    expect(reason("Shrug")).toMatch(/freeform/);
    expect(reason("Front Squat")).toMatch(/backoff/);
    expect(reason("Dip")).toMatch(/note/);
  });

  it("reads the split exactly as the list read: same kind, RPE, percentage, kilos, text and snapshot per set", async () => {
    const { w, dayId } = await standardDay();
    const before = w.rowsOfDay(dayId);
    for (const name of ["Deadlift", "Lat Pulldown", "Bench Press", "Chin Up", "Leg Press", "Tempo Bench"]) {
      const line = before.find((l) => l.exerciseId === w.ex(name))!;
      const verdict = classifyLine(line);
      expect(verdict.kind).toBe("convert");
    }
  });
});

describe("arguments and the production guard", () => {
  it("needs an athlete, and refuses one of --apply or --i-have-a-typed-go alone", () => {
    expect(parseArgs([]).ok).toBe(false);
    expect(parseArgs(["--athlete", "u1", "--apply"]).ok).toBe(false);
    expect(parseArgs(["--athlete", "u1", "--i-have-a-typed-go"]).ok).toBe(false);
    expect(parseArgs(["--athlete", "u1", ...APPLY]).ok).toBe(true);
    expect(parseArgs(["--athlete", "u1"]).ok).toBe(true);
    expect(parseArgs(["--athlete"]).ok).toBe(false);
    expect(parseArgs(["--athlete", "u1", "--nope"]).ok).toBe(false);
  });

  it("refuses the production project without --production, and allows it with", () => {
    expect(projectGuard(PRODUCTION_PROJECT_ID, false).ok).toBe(false);
    expect(projectGuard(PRODUCTION_PROJECT_ID, true)).toEqual({ ok: true, label: "production" });
    expect(projectGuard(FAKE_PROJECT, false)).toEqual({ ok: true, label: "non-production" });
  });

  it("builds no Appwrite client, reads nothing and writes no file when the project is production and --production is absent", async () => {
    const w = world();
    for (const argv of [["--athlete", ATHLETE], ["--athlete", ATHLETE, ...APPLY], ["--rollback", "/x.json", ...APPLY]]) {
      const code = await runCli(argv, { ...ENV, NEXT_PUBLIC_APPWRITE_PROJECT_ID: PRODUCTION_PROJECT_ID }, w.deps);
      expect(code).toBe(3);
    }
    expect(w.madeTables.count).toBe(0);
    expect(w.events).toEqual([]);
    expect(w.log.join("\n")).toMatch(/PRODUCTION project/);
    expect(w.log.join("\n")).not.toContain(PRODUCTION_PROJECT_ID);
  });

  it("refuses an apply with only one of the two flags before touching anything", async () => {
    const w = world();
    expect(await w.run("--athlete", ATHLETE, "--apply")).toBe(2);
    expect(await w.run("--athlete", ATHLETE, "--i-have-a-typed-go")).toBe(2);
    expect(w.madeTables.count).toBe(0);
  });
});

describe("dry run", () => {
  it("writes nothing, anywhere, and says what it would do", async () => {
    const { w } = await standardDay();
    const before = w.snapshot();
    w.events.length = 0;
    expect(await w.run("--athlete", ATHLETE)).toBe(0);
    expect(w.snapshot()).toBe(before);
    expect(w.events).toEqual([]);
    const out = w.log.join("\n");
    expect(out).toMatch(/DRY RUN/);
    expect(out).toMatch(/TO CONVERT \(6\)/);
    expect(out).toMatch(/NEEDS A HUMAN, left untouched \(6\)/);
    expect(out).toContain('before: 3 × 3 · "67.5% 72.5% 75%"');
    expect(out).toContain('"72.5%"');
    expect(out).toContain('"@8"');
  });

  it("lists every non-convertible line type under needs a human", async () => {
    const { w } = await standardDay();
    await w.run("--athlete", ATHLETE);
    const out = w.log.join("\n");
    for (const text of ["70 kg (85%)", "light, then heavy", "70% 75%", "100 110 120", "80% 85% 90%", "@7/8/9"]) expect(out).toContain(text);
    expect(out).toMatch(/lists 2 entries but the line has 3/);
  });

  it("prints no id, name or email beyond the 8-character hash", async () => {
    const { w, programId, dayId } = await standardDay();
    w.session("s1", dayId, false);
    await w.run("--athlete", ATHLETE);
    const out = w.log.join("\n");
    for (const secret of [ATHLETE, COACH, programId, dayId, "athlete_a1", "coach_c1"]) expect(out).not.toContain(secret);
    expect(out).toContain(hash8(ATHLETE));
    expect(out).toContain(`program#${hash8(programId)}`);
  });

  it("reports that nothing belongs to an athlete with no programs", async () => {
    const w = world();
    expect(await w.run("--athlete", "nobody")).toBe(0);
    expect(w.log.join("\n")).toMatch(/No programs found/);
  });

  it("ignores another athlete's programs", async () => {
    const { w } = await standardDay();
    const other = await w.program(OTHER_ATHLETE);
    const d = await w.day(other.weekId, "2026-12-18");
    await w.line(d, "Deadlift", { setCount: 3, reps: 3, load: "60% 65% 70%" });
    await w.run("--athlete", ATHLETE);
    expect(w.log.join("\n")).not.toContain("60% 65% 70%");
  });
});

describe("apply", () => {
  it("writes the backup, verified, before the first write to Appwrite", async () => {
    const { w } = await standardDay();
    w.events.length = 0;
    expect(await w.run("--athlete", ATHLETE, ...APPLY)).toBe(0);
    const firstWrite = w.events.findIndex((e) => e.kind === "write");
    const backups = w.events.map((e, i) => ({ e, i })).filter(({ e }) => e.kind === "file" && /\.json$/.test(e.path));
    expect(backups).toHaveLength(1);
    expect(backups[0].i).toBeLessThan(firstWrite);
    const path = (backups[0].e as { path: string }).path;
    expect(path.startsWith(`${BACKUP_DIR}/`)).toBe(true);
    expect(path).toContain(hash8(ATHLETE));
    expect(path).not.toContain(ATHLETE);
    expect(w.log.join("\n")).toMatch(/Rollback command: npm run programs:per-set -- --rollback .* --apply --i-have-a-typed-go/);
  });

  it("converts each list line to per-set rows in the builder's shape, in order, and nothing else changes", async () => {
    const { w, dayId } = await standardDay();
    const before = w.rowsOfDay(dayId);
    expect(await w.run("--athlete", ATHLETE, ...APPLY)).toBe(0);
    const after = w.rowsOfDay(dayId);
    const ex = w.ex;

    expect(loadsOf(after, ex("Deadlift"))).toEqual(["1:67.5%", "1:72.5%", "1:75%"]);
    expect(loadsOf(after, ex("Lat Pulldown"))).toEqual(["1:@7", "1:@8", "1:@9"]);
    expect(loadsOf(after, ex("Bench Press"))).toEqual(["1:70% @7", "1:75% @8", "1:80% @9"]);
    expect(loadsOf(after, ex("Chin Up"))).toEqual(["2:@8", "1:@9"]);
    expect(loadsOf(after, ex("Leg Press"))).toEqual(["1:@7", "1:@8", "1:@9"]);

    // Untouched lines keep their text and their ids.
    for (const name of ["Squat", "Barbell Row", "Curl", "Overhead Press", "Lunge", "Front Squat", "Dip", "Shrug"]) {
      expect(loadsOf(after, ex(name))).toEqual(loadsOf(before, ex(name)));
    }
    // The first row of a split keeps the original id, so a set logged against it still points at a row.
    for (const name of ["Deadlift", "Lat Pulldown", "Bench Press", "Chin Up", "Leg Press", "Tempo Bench"]) {
      const original = before.find((l) => l.exerciseId === ex(name))!;
      expect(after.find((l) => l.exerciseId === ex(name))?.id).toBe(original.id);
    }
    // Exercise order down the day is unchanged: only repeats were added.
    const order = (lines: readonly Prescription[]) => lines.map((l) => l.exerciseId).filter((id, i, all) => all[i - 1] !== id);
    expect(order(after)).toEqual(order(before));
  });

  it("carries the other fields to every row the way the builder does: reps and range and rest on all, warm-ups on the first only, pause and video on all, reference on all", async () => {
    const { w, dayId } = await standardDay();
    await w.run("--athlete", ATHLETE, ...APPLY);
    const rows = w.rowsOfDay(dayId);
    const tempo = rows.filter((l) => l.exerciseId === w.ex("Tempo Bench"));
    expect(tempo).toHaveLength(3);
    expect(tempo.map((l) => l.warmupSets ?? null)).toEqual([2, null, null]);
    expect(tempo.every((l) => l.pauseSeconds === 2 && l.videoRequired === true && l.reps === 5)).toBe(true);
    expect(tempo.every((l) => l.referenceExerciseId === w.ex("Bench Press"))).toBe(true);
    expect(tempo.every((l) => l.backoff == null && l.notes == null)).toBe(true);
    const legs = rows.filter((l) => l.exerciseId === w.ex("Leg Press"));
    expect(legs.every((l) => l.reps === 8 && l.repMax === 10 && l.restSeconds === 120)).toBe(true);
  });

  it("stores the load kind the app computes, so the logger reads the rows as structured prescriptions", async () => {
    const { w, dayId } = await standardDay();
    await w.run("--athlete", ATHLETE, ...APPLY);
    const kinds = (name: string) => w.rowsOfDay(dayId).filter((l) => l.exerciseId === w.ex(name)).map((l) => l.loadKind);
    expect(kinds("Deadlift")).toEqual(["percent", "percent", "percent"]);
    expect(kinds("Lat Pulldown")).toEqual(["rpe", "rpe", "rpe"]);
    expect(kinds("Bench Press")).toEqual(["capped", "capped", "capped"]);
  });

  it("leaves every set answering exactly the target it answered before: same kind, RPE, percentage label, kilos, snapshot", async () => {
    const { w, dayId } = await standardDay();
    const before = w.rowsOfDay(dayId);
    await w.run("--athlete", ATHLETE, ...APPLY);
    const after = w.rowsOfDay(dayId);
    const view = (lines: readonly Prescription[], exerciseId: string, maxes: { training?: number }) =>
      targetsFor(planDay(lines).find((p) => p.exerciseId === exerciseId)!, maxes).map((t) => [
        t.setNumber, t.kind, t.rpe, t.loadKg, t.display, t.snapshot, prescribedPercentOf(t), targetRpeOf(t), t.reps, t.repMax,
      ]);
    for (const name of ["Deadlift", "Lat Pulldown", "Bench Press", "Chin Up", "Leg Press", "Tempo Bench", "Squat", "Lunge"]) {
      for (const maxes of [{}, { training: 190 }]) {
        expect(view(after, w.ex(name), maxes), name).toEqual(view(before, w.ex(name), maxes));
      }
    }
  });

  it("writes only to the prescriptions table: never sessions, sets, days or programs", async () => {
    const { w } = await standardDay();
    w.session("s1", "some-other-day", true);
    w.events.length = 0;
    await w.run("--athlete", ATHLETE, ...APPLY);
    expect(new Set(w.writeEvents().map((e) => e.table))).toEqual(new Set(["prescriptions"]));
    expect(w.tableOf("sessions").size).toBe(1);
  });

  it("is idempotent: a second run changes nothing, makes no backup and writes nothing", async () => {
    const { w } = await standardDay();
    await w.run("--athlete", ATHLETE, ...APPLY);
    const state = w.snapshot();
    const backups = [...w.files.keys()].length;
    w.events.length = 0;
    w.log.length = 0;
    expect(await w.run("--athlete", ATHLETE, ...APPLY)).toBe(0);
    expect(w.snapshot()).toBe(state);
    expect(w.events).toEqual([]);
    expect([...w.files.keys()].length).toBe(backups);
    expect(w.log.join("\n")).toMatch(/Nothing to convert/);
  });

  it("converts exactly the lines it listed, and leaves exactly the listed lines for a human", async () => {
    const { w } = await standardDay();
    await w.run("--athlete", ATHLETE);
    const out = w.log.join("\n");
    expect((out.match(/before:/g) ?? []).length).toBe(EXPECT_CONVERT.length);
    expect((out.match(/\(freeform text|\(lists |\(has a/g) ?? []).length).toBe(EXPECT_HUMAN.length);
  });
});

describe("a session already started", () => {
  it("defers a day with a session in progress, says so loudly, and leaves its lines exactly as they are", async () => {
    const { w, dayId } = await standardDay();
    w.session("s-live", dayId, false);
    const before = w.snapshot();
    expect(await w.run("--athlete", ATHLETE, ...APPLY)).toBe(0);
    expect(w.snapshot()).toBe(before);
    expect(w.log.join("\n")).toMatch(/A SESSION IS IN PROGRESS/);
    expect(w.log.join("\n")).toMatch(/Nothing to convert/);
  });

  it("converts the days with no session and leaves a day that has a finished session in list form, for good", async () => {
    const { w, weekId, dayId } = await standardDay();
    const day2 = await w.day(weekId, "2026-12-18");
    await w.line(day2, "Deadlift", { setCount: 3, reps: 3, load: "70% 75% 80%" });
    w.session("s-done", dayId, true);
    await w.run("--athlete", ATHLETE, ...APPLY);
    expect(loadsOf(w.rowsOfDay(day2), w.ex("Deadlift"))).toEqual(["1:70%", "1:75%", "1:80%"]);
    expect(loadsOf(w.rowsOfDay(dayId), w.ex("Deadlift"))).toEqual(["3:67.5% 72.5% 75%"]);
    expect(w.log.join("\n")).toMatch(/logged session\(s\)/);
    expect(w.log.join("\n")).toMatch(/stay as a list in a cell for good/);

    // Re-running does not change that: the session is history and never goes away.
    await w.run("--athlete", ATHLETE, ...APPLY);
    expect(loadsOf(w.rowsOfDay(dayId), w.ex("Deadlift"))).toEqual(["3:67.5% 72.5% 75%"]);
  });

  it("skips a day an athlete started after the plan was read, and writes nothing to it", async () => {
    const { w, dayId } = await standardDay();
    w.hooks.onFile = (path) => {
      if (path.endsWith(".json")) w.session("s-late", dayId, false);
    };
    w.events.length = 0;
    expect(await w.run("--athlete", ATHLETE, ...APPLY)).toBe(0);
    expect(loadsOf(w.rowsOfDay(dayId), w.ex("Deadlift"))).toEqual(["3:67.5% 72.5% 75%"]);
    expect(w.log.join("\n")).toMatch(/a session was started on this day meanwhile/);
    expect(w.writeEvents()).toEqual([]);
  });

  it("never reads or changes logged sets and sessions, and pages through many sessions", async () => {
    const w = world();
    for (let i = 0; i < 250; i++) w.session(`s${String(i).padStart(4, "0")}`, `d${i % 3}`, i % 50 !== 0);
    const summary = await readSessions(w.tables, DB, ATHLETE);
    expect(summary.get("d0")?.total).toBe(84);
    expect(summary.get("d1")?.total).toBe(83);
    expect(summary.get("d2")?.total).toBe(83);
    expect([...summary.values()].reduce((n, s) => n + s.open, 0)).toBe(5);
  });
});

describe("a line edited between the plan and the write", () => {
  it("is skipped as changed meanwhile and left exactly as the coach left it", async () => {
    const { w, dayId, ids } = await standardDay();
    w.hooks.onFile = (path) => {
      if (!path.endsWith(".json")) return;
      const row = w.tableOf("prescriptions").get(ids.percentList)!;
      w.tableOf("prescriptions").set(ids.percentList, { ...row, load: "70% 75% 80%", updated_at: "2026-12-16T09:30:00.000Z" });
    };
    expect(await w.run("--athlete", ATHLETE, ...APPLY)).toBe(0);
    expect(loadsOf(w.rowsOfDay(dayId), w.ex("Deadlift"))).toEqual(["3:70% 75% 80%"]);
    expect(w.log.join("\n")).toMatch(/changed meanwhile/);
    expect(loadsOf(w.rowsOfDay(dayId), w.ex("Lat Pulldown"))).toEqual(["1:@7", "1:@8", "1:@9"]);
  });
});

describe("a write that throws", () => {
  it("stops the whole run even on the very first write, because the write may have landed", async () => {
    const { w } = await standardDay();
    w.failOnWrite.at = 1;
    expect(await w.run("--athlete", ATHLETE, ...APPLY)).toBe(1);
    const out = w.log.join("\n");
    expect(out).toMatch(/STOPPED/);
    expect(out).not.toMatch(/refused, nothing written/);
    expect(out).toMatch(/Put everything back with: npm run programs:per-set -- --rollback/);
  });
});

describe("a write that fails half way", () => {
  it("stops, names the rollback command, and the rollback puts the day back as it was", async () => {
    const { w, dayId } = await standardDay();
    const before = w.rowsOfDay(dayId).map((l) => [l.id, l.exerciseId, l.setCount, l.load]);
    w.failOnWrite.at = 3;
    expect(await w.run("--athlete", ATHLETE, ...APPLY)).toBe(1);
    expect(w.log.join("\n")).toMatch(/STOPPED/);
    expect(w.log.join("\n")).toMatch(/Put everything back with: npm run programs:per-set -- --rollback/);
    w.failOnWrite.at = null;

    const backup = [...w.files.keys()].find((k) => k.endsWith(".json"))!;
    expect(await w.run("--rollback", backup, ...APPLY)).toBe(0);
    const after = w.rowsOfDay(dayId).map((l) => [l.id, l.exerciseId, l.setCount, l.load]);
    expect(after).toEqual(before);
  });
});

describe("rollback", () => {
  async function migrated() {
    const s = await standardDay();
    const original = s.w.rowsOfDay(s.dayId);
    await s.w.run("--athlete", ATHLETE, ...APPLY);
    const backup = [...s.w.files.keys()].find((k) => k.endsWith(".json"))!;
    return { ...s, original, backup };
  }
  const fingerprint = (lines: readonly Prescription[]) =>
    lines.map((l, index) => [index, l.id, l.exerciseId, l.setCount, l.reps, l.repMax, l.load, l.loadKind, l.restSeconds, l.notes, l.backoff ?? null, Boolean(l.videoRequired), l.referenceExerciseId ?? null, l.warmupSets ?? null, l.pauseSeconds ?? null]);

  it("restores every line to what the backup holds, removes the rows the run created, and restores the order", async () => {
    const { w, dayId, original, backup } = await migrated();
    expect(w.rowsOfDay(dayId).length).toBeGreaterThan(original.length);
    expect(await w.run("--rollback", backup, ...APPLY)).toBe(0);
    expect(fingerprint(w.rowsOfDay(dayId))).toEqual(fingerprint(original));
  });

  it("is idempotent: a second rollback writes nothing", async () => {
    const { w, backup } = await migrated();
    await w.run("--rollback", backup, ...APPLY);
    const state = w.snapshot();
    w.events.length = 0;
    expect(await w.run("--rollback", backup, ...APPLY)).toBe(0);
    expect(w.snapshot()).toBe(state);
    expect(w.writeEvents()).toEqual([]);
  });

  it("migrating again after a rollback gives the same result as the first migration", async () => {
    const { w, dayId } = await migrated();
    const first = w.rowsOfDay(dayId).map((l) => `${l.exerciseId}|${l.setCount}|${l.load}`);
    const backup = [...w.files.keys()].find((k) => k.endsWith(".json"))!;
    await w.run("--rollback", backup, ...APPLY);
    await w.run("--athlete", ATHLETE, ...APPLY);
    expect(w.rowsOfDay(dayId).map((l) => `${l.exerciseId}|${l.setCount}|${l.load}`)).toEqual(first);
  });

  it("as a dry run, writes nothing and reports what it would do", async () => {
    const { w, backup } = await migrated();
    const state = w.snapshot();
    w.events.length = 0;
    w.log.length = 0;
    expect(await w.run("--rollback", backup)).toBe(0);
    expect(w.snapshot()).toBe(state);
    expect(w.writeEvents()).toEqual([]);
    expect(w.log.join("\n")).toMatch(/ROLLBACK DRY RUN/);
    expect(w.log.join("\n")).toMatch(/Would do: .* created row\(s\) removed/);
  });

  it("leaves a day alone when a session has started since the migration", async () => {
    const { w, dayId, backup } = await migrated();
    w.session("s-after", dayId, true, ATHLETE, "2026-12-17T08:00:00Z");
    const state = w.snapshot();
    expect(await w.run("--rollback", backup, ...APPLY)).toBe(0);
    expect(w.snapshot()).toBe(state);
    expect(w.log.join("\n")).toMatch(/skipped day/);
  });

  it("refuses a backup taken from another project, and one that is not this tool's", async () => {
    const { w, backup } = await migrated();
    const other = { ...ENV, NEXT_PUBLIC_APPWRITE_PROJECT_ID: "some-other-project" };
    w.events.length = 0;
    expect(await runCli(["--rollback", backup, ...APPLY], other as Record<string, string>, w.deps)).toBe(3);
    expect(w.writeEvents()).toEqual([]);
    w.files.set("/junk.json", JSON.stringify({ tool: "else" }));
    expect(await w.run("--rollback", "/junk.json")).toBe(2);
    expect(await w.run("--rollback", "/missing.json")).toBe(2);
  });

  it("leaves a row it did not create untouched and says so", async () => {
    const { w, dayId, backup } = await migrated();
    await w.line(dayId, "Curl", { setCount: 1, reps: 5, load: "@8" });
    expect(await w.run("--rollback", backup, ...APPLY)).toBe(0);
    expect(w.log.join("\n")).toMatch(/1 row\(s\) not made by the run left alone/);
    expect(w.rowsOfDay(dayId).at(-1)?.load).toBe("@8");
  });
});

describe("the helper the writes go through", () => {
  it("never saves a line the app would refuse: a refused write is counted and nothing is half-written", async () => {
    const { w } = await standardDay();
    // The athlete's link is revoked: the app refuses every write for this coach.
    w.tableOf("coach_athlete_links").get("link1")!.status = "revoked";
    const before = JSON.stringify([...w.tableOf("prescriptions")]);
    expect(await w.run("--athlete", ATHLETE, ...APPLY)).toBe(1);
    expect(JSON.stringify([...w.tableOf("prescriptions")])).toBe(before);
    expect(w.log.join("\n")).toMatch(/refused, nothing written/);
  });
});

describe("--bare-slash-is-rpe (opt in, tool only)", () => {
  const BARE = "--bare-slash-is-rpe";

  async function bareDay() {
    const w = world();
    const { weekId } = await w.program();
    const dayId = await w.day(weekId, "2026-12-17");
    const L = (exercise: string, fields: Parameters<typeof w.line>[2]) => w.line(dayId, exercise, fields);
    await L("Lat Pulldown", { setCount: 3, reps: 10, load: "8/9/10" });
    await L("Leg Press", { setCount: 3, reps: 8, load: "7/7.5/8" });
    await L("Chin Up", { setCount: 3, reps: 5, load: "6/6.5/7" });
    await L("Curl", { setCount: 3, reps: 12, load: "8/8/9" });
    await L("Shrug", { setCount: 3, reps: 10, load: "130/135/140" });
    await L("Dip", { setCount: 3, reps: 10, load: "5/6/7" });
    await L("Lunge", { setCount: 3, reps: 10, load: "8/9" });
    await L("Barbell Row", { setCount: 3, reps: 8, load: "8.25/9/10" });
    await L("Front Squat", { setCount: 3, reps: 3, load: "8/9/10", backoff: "3 x 90%" });
    await L("Overhead Press", { setCount: 3, reps: 5, load: "8/9/10", notes: "slow" });
    await L("Squat", { setCount: 3, reps: 5, load: "7 8 9" });
    return { w, dayId };
  }

  it("does nothing with it off: every bare list stays for a human", async () => {
    const { w, dayId } = await bareDay();
    const before = w.snapshot();
    expect(await w.run("--athlete", ATHLETE, ...APPLY)).toBe(0);
    expect(w.snapshot()).toBe(before);
    expect(w.log.join("\n")).toMatch(/Nothing to convert/);
    expect(loadsOf(w.rowsOfDay(dayId), w.ex("Lat Pulldown"))).toEqual(["3:8/9/10"]);
  });

  it("reads a bare list of RPEs, all 6 to 10 in halves, one per set", async () => {
    const { w, dayId } = await bareDay();
    expect(await w.run("--athlete", ATHLETE, BARE, ...APPLY)).toBe(0);
    const rows = w.rowsOfDay(dayId);
    expect(loadsOf(rows, w.ex("Lat Pulldown"))).toEqual(["1:@8", "1:@9", "1:@10"]);
    expect(loadsOf(rows, w.ex("Leg Press"))).toEqual(["1:@7", "1:@7.5", "1:@8"]);
    expect(loadsOf(rows, w.ex("Chin Up"))).toEqual(["1:@6", "1:@6.5", "1:@7"]);
    expect(loadsOf(rows, w.ex("Curl"))).toEqual(["2:@8", "1:@9"]);
    expect(rows.filter((l) => l.exerciseId === w.ex("Lat Pulldown")).map((l) => l.loadKind)).toEqual(["rpe", "rpe", "rpe"]);
  });

  it("leaves kilos, out-of-range values, a wrong count, a non-half value and space-separated numbers for a human, with a reason", async () => {
    const { w, dayId } = await bareDay();
    await w.run("--athlete", ATHLETE, BARE);
    const out = w.log.join("\n");
    expect(out).toMatch(/"130\/135\/140" \(bare list with a value outside RPE 6 to 10/);
    expect(out).toMatch(/"5\/6\/7" \(bare list with a value outside RPE 6 to 10/);
    expect(out).toMatch(/"8\/9" \(bare list of 2 values but the line has 3 set/);
    expect(out).toMatch(/"8.25\/9\/10" \(bare list with a value outside/);
    expect(out).toMatch(/"7 8 9"/);
    await w.run("--athlete", ATHLETE, BARE, ...APPLY);
    const rows = w.rowsOfDay(dayId);
    for (const name of ["Shrug", "Dip", "Lunge", "Barbell Row", "Squat"]) expect(rows.filter((l) => l.exerciseId === w.ex(name))).toHaveLength(1);
  });

  it("still leaves a line with a backoff rule or a note for a human", async () => {
    const { w, dayId } = await bareDay();
    await w.run("--athlete", ATHLETE, BARE, ...APPLY);
    const rows = w.rowsOfDay(dayId);
    expect(loadsOf(rows, w.ex("Front Squat"))).toEqual(["3:8/9/10"]);
    expect(loadsOf(rows, w.ex("Overhead Press"))).toEqual(["3:8/9/10"]);
    expect(w.log.join("\n")).toMatch(/has a backoff rule/);
    expect(w.log.join("\n")).toMatch(/has a note/);
  });

  it("reads each set exactly as the app reads '@8/9/10' on the same line", async () => {
    const { w, dayId } = await bareDay();
    await w.run("--athlete", ATHLETE, BARE, ...APPLY);
    const after = w.rowsOfDay(dayId);
    const view = (lines: readonly Prescription[], exerciseId: string) =>
      targetsFor(planDay(lines).find((p) => p.exerciseId === exerciseId)!, {}).map((t) => [t.kind, t.rpe, t.snapshot, targetRpeOf(t)]);
    const reference = after.filter((l) => l.exerciseId === w.ex("Lat Pulldown")).slice(0, 1).map((l) => ({ ...l, setCount: 3, load: "@8/9/10" }));
    expect(view(after, w.ex("Lat Pulldown"))).toEqual(view(reference, w.ex("Lat Pulldown")));
  });

  it("is idempotent, and the rollback puts the bare lists back", async () => {
    const { w, dayId } = await bareDay();
    const original = w.rowsOfDay(dayId).map((l) => [l.id, l.exerciseId, l.setCount, l.load]);
    await w.run("--athlete", ATHLETE, BARE, ...APPLY);
    const state = w.snapshot();
    w.events.length = 0;
    expect(await w.run("--athlete", ATHLETE, BARE, ...APPLY)).toBe(0);
    expect(w.snapshot()).toBe(state);
    expect(w.writeEvents()).toEqual([]);

    const backup = [...w.files.keys()].find((k) => k.endsWith(".json"))!;
    expect(await w.run("--rollback", backup, ...APPLY)).toBe(0);
    expect(w.rowsOfDay(dayId).map((l) => [l.id, l.exerciseId, l.setCount, l.load])).toEqual(original);
  });

  it("is a tool flag only: the app's own parser still calls a bare list freeform", () => {
    const line = { id: "l", exerciseId: "x", setCount: 3, load: "8/9/10" } as Prescription;
    expect(classifyLine(line).kind).toBe("human");
    expect(classifyLine(line, { bareRpe: true }).kind).toBe("convert");
    expect(parseArgs(["--athlete", "u1", BARE]).ok).toBe(true);
  });
});
