import type { BuiltForSend, ContentPort, Facts, OutboxRow, Skip } from "../flusher";
import { b2Rule, type Cleared, type ThreadVariant } from "../consent-policy";
import type { PrefKind } from "../prefs";
import { sessionStats } from "../session-input";
import { competitionLiftOf, weeklySummaryInput, type WeeklyExerciseInfo, type WeeklySessionRow, type WeeklySetRow } from "../weekly-input";
import { SITE_URL } from "@/lib/marketing/config";
import { findTemplate } from "@/lib/marketing/email/registry";
import type { EmailContext } from "@/lib/marketing/email/kit/types";
import { cardioColumns } from "@/lib/logging/cardio";
import { formatLoad } from "@/lib/marketing/email/templates/weekly-summary";
import { COMMENT_MAX } from "@/lib/marketing/email/templates/coach-commented";
import { MAX_CLIPS } from "@/lib/marketing/email/templates/clips-ready";
import { flag, listAll, num, str, when, type ContentReader, type Row } from "./reader";

/**
 * The real content port (PR 4; design A1, B2, D1, D2, G1, docs/email-notifications.md).
 *
 * At SEND time, for one outbox row, this resolves the facts the email states
 * from the live rows (names, a program, a session's sets, a comment's text),
 * the recipient's address from the admin Users API, and calls the kit template.
 * Nothing about the email is stored: an outbox row carries ids and instants,
 * so a name changed or a comment deleted after the enqueue is what the email
 * says, or the email is not sent.
 *
 * Two calls per row, in this order, over one shared plan:
 *   facts(row)  what the engine needs to decide, WITHOUT an address and WITHOUT
 *               comment text: who is governed by which switch, which B2 rule,
 *               whose consent. Skips here: link revoked (`unlinked`), nothing
 *               left to say (`empty`), a comment deleted (`no-content`).
 *   build(row)  after B2 cleared it: the address (`no-address` when none), the
 *               text, the rendered email.
 *
 * The port logs nothing. It holds no address beyond the one build call, and the
 * per-run memo keeps rows (names, exercises), never an address.
 *
 * ROW CONVENTIONS (what the producers write; docs/email-notifications.md):
 *   access_redeemed  recipient coach, ref athlete
 *   welcome          recipient athlete, ref coach (null for a code that links nobody)
 *   program_updated  recipient athlete, subject program, ref week (null: a block), `since` set only on a publish
 *   workout_completed recipient coach, subject session
 *   clips_ready      recipient coach, subject session
 *   weekly_summary   recipient athlete, subject the London Monday as YYYY-MM-DD
 *   thread           recipient the other party, subject the set, the window is (since, cutoff]
 *                    (a batch window: the clips uploaded in (since, cutoff], by file creation time)
 */

export const DEFAULT_CONTEXT: EmailContext = { assetDir: `${SITE_URL}/email`, appUrl: SITE_URL };

/** How much history one email reads before it stops claiming records. */
const SET_HISTORY_MAX = 5000;
const SESSION_MAX = 2000;
/** The comments of one thread read for one email. The template shows three and counts the rest. */
const THREAD_MAX = 200;
const NAME_MAX = 60;
/** The quiet period the producers wait before a window is due (docs/email-producers.md): a window opened at `dueAt` began this long before. */
const THREAD_WINDOW_FALLBACK_MS = 15 * 60_000;
const CLIP_WINDOW_FALLBACK_MS = 10 * 60_000;
/** The clip bucket the notify producer reads a clip's upload time from. */
const CLIP_BUCKET = "set_videos";

