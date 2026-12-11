import { describe, expect, it, vi } from "vitest";
import type { ProgramOp } from "@/lib/programming/program";
import { memoryOutbox } from "./memory-outbox";
import {
  PROGRAM_EMAIL_DEBOUNCE_MS,
  classifyProgramOp,
  enqueueProgramUpdate,
  programChangeOf,
  type ProgramFacts,
} from "./program-events";

const COACH = "coach";
const ATHLETE = "athlete";

const facts = (over: Partial<ProgramFacts> = {}): ProgramFacts => ({
  programId: "prog",
  coachId: COACH,
  athleteId: ATHLETE,
  programStatus: "published",
  weekId: "wk",
  weekStatus: "published",
  allWeeksPublished: true,
  ...over,
});

const op = (o: Record<string, unknown>) => o as unknown as ProgramOp;
const decide = (o: Record<string, unknown>, f: ProgramFacts | null = facts()) => classifyProgramOp(op(o), f, COACH);

describe("classifyProgramOp: publishing", () => {
  it("publishing a draft program is a publish with no single week", () => {
    expect(decide({ op: "publishProgram", programId: "prog" }, facts({ programStatus: "draft", weekId: null, weekStatus: null, allWeeksPublished: false }))).toEqual({
      send: { kind: "publish", programId: "prog", athleteId: ATHLETE, weekId: null },
    });
  });

  it("publishing a program with a draft week left is still a publish, even when the program row is already published", () => {
    expect("send" in decide({ op: "publishProgram", programId: "prog" }, facts({ weekId: null, weekStatus: null, allWeeksPublished: false }))).toBe(true);
  });

  it("publishing what is already fully published changes nothing", () => {
    expect(decide({ op: "publishProgram", programId: "prog" }, facts({ weekId: null, weekStatus: null }))).toEqual({ skip: "nothing-changed" });
    expect(decide({ op: "publishWeek", weekId: "wk" })).toEqual({ skip: "nothing-changed" });
  });

  it("publishing a draft week names that week, and publishes the program with it", () => {
    for (const programStatus of ["draft", "published"] as const) {
      expect(decide({ op: "publishWeek", weekId: "wk" }, facts({ weekStatus: "draft", programStatus }))).toEqual({
        send: { kind: "publish", programId: "prog", athleteId: ATHLETE, weekId: "wk" },
      });
    }
  });

  it("updateWeek to published: a publish on a published program, nothing on a draft one (the athlete still sees nothing)", () => {
    expect(decide({ op: "updateWeek", weekId: "wk", status: "published" }, facts({ weekStatus: "draft" }))).toEqual({
      send: { kind: "publish", programId: "prog", athleteId: ATHLETE, weekId: "wk" },
    });
    expect(decide({ op: "updateWeek", weekId: "wk", status: "published" }, facts({ weekStatus: "draft", programStatus: "draft" }))).toEqual({ skip: "draft-program" });
    expect(decide({ op: "updateWeek", weekId: "wk", status: "published" })).toEqual({ skip: "nothing-changed" });
  });

  it("updateProgram to published is a publish; any other update is not athlete-visible", () => {
    expect("send" in decide({ op: "updateProgram", programId: "prog", status: "published" }, facts({ programStatus: "draft", weekId: null, weekStatus: null }))).toBe(true);
    expect(decide({ op: "updateProgram", programId: "prog", status: "published" }, facts({ weekId: null, weekStatus: null }))).toEqual({ skip: "nothing-changed" });
    for (const patch of [{ name: "New name" }, { notes: "x" }, { status: "archived" }, { status: "draft" }]) {
      expect(decide({ op: "updateProgram", programId: "prog", ...patch }, facts({ weekId: null, weekStatus: null }))).toEqual({ skip: "not-athlete-visible" });
    }
  });

  it("unpublishing a week sends nothing", () => {
    expect(decide({ op: "updateWeek", weekId: "wk", status: "draft" })).toEqual({ skip: "unpublish" });
  });
});

