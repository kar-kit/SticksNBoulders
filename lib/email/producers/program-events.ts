import { Query } from "node-appwrite";
import type { ProgramTables } from "@/appwrite/documents/program-admin";
import {
  parseDay,
  parsePrescriptionRow,
  parseProgram,
  parseRows,
  parseWeek,
  type ProgramOp,
} from "@/lib/programming/program";
import type { EmailOutbox, Log } from "./ports";

/**
 * Email 2, "Program updated", to the athlete (design A1 row 2, D5): which
 * program writes are worth an email, and how a burst of them becomes one.
 *
 * The athlete sees a day on Today only when its program AND its week are both
 * published (docs/programs.md, "Shape of the data"). So an email follows what
 * the athlete can now see differently:
 *
 *   publish   publishProgram, publishWeek, updateWeek {status: "published"},
 *             updateProgram {status: "published"}, when that really changes
 *             what is published. A publish whose program stays a draft is not
 *             one: the week is still invisible.
 *   edit      a content write (a day, a line, an order, a removal) to a week
 *             that is published, in a program that is published.
 *   nothing   a draft program or draft week, a template, a program the coach
 *             writes for themselves, unpublishing (the athlete is not told a
 *             week went away), and writes that change no week's content:
 *             copies and duplicates land as drafts, blocks and the program's
 *             own name and notes are not on a training day.
 *
 * The write is judged on the state BEFORE it ran (a removed day is gone
 * afterwards, and "was it already published" cannot be read once it is), so the
 * route reads `readProgramFacts` first, runs the op, and classifies only when
 * the op came back `ok`.
 *
 * What is stored is ids only, and the wording is decided at flush time from
 * them. `ref_id` says which wording (`programChangeOf`):
 *
 *   null              the coach edited a published week
 *   the program id    the whole program was published
 *   a week id         that week was published
 */

export interface ProgramFacts {
  programId: string;
  coachId: string;
  athleteId: string | null;
  programStatus: "draft" | "published" | "archived";
  /** The week the op writes to, when it writes to one. */
  weekId: string | null;
  weekStatus: "draft" | "published" | null;
  /** Every week of the program is published (publishProgram's no-op test). */
  allWeeksPublished: boolean;
}

export type ProgramEmailChange =
  | { kind: "publish"; programId: string; athleteId: string; weekId: string | null }
  | { kind: "edit"; programId: string; athleteId: string };

export type ProgramEmailSkip =
  | "no-facts"
  | "template"
  | "self-coached"
  | "draft-program"
  | "draft-week"
  | "unpublish"
  | "nothing-changed"
  | "not-athlete-visible";

export type ProgramEmailDecision = { send: ProgramEmailChange } | { skip: ProgramEmailSkip };

/** How long the window stays open after the latest qualifying write. */
export const PROGRAM_EMAIL_DEBOUNCE_MS = 15 * 60_000;

const skip = (reason: ProgramEmailSkip): ProgramEmailDecision => ({ skip: reason });

/** Ops that write the content of one week (a day, a line, the week's order of days or lines, the week itself). */
const WEEK_CONTENT_OPS = new Set<ProgramOp["op"]>([
  "addDay",
  "updateDay",
  "removeDay",
  "addPrescription",
  "updatePrescription",
  "removePrescription",
  "removeWeek",
  "copyDay",
]);

/**
 * Whether a write is worth an email. Pure. `facts` is the state before the
 * write, or null when it could not be read (then no email: a missed email is
 * better than a wrong one).
 */
export function classifyProgramOp(op: ProgramOp, facts: ProgramFacts | null, callerId: string): ProgramEmailDecision {
  if (facts === null) return skip("no-facts");
  if (facts.athleteId === null) return skip("template");
  if (facts.athleteId === callerId || facts.athleteId === facts.coachId) return skip("self-coached");
  const athleteId = facts.athleteId;
  const programPublished = facts.programStatus === "published";
  const weekPublished = facts.weekStatus === "published";

  const publish = (weekId: string | null): ProgramEmailDecision => ({
    send: { kind: "publish", programId: facts.programId, athleteId, weekId },
  });
  const edit = (): ProgramEmailDecision => {
    if (!programPublished) return skip("draft-program");
    if (!weekPublished) return skip("draft-week");
    return { send: { kind: "edit", programId: facts.programId, athleteId } };
  };

  switch (op.op) {
    case "publishProgram":
      return programPublished && facts.allWeeksPublished ? skip("nothing-changed") : publish(null);
    case "publishWeek":
      return weekPublished && programPublished ? skip("nothing-changed") : publish(facts.weekId);
    case "updateProgram":
      if (op.status === "published") return programPublished ? skip("nothing-changed") : publish(null);
      return skip("not-athlete-visible");
    case "updateWeek":
      if (op.status === "draft") return skip("unpublish");
      if (op.status === "published") {
        if (weekPublished) return skip("nothing-changed");
        return programPublished ? publish(facts.weekId) : skip("draft-program");
      }
      return edit(); // a label or note on the week
    case "reorder":
      // Days within a week and lines within a day are what an athlete sees in order.
      return op.level === "days" || op.level === "prescriptions" ? edit() : skip("not-athlete-visible");
    default:
      return WEEK_CONTENT_OPS.has(op.op) ? edit() : skip("not-athlete-visible");
  }
}

/* -------------------------------------------------------------------------
 * Reading the facts
 * ---------------------------------------------------------------------- */