/** One line, no control characters, clipped. Escaping HTML is the kit's job; this keeps odd bytes and runaway length out. */
export const clean = (text: string | null | undefined, max: number): string => {
  const flat = (text ?? "").replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, Math.max(0, max - 1)).trimEnd()}\u2026`;
};

const skip = (reason: Skip["skip"]): Skip => ({ skip: reason });
const isSkip = (value: unknown): value is Skip => typeof value === "object" && value !== null && "skip" in value;

type Rendered = { template: string; data: unknown; unsubscribe: BuiltForSend["unsubscribe"]; cutoff?: Date };

interface Plan {
  facts: Facts;
  build(cleared: Cleared): Promise<Rendered | Skip>;
}

export interface ContentPortDeps {
  reader: ContentReader;
  now: () => Date;
  ctx?: EmailContext;
}

export function createContentPort(deps: ContentPortDeps): ContentPort {
  const { reader, now } = deps;
  const ctx = deps.ctx ?? DEFAULT_CONTEXT;

  // Per run, so a coach with twelve athletes is one profile read, not twelve. Rows only: never an address.
  const memo = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, load: () => Promise<T>): Promise<T> => {
    const have = memo.get(key);
    if (have) return have as Promise<T>;
    const made = load();
    memo.set(key, made);
    made.catch(() => memo.delete(key));
    return made;
  };
  const getRow = (table: string, id: string) => once(`${table}:${id}`, () => reader.getRow(table, id));

  const nameOf = (userId: string | null): Promise<string> =>
    userId === null
      ? Promise.resolve("")
      : once(`name:${userId}`, async () => {
          const rows = await reader.listRows("profiles", { user_id: userId }, { limit: 1 });
          return clean(str(rows[0], "display_name"), NAME_MAX);
        });

  const linked = (coachId: string, athleteId: string): Promise<boolean> =>
    once(`link:${coachId}:${athleteId}`, async () => {
      const rows = await reader.listRows("coach_athlete_links", { coach_id: coachId, athlete_id: athleteId, status: "active" }, { limit: 1 });
      return rows.length > 0;
    });

  const exerciseOf = (exerciseId: string): Promise<Row | null> => getRow("exercises", exerciseId);

  const setLabel = (set: Row): string => `Set ${(num(set, "set_index") ?? 0) + 1}, ${formatLoad(num(set, "load_kg") ?? 0)} x ${num(set, "reps") ?? 0}`;

  const setRowOf = (row: Row): WeeklySetRow | null => {
    const sessionId = str(row, "session_id");
    const exerciseId = str(row, "exercise_id");
    const loggedAt = when(row, "logged_at");
    if (!sessionId || !exerciseId || !loggedAt) return null;
    return {
      clientSetId: str(row, "client_set_id") ?? str(row, "$id") ?? "",
      sessionId,
      exerciseId,
      loadKg: num(row, "load_kg") ?? 0,
      reps: num(row, "reps") ?? 0,
      rpe: num(row, "rpe"),
      isWarmup: flag(row, "is_warmup"),
      failed: flag(row, "failed"),
      e1rmKg: num(row, "e1rm_kg"),
      loggedAt,
      ...cardioColumns(row),
    };
  };

  /** The athlete's sets, oldest first, and whether the whole history was read. */
  const athleteSets = (athleteId: string) =>
    once(`sets:${athleteId}`, async () => {
      const { rows, complete } = await listAll(reader, "sets", { athlete_id: athleteId }, { max: SET_HISTORY_MAX, orderAsc: "logged_at" });
      return { sets: rows.map(setRowOf).filter((s): s is WeeklySetRow => s !== null), complete };
    });

  const exerciseNames = async (ids: Iterable<string>): Promise<Map<string, string>> => {
    const names = new Map<string, string>();
    for (const id of new Set(ids)) names.set(id, clean(str(await exerciseOf(id), "name"), NAME_MAX) || "Exercise");
    return names;
  };

  const address = async (userId: string) => reader.userEmail(userId);

  // ---- 1a: a coach, an athlete has joined --------------------------------------------------------

  async function accessRedeemed(row: OutboxRow): Promise<Plan | Skip> {
    const athleteId = row.refId;
    if (athleteId === null) return skip("empty");
    if (!(await linked(row.recipientId, athleteId))) return skip("unlinked");
    return {
      facts: { prefKind: "access_redeemed", b2: "always", consentAthleteId: null },
      async build() {
        const link = (await reader.listRows("coach_athlete_links", { coach_id: row.recipientId, athlete_id: athleteId, status: "active" }, { limit: 1 }))[0];
        const joinedAt = (when(link, "linked_at") ?? row.dueAt).toISOString();
        return { template: "coach-athlete-joined", data: { athleteName: await nameOf(athleteId), joinedAt }, unsubscribe: "access_redeemed" };
      },
    };
  }

  // ---- 1b: an athlete, the thank-you -------------------------------------------------------------

  async function welcome(row: OutboxRow): Promise<Plan | Skip> {
    const coachId = row.refId;
    const visible = coachId !== null && (await linked(coachId, row.recipientId));
    return {
      facts: { prefKind: null, b2: "always", consentAthleteId: null },
      async build() {
        return {
          template: "athlete-welcome",
          data: {
            athleteName: await nameOf(row.recipientId),
            coachName: visible ? ((await nameOf(coachId)) || null) : null,
            linkStatus: visible ? "linked" : null,
          },
          // The privacy page promises every email an unsubscribe link: this one switches everything off.
          unsubscribe: "all",
        };
      },
    };
  }

  // ---- 2: an athlete, the program changed -------------------------------------------------------

  const WEEKDAY = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "long" });
  const londonDate = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(d);
  const dayName = (iso: string): string | null => {
    const date = new Date(`${iso}T12:00:00Z`);
    return Number.isNaN(date.getTime()) ? null : WEEKDAY.format(date);
  };

  async function programUpdated(row: OutboxRow): Promise<Plan | Skip> {
    const program = await getRow("programs", row.subjectId);
    if (!program || str(program, "athlete_id") !== row.recipientId || str(program, "status") !== "published") return skip("empty");
    const coachId = str(program, "coach_id");
    if (coachId === null) return skip("empty");
    if (!(await linked(coachId, row.recipientId))) return skip("unlinked");

    let week: Row | null;
    if (row.refId !== null) {
      week = await getRow("program_weeks", row.refId);
    } else {
      // A whole block went out: say it about the first week an athlete will see.
      const published = await listAll(reader, "program_weeks", { program_id: row.subjectId, status: "published" }, { max: 60, orderAsc: "position" });
      week = published.rows[0] ?? null;
    }
    if (!week || str(week, "program_id") !== row.subjectId || str(week, "status") !== "published") return skip("empty");
    const weekRow: Row = week;

    return {
      facts: { prefKind: "program_updated", b2: "always", consentAthleteId: null },
      async build() {
        const days = (await listAll(reader, "program_days", { week_id: str(weekRow, "$id") ?? "" }, { max: 14, orderAsc: "position" })).rows;
        const dated = days.map((d) => str(d, "scheduled_on")).filter((d): d is string => d !== null && /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
        if (days.length === 0) return skip("empty");
        const firstDay = dated[0] ?? "";
        const names = dated.map(dayName).filter((n): n is string => n !== null);
        const change = row.refId === null ? "block-published" : row.since !== null ? "week-published" : "week-edited";
        return {
          template: "program-updated",
          data: {
            coachName: await nameOf(coachId),
            athleteName: await nameOf(row.recipientId),
            programName: clean(str(program, "name"), 80),
            change,
            weekNumber: (num(weekRow, "position") ?? 0) + 1,
            trainingDays: days.length,
            firstDay,
            startsToday: firstDay !== "" && firstDay === londonDate(now()),
            dayNames: names,
          },
          unsubscribe: "program_updated",
        };
      },
    };
  }

  // ---- 3 and 5: a coach, a session --------------------------------------------------------------

  /** The session, its athlete, and whether the coach may still see them. */
  async function sessionOf(row: OutboxRow): Promise<{ session: Row; athleteId: string } | Skip> {
    const session = await getRow("sessions", row.subjectId);
    const athleteId = str(session, "athlete_id");
    if (!session || athleteId === null) return skip("empty");
    if (!(await linked(row.recipientId, athleteId))) return skip("unlinked");
    return { session, athleteId };
  }

  async function workoutCompleted(row: OutboxRow): Promise<Plan | Skip> {
    const found = await sessionOf(row);
    if (isSkip(found)) return found;
    const { session, athleteId } = found;
    const finishedAt = when(session, "finished_at");
    const startedAt = when(session, "started_at");
    if (!finishedAt || !startedAt) return skip("empty");
    return {
      facts: { prefKind: "workout_completed", b2: b2Rule("workout_completed"), consentAthleteId: athleteId },
      async build(cleared) {
        const history = await athleteSets(athleteId);
        const mine = history.sets.filter((s) => s.sessionId === row.subjectId);
        if (mine.length === 0) return skip("empty");
        const sessions = (await reader.listRows("sessions", { athlete_id: athleteId }, { limit: 200, orderAsc: "started_at" })).filter((s) => str(s, "$id") !== row.subjectId);
        const firstSession = !sessions.some((s) => when(s, "finished_at") !== null && (when(s, "started_at")?.getTime() ?? Infinity) < startedAt.getTime());
        const stats = sessionStats({
          sessionId: row.subjectId,
          startedAt,
          finishedAt,
          sets: history.sets,
          historyComplete: history.complete,
          exerciseNames: await exerciseNames(history.sets.filter((s) => s.sessionId === row.subjectId).map((s) => s.exerciseId)),
          firstSession,
        });
        let clipCount: number | null = null;
        if (cleared.clips) {
          const clips = (await listAll(reader, "sets", { session_id: row.subjectId }, { max: 500, orderAsc: "set_index" })).rows.filter((s) => str(s, "video_file_id") !== null).length;
          clipCount = clips > 0 ? clips : null;
        }
        return {
          template: "workout-completed",
          data: {
            athleteName: await nameOf(athleteId),
            athleteId,
            finishedAt: finishedAt.toISOString(),
            durationMin: stats.durationMin,
            setCount: stats.setCount,
            tonnageKg: stats.tonnageKg,
            prs: stats.prs,
            clipCount,
            firstSession: stats.firstSession,
          },
          unsubscribe: "workout_completed",
        };
      },
    };
  }

  /** The clips on a session that uploaded inside the window `(lo, hi]`, in set order. */
  async function clipsIn(sessionId: string, lo: Date, hi: Date): Promise<Row[]> {
    const sets = (await listAll(reader, "sets", { session_id: sessionId }, { max: 500, orderAsc: "set_index" })).rows.filter((s) => str(s, "video_file_id") !== null);
    const inside: Row[] = [];
    for (const set of sets) {
      // The producer places a clip by its file's creation time (the upload finishing), else by the set's last change.
      const uploaded = (await reader.fileCreatedAt(CLIP_BUCKET, str(set, "video_file_id") as string)) ?? when(set, "$updatedAt") ?? when(set, "$createdAt");
      if (uploaded !== null && uploaded.getTime() > lo.getTime() && uploaded.getTime() <= hi.getTime()) inside.push(set);
    }
    return inside;
  }

  async function clipsReady(row: OutboxRow): Promise<Plan | Skip> {
    const found = await sessionOf(row);
    if (isSkip(found)) return found;
    const { session, athleteId } = found;
    return {
      facts: { prefKind: "clips_ready", b2: b2Rule("clips_ready"), consentAthleteId: athleteId },
      async build() {
        // A batch window, read as (since, cutoff] like a thread (docs/email-producers.md). Clips after the cutoff are the next window's.
        const hi = row.cutoff ?? now();
        const lo = row.since ?? new Date(row.dueAt.getTime() - CLIP_WINDOW_FALLBACK_MS);
        const sets = await clipsIn(row.subjectId, lo, hi);
        if (sets.length === 0) return skip("empty");
        const shown = sets.slice(0, MAX_CLIPS);
        const clips = [];
        for (const set of shown) {
          const exerciseId = str(set, "exercise_id");
          clips.push({
            setId: str(set, "$id") ?? "",
            exercise: exerciseId ? clean(str(await exerciseOf(exerciseId), "name"), NAME_MAX) || "Exercise" : "Exercise",
            setLabel: setLabel(set),
          });
        }
        const at = when(session, "finished_at") ?? when(session, "started_at") ?? row.dueAt;
        return {
          template: "clips-ready",
          data: { athleteName: await nameOf(athleteId), athleteId, finishedAt: at.toISOString(), clipCount: sets.length, clips },
          unsubscribe: "clips_ready",
          cutoff: hi,
        };
      },
    };
  }

  // ---- 4: an athlete, the week -------------------------------------------------------------------

  async function weeklySummary(row: OutboxRow): Promise<Plan | Skip> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(row.subjectId)) return skip("empty");
    const weekOf = new Date(`${row.subjectId}T12:00:00Z`);
    if (Number.isNaN(weekOf.getTime())) return skip("empty");
    return {
      facts: { prefKind: "weekly_summary", b2: "always", consentAthleteId: null },
      async build() {
        const history = await athleteSets(row.recipientId);
        const sessionRows = (await listAll(reader, "sessions", { athlete_id: row.recipientId }, { max: SESSION_MAX, orderAsc: "started_at" })).rows;
        const sessions: WeeklySessionRow[] = sessionRows.flatMap((s) => {
          const id = str(s, "$id");
          const startedAt = when(s, "started_at");
          return id && startedAt ? [{ id, startedAt, finished: when(s, "finished_at") !== null }] : [];
        });
        const exercises = new Map<string, WeeklyExerciseInfo>();
        for (const id of new Set(history.sets.map((s) => s.exerciseId))) {
          const ex = await exerciseOf(id);
          exercises.set(id, {
            name: clean(str(ex, "name"), NAME_MAX) || "Exercise",
            lift: competitionLiftOf({ normalisedName: str(ex, "normalised_name") ?? "", isGlobal: flag(ex, "is_global") }),
          });
        }
        const data = weeklySummaryInput({
          athleteName: await nameOf(row.recipientId),
          weekOf,
          sessions,
          sets: history.sets,
          historyComplete: history.complete,
          exercises,
          // [Unverified] Nothing defines "planned" or "next" yet (the template says so): null shows neither line.
          sessionsPlanned: null,
          next: null,
        });
        if (data === null) return skip("empty");
        return { template: "weekly-summary", data, unsubscribe: "weekly_summary" };
      },
    };
  }

  // ---- 6, 7a, 7b: a clip thread ------------------------------------------------------------------

  async function thread(row: OutboxRow): Promise<Plan | Skip> {
    const set = await getRow("sets", row.subjectId);
    const athleteId = str(set, "athlete_id");
    if (!set || athleteId === null) return skip("no-content");

    const hi = row.cutoff ?? now();
    const lo = row.since ?? new Date(row.dueAt.getTime() - THREAD_WINDOW_FALLBACK_MS);
    const all = (await listAll(reader, "set_comments", { set_id: row.subjectId }, { max: THREAD_MAX, orderAsc: "created_at" })).rows.filter((c) => {
      const at = when(c, "created_at");
      // (since, cutoff]: exclusive below, as the producer writes it (its opener sits one millisecond after `since`).
      return at !== null && at.getTime() > lo.getTime() && at.getTime() <= hi.getTime();
    });

    const toAthlete = row.recipientId === athleteId;
    // The comments the recipient should hear about: the other party's. A coach hears the athlete; an athlete hears a coach.
    const theirs = all.filter((c) => (toAthlete ? str(c, "author_id") !== athleteId : str(c, "author_id") === athleteId));
    if (theirs.length === 0) {
      // Comments in the window, all the recipient's own: nothing for them. None at all: they were deleted.
      return skip(all.some((c) => str(c, "author_id") === row.recipientId) ? "empty" : "no-content");
    }

    const variant: ThreadVariant = toAthlete ? (theirs.some((c) => str(c, "parent_id") === null) ? "comment" : "coach-reply") : "athlete-reply";
    const coachId = toAthlete ? str(theirs[0], "author_id") : row.recipientId;
    if (coachId === null) return skip("no-content");
    if (!(await linked(coachId, athleteId))) return skip("unlinked");
    const prefKind: PrefKind = variant === "comment" ? "comment" : "thread_reply";

    return {
      facts: { prefKind, b2: b2Rule("thread", variant), consentAthleteId: athleteId },
      async build() {
        // The text is read only here, after B2: it is the athlete's health data on the athlete-reply path.
        const bodies = theirs.map((c) => clean(str(c, "body"), COMMENT_MAX)).filter((t) => t !== "");
        if (bodies.length === 0) return skip("no-content");
        const exerciseId = str(set, "exercise_id");
        const session = str(set, "session_id") ? await getRow("sessions", str(set, "session_id") as string) : null;
        const common = {
          exercise: exerciseId ? clean(str(await exerciseOf(exerciseId), "name"), NAME_MAX) || "Exercise" : "Exercise",
          setLabel: setLabel(set),
          sessionDate: (when(session, "started_at") ?? when(set, "logged_at") ?? row.dueAt).toISOString(),
          setId: row.subjectId,
        };
        if (variant === "athlete-reply") {
          return { template: "athlete-replied", data: { athleteName: await nameOf(athleteId), ...common, replies: bodies }, unsubscribe: "thread_reply", cutoff: hi };
        }
        return {
          template: "coach-commented",
          data: { coachName: await nameOf(coachId), ...common, comments: bodies, kind: variant === "comment" ? "comment" : "reply" },
          unsubscribe: variant === "comment" ? "comment" : "thread_reply",
          cutoff: hi,
        };
      },
    };
  }

  // ---- the port ----------------------------------------------------------------------------------

  const plans = new Map<string, Promise<Plan | Skip>>();
  const planOf = (row: OutboxRow): Promise<Plan | Skip> => {
    const key = `${row.id}:${row.attempts}`;
    const have = plans.get(key);
    if (have) return have;
    const made = ((): Promise<Plan | Skip> => {
      switch (row.kind) {
        case "access_redeemed":
          return accessRedeemed(row);
        case "welcome":
          return welcome(row);
        case "program_updated":
          return programUpdated(row);
        case "workout_completed":
          return workoutCompleted(row);
        case "clips_ready":
          return clipsReady(row);
        case "weekly_summary":
          return weeklySummary(row);
        case "thread":
          return thread(row);
      }
    })();
    plans.set(key, made);
    made.catch(() => plans.delete(key));
    return made;
  };

  return {
    async facts(row) {
      const plan = await planOf(row);
      return isSkip(plan) ? plan : plan.facts;
    },
    async build(row, cleared) {
      const plan = await planOf(row);
      if (isSkip(plan)) return plan;
      const made = await plan.build(cleared);
      if (isSkip(made)) return made;
      const template = findTemplate(made.template);
      if (!template) throw new Error(`email content: no template ${made.template}`);
      // The address is resolved last, so a row that skips for any other reason never asks for it.
      const to = await address(row.recipientId);
      if (to === null) return skip("no-address");
      const rendered = template.render(made.data, ctx);
      return { to, subject: rendered.subject, html: rendered.html, text: rendered.text, unsubscribe: made.unsubscribe, ...(made.cutoff ? { cutoff: made.cutoff } : {}) };
    },
  };
}