describe("classifyProgramOp: edits", () => {
  const EDITS = [
    { op: "addDay", weekId: "wk" },
    { op: "updateDay", dayId: "d" },
    { op: "removeDay", dayId: "d" },
    { op: "addPrescription", dayId: "d", exerciseId: "e" },
    { op: "updatePrescription", prescriptionId: "p" },
    { op: "removePrescription", prescriptionId: "p" },
    { op: "removeWeek", weekId: "wk" },
    { op: "copyDay", dayId: "d", toWeekId: "wk" },
    { op: "reorder", level: "days", parentId: "wk", orderedIds: ["a"] },
    { op: "reorder", level: "prescriptions", parentId: "d", orderedIds: ["a"] },
    { op: "updateWeek", weekId: "wk", label: "Deload" },
  ];

  it.each(EDITS)("$op on a published week of a published program is an edit", (o) => {
    expect(decide(o)).toEqual({ send: { kind: "edit", programId: "prog", athleteId: ATHLETE } });
  });

  it.each(EDITS)("$op on a draft week sends nothing", (o) => {
    expect(decide(o, facts({ weekStatus: "draft" }))).toEqual({ skip: "draft-week" });
  });

  it.each(EDITS)("$op in a draft program sends nothing", (o) => {
    expect(decide(o, facts({ programStatus: "draft" }))).toEqual({ skip: "draft-program" });
  });

  it.each([
    { op: "createProgram", athleteId: ATHLETE, name: "x" },
    { op: "addBlock", programId: "prog", name: "x" },
    { op: "updateBlock", blockId: "b", name: "x" },
    { op: "addWeek", blockId: "b", status: "published" },
    { op: "removeBlock", blockId: "b" },
    { op: "duplicateWeek", weekId: "wk" },
    { op: "copyWeek", weekId: "wk", toBlockId: "b" },
    { op: "copyProgram", programId: "prog", athleteId: ATHLETE },
    { op: "createExercise", programId: "prog", name: "x" },
    { op: "reorder", level: "weeks", parentId: "b", orderedIds: ["a"] },
    { op: "reorder", level: "blocks", parentId: "prog", orderedIds: ["a"] },
  ])("$op never sends: it changes no published training day", (o) => {
    expect(decide(o)).toEqual({ skip: "not-athlete-visible" });
  });
});

describe("classifyProgramOp: who it is for", () => {
  it("a template has no athlete", () => {
    expect(decide({ op: "addDay", weekId: "wk" }, facts({ athleteId: null }))).toEqual({ skip: "template" });
  });

  it("a coach programming themselves is not emailed, whoever the caller is", () => {
    expect(decide({ op: "addDay", weekId: "wk" }, facts({ athleteId: COACH }))).toEqual({ skip: "self-coached" });
    expect(classifyProgramOp(op({ op: "addDay", weekId: "wk" }), facts({ athleteId: ATHLETE }), ATHLETE)).toEqual({ skip: "self-coached" });
  });

  it("unreadable state sends nothing", () => {
    expect(decide({ op: "addDay", weekId: "wk" }, null)).toEqual({ skip: "no-facts" });
  });
});