const PAGE = 100;
const MAX_PAGES = 5;

async function oneRow(tables: ProgramTables, databaseId: string, tableId: string, rowId: string) {
  return tables.getRow({ databaseId, tableId, rowId }).catch(() => null);
}

/** The program and week an op is about, before it runs. Null when the op has no athlete-visible target or a row is missing. Never throws. */
export async function readProgramFacts(tables: ProgramTables, databaseId: string, op: ProgramOp): Promise<ProgramFacts | null> {
  try {
    let programId: string | null = null;
    let weekId: string | null = null;

    switch (op.op) {
      case "publishProgram":
      case "updateProgram":
        programId = op.programId;
        break;
      case "publishWeek":
      case "updateWeek":
      case "removeWeek":
        weekId = op.weekId;
        break;
      case "addDay":
        weekId = op.weekId;
        break;
      case "copyDay":
        weekId = op.toWeekId; // what lands is on the destination week
        break;
      case "updateDay":
      case "removeDay":
      case "addPrescription": {
        const day = parseDay(await oneRow(tables, databaseId, "program_days", op.dayId));
        if (!day) return null;
        weekId = day.weekId;
        break;
      }
      case "updatePrescription":
      case "removePrescription": {
        const line = parsePrescriptionRow(await oneRow(tables, databaseId, "prescriptions", op.prescriptionId));
        if (!line) return null;
        weekId = line.weekId;
        break;
      }
      case "reorder": {
        if (op.level === "days") weekId = op.parentId;
        else if (op.level === "prescriptions") {
          const day = parseDay(await oneRow(tables, databaseId, "program_days", op.parentId));
          if (!day) return null;
          weekId = day.weekId;
        } else return null;
        break;
      }
      default:
        return null; // creates, copies, duplicates, blocks, exercises: nothing the athlete sees change
    }

    let weekStatus: ProgramFacts["weekStatus"] = null;
    if (weekId !== null) {
      const week = parseWeek(await oneRow(tables, databaseId, "program_weeks", weekId));
      if (!week) return null;
      programId = week.programId;
      weekStatus = week.status;
    }
    if (programId === null) return null;

    const program = parseProgram(await oneRow(tables, databaseId, "programs", programId));
    if (!program) return null;

    let allWeeksPublished = true;
    if (op.op === "publishProgram") {
      let cursor: string | null = null;
      for (let page = 0; page < MAX_PAGES; page++) {
        const queries = [Query.equal("program_id", programId), Query.orderAsc("$id"), Query.limit(PAGE)];
        if (cursor) queries.push(Query.cursorAfter(cursor));
        const { rows } = await tables.listRows({ databaseId, tableId: "program_weeks", queries });
        if (parseRows(rows, parseWeek).some((w) => w.status !== "published")) {
          allWeeksPublished = false;
          break;
        }
        if (rows.length < PAGE) break;
        cursor = String(rows[rows.length - 1].$id);
      }
    }

    return {
      programId: program.id,
      coachId: program.coachId,
      athleteId: program.athleteId,
      programStatus: program.status,
      weekId,
      weekStatus,
      allWeeksPublished,
    };
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------
 * Queuing
 * ---------------------------------------------------------------------- */

/** What the flusher reads back from `ref_id`: how to word the email. */
export function programChangeOf(row: { subjectId: string; refId?: string | null }): "block-published" | "week-published" | "week-edited" {
  if (row.refId == null) return "week-edited";
  return row.refId === row.subjectId ? "block-published" : "week-published";
}

/** The stronger of two wordings: a whole program published beats a week, a week beats an edit. */
function mergeRef(existing: string | null, incoming: string | undefined, programId: string): string | null {
  if (incoming === undefined) return existing; // an edit changes no wording
  if (existing === programId) return existing;
  return incoming; // block beats week beats edit; a later week replaces an earlier one
}

/**
 * Opens the 15-minute window for (program, athlete), or moves it on.
 *
 * No row, or the newest one already claimed or sent: a new row, `seq + 1`, due
 * in 15 minutes. A pending row: its `due_at` moves to 15 minutes from now (the
 * email goes out once the coach has stopped for a quarter of an hour) and its
 * wording is raised if this write is a stronger change.
 *
 * Never throws: a program write has already succeeded.
 */
export async function enqueueProgramUpdate(outbox: EmailOutbox, change: ProgramEmailChange, now: Date, log: Log): Promise<void> {
  const dueAt = new Date(now.getTime() + PROGRAM_EMAIL_DEBOUNCE_MS);
  const incomingRef: string | undefined = change.kind === "edit" ? undefined : (change.weekId ?? change.programId);
  const key = ["program_updated", change.programId, change.athleteId] as const;

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const newest = await outbox.newest(...key);
      if (newest === null || newest.status !== "pending") {
        const result = await outbox.create({
          kind: "program_updated",
          recipientId: change.athleteId,
          subjectId: change.programId,
          refId: incomingRef ?? null,
          seq: (newest?.seq ?? 0) + 1,
          dueAt,
        });
        if (result === "created") return;
        continue; // another write opened the window first: join it
      }
      await outbox.reschedule(newest.id, { dueAt, refId: mergeRef(newest.refId ?? null, incomingRef, change.programId) });
      return;
    }
  } catch (error) {
    log(`[program] could not queue the program-updated email for ${change.athleteId}`, error);
  }
}