describe("enqueueProgramUpdate", () => {
  const T0 = new Date("2026-12-11T10:00:00Z");
  const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
  const week = (weekId: string | null = "wk") => ({ kind: "publish", programId: "prog", athleteId: ATHLETE, weekId }) as const;
  const edit = { kind: "edit", programId: "prog", athleteId: ATHLETE } as const;

  it("opens a window 15 minutes long, addressed by ids only", async () => {
    const outbox = memoryOutbox();
    await enqueueProgramUpdate(outbox, week(), T0, vi.fn());
    const [row] = [...outbox.rows.values()];
    expect(row).toMatchObject({ kind: "program_updated", recipientId: ATHLETE, subjectId: "prog", refId: "wk", seq: 1, status: "pending" });
    expect(row.dueAt.getTime() - T0.getTime()).toBe(PROGRAM_EMAIL_DEBOUNCE_MS);
    expect(PROGRAM_EMAIL_DEBOUNCE_MS).toBe(15 * 60_000);
  });

  it("a burst of edits is one row whose due time keeps moving to 15 minutes after the latest", async () => {
    const outbox = memoryOutbox();
    for (const m of [0, 3, 9, 20]) await enqueueProgramUpdate(outbox, edit, at(m), vi.fn());
    expect(outbox.rows.size).toBe(1);
    const [row] = [...outbox.rows.values()];
    expect(row.dueAt).toEqual(at(35));
    expect(row.refId).toBeNull();
    expect(programChangeOf(row)).toBe("week-edited");
  });

  it("a publish raises the wording of a pending edit, and a later edit does not lower it", async () => {
    const outbox = memoryOutbox();
    await enqueueProgramUpdate(outbox, edit, at(0), vi.fn());
    await enqueueProgramUpdate(outbox, week("wk2"), at(1), vi.fn());
    await enqueueProgramUpdate(outbox, edit, at(2), vi.fn());
    const [row] = [...outbox.rows.values()];
    expect(outbox.rows.size).toBe(1);
    expect(programChangeOf(row)).toBe("week-published");
    expect(row.refId).toBe("wk2");
  });

  it("publishing the whole program beats a week, and a later week does not undo it", async () => {
    const outbox = memoryOutbox();
    await enqueueProgramUpdate(outbox, week("wk1"), at(0), vi.fn());
    await enqueueProgramUpdate(outbox, week(null), at(1), vi.fn());
    await enqueueProgramUpdate(outbox, week("wk3"), at(2), vi.fn());
    const [row] = [...outbox.rows.values()];
    expect(programChangeOf(row)).toBe("block-published");
    expect(row.refId).toBe("prog");
  });

  it("once the newest row is claimed or sent, the next write opens seq + 1", async () => {
    const outbox = memoryOutbox();
    await enqueueProgramUpdate(outbox, edit, at(0), vi.fn());
    for (const status of ["sending", "sent", "skipped", "failed"] as const) {
      const newest = (await outbox.newest("program_updated", "prog", ATHLETE))!;
      outbox.rows.get(newest.id)!.status = status;
      await enqueueProgramUpdate(outbox, edit, at(60), vi.fn());
    }
    expect([...outbox.rows.values()].map((r) => r.seq).sort()).toEqual([1, 2, 3, 4, 5]);
    expect([...outbox.rows.values()].filter((r) => r.status === "pending")).toHaveLength(1);
  });

  it("two programs, or two athletes, never share a window", async () => {
    const outbox = memoryOutbox();
    await enqueueProgramUpdate(outbox, edit, at(0), vi.fn());
    await enqueueProgramUpdate(outbox, { ...edit, programId: "other" }, at(0), vi.fn());
    await enqueueProgramUpdate(outbox, { ...edit, athleteId: "second" }, at(0), vi.fn());
    expect(outbox.rows.size).toBe(3);
  });

  it("joins the window another request opened first instead of failing (the create races and loses)", async () => {
    const outbox = memoryOutbox();
    const real = outbox.newest.bind(outbox);
    let calls = 0;
    outbox.newest = async (...args) => {
      // The first read sees nothing; by the create, a sibling request has written the row.
      if (calls++ === 0) {
        await outbox.create({ kind: "program_updated", recipientId: ATHLETE, subjectId: "prog", refId: null, seq: 1, dueAt: at(5) });
        return null;
      }
      return real(...args);
    };
    await enqueueProgramUpdate(outbox, edit, at(0), vi.fn());
    expect(outbox.rows.size).toBe(1);
    expect([...outbox.rows.values()][0].dueAt).toEqual(at(15));
  });

  it("never throws, and logs without an address", async () => {
    const outbox = memoryOutbox();
    outbox.failWith = new Error("table not found");
    const log = vi.fn();
    await expect(enqueueProgramUpdate(outbox, edit, T0, log)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).not.toMatch(/@/);
  });
});
