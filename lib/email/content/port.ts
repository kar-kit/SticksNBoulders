import type { BuiltForSend, ContentPort, Facts, OutboxRow, Skip } from "../flusher";
import { b2Rule, type Cleared, type ThreadVariant } from "../consent-policy";
import { authenticRows, isAuthentic } from "@/appwrite/documents/provenance";
import type { PrefKind } from "../prefs";
import { sessionStats } from "../session-input";
import type { WeeklySetRow } from "../weekly-input";
import { programChangeOf } from "../producers/program-events";
import { buildWeeklySummary } from "../weekly/source";
import type { WeeklySource } from "../weekly/source";
import { parseMonday, weekRunOf, weeklyRowIsLate } from "../weekly/week";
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
 * ROW CONVENTIONS (what the producers write: docs/email-producers.md for 3, 5, 6, 7;
 * docs/email-notifications.md, "What the content port consumes", for 1, 2, 4):
 *   access_redeemed  recipient coach, subject the code's hash, ref the athlete who joined
 *   welcome          recipient athlete, subject the code's hash, ref the coach the email may name (or null)
 *   program_updated  recipient athlete, subject program, ref the wording (null edit, program id block, week id that week)
 *   workout_completed recipient coach, subject session
 *   clips_ready      recipient coach, subject session
 *   weekly_summary   recipient athlete, subject the London Monday as YYYY-MM-DD
 *   thread           recipient the other party, subject the set, the window is (since, cutoff]
 *                    (a batch window: the clips uploaded in (since, cutoff], by file creation time)
 */

export const DEFAULT_CONTEXT: EmailContext = { assetDir: `${SITE_URL}/email`, appUrl: SITE_URL };

/** How much history one email reads before it stops claiming records. */
const SET_HISTORY_MAX = 5000;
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

type Rendered = { template: string; data: unknown; unsubscribe: BuiltForSend["unsubscribe"] };

interface Plan {
  facts: Facts;
  build(cleared: Cleared, cutoff?: Date): Promise<Rendered | Skip>;
}

export interface ContentPortDeps {
  reader: ContentReader;
  /** The weekly summary's own read-only source (`appwriteWeeklySource`): W27's `buildWeeklySummary` builds the email from it. */
  weekly: WeeklySource;
  now: () => Date;
  ctx?: EmailContext;
}

export function createContentPort(deps: ContentPortDeps): ContentPort {
  const { reader, weekly, now } = deps;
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
  /**
   * A row written by whoever its owner fields say, or null (`isAuthentic`, as every other admin-key reader does). The user-writable
   * tables are the ones a stranger can forge a row in: a session or set with a victim's athlete_id, a comment with a coach's author_id.
   */
  const authRow = async (table: string, id: string): Promise<Row | null> => {
    const row = await getRow(table, id);
    return row && isAuthentic(table, row) ? row : null;
  };

  const nameOf = (userId: string | null): Promise<string> =>
    userId === null
      ? Promise.resolve("")
      : once(`name:${userId}`, async () => {
          const rows = authenticRows("profiles", await reader.listRows("profiles", { user_id: userId }, { limit: 5 }));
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
      return { sets: authenticRows("sets", rows).map(setRowOf).filter((s): s is WeeklySetRow => s !== null), complete };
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

    // The producer's `ref_id` is the wording (program-events.ts): null an edit of a published week, the program's own id a
    // published program, a week id that week published.
    const change = programChangeOf({ subjectId: row.subjectId, refId: row.refId });
    let week: Row | null = null;
    if (change === "week-published") {
      week = await getRow("program_weeks", row.refId as string);
      if (!week || str(week, "program_id") !== row.subjectId || str(week, "status") !== "published") return skip("empty");
    } else if (change === "block-published") {
      // The first week an athlete will see.
      week = (await listAll(reader, "program_weeks", { program_id: row.subjectId, status: "published" }, { max: 60, orderAsc: "position" })).rows[0] ?? null;
      if (!week) return skip("empty");
    }
    const weekRow = week;

    return {
      facts: { prefKind: "program_updated", b2: "always", consentAthleteId: null },
      async build() {
        let weekData = { weekNumber: 0, trainingDays: -1, firstDay: "", startsToday: false, dayNames: [] as string[] };
        if (weekRow) {
          const days = (await listAll(reader, "program_days", { week_id: str(weekRow, "$id") ?? "" }, { max: 14, orderAsc: "position" })).rows;
          if (days.length === 0) return skip("empty");
          const dated = days.map((d) => str(d, "scheduled_on")).filter((d): d is string => d !== null && /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
          const firstDay = dated[0] ?? "";
          weekData = {
            weekNumber: (num(weekRow, "position") ?? 0) + 1,
            trainingDays: days.length,
            firstDay,
            startsToday: firstDay !== "" && firstDay === londonDate(now()),
            dayNames: dated.map(dayName).filter((n): n is string => n !== null),
          };
        }
        // An edit says which week only when the row can: it records none, so the email names none (the template reads that as "your week").
        return {
          template: "program-updated",
          data: {
            coachName: await nameOf(coachId),
            athleteName: await nameOf(row.recipientId),
            programName: clean(str(program, "name"), 80),
            change,
            ...weekData,
          },
          unsubscribe: "program_updated",
        };
      },
    };
  }

  // ---- 3 and 5: a coach, a session --------------------------------------------------------------

  /** The session, its athlete, and whether the coach may still see them. */
  async function sessionOf(row: OutboxRow): Promise<{ session: Row; athleteId: string } | Skip> {
    const session = await authRow("sessions", row.subjectId);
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
        const sessions = authenticRows("sessions", await reader.listRows("sessions", { athlete_id: athleteId }, { limit: 200, orderAsc: "started_at" })).filter((s) => str(s, "$id") !== row.subjectId);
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
          const clips = authenticRows("sets", (await listAll(reader, "sets", { session_id: row.subjectId }, { max: 500, orderAsc: "set_index" })).rows).filter((s) => str(s, "video_file_id") !== null && str(s, "athlete_id") === athleteId).length;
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
  async function clipsIn(sessionId: string, athleteId: string, lo: Date, hi: Date): Promise<Row[]> {
    const sets = authenticRows("sets", (await listAll(reader, "sets", { session_id: sessionId }, { max: 500, orderAsc: "set_index" })).rows).filter(
      (s) => str(s, "video_file_id") !== null && str(s, "athlete_id") === athleteId,
    );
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
      facts: { prefKind: "clips_ready", b2: b2Rule("clips_ready"), consentAthleteId: athleteId, windowed: true },
      async build(_cleared, cutoff) {
        // A batch window, read as (since, cutoff] like a thread (docs/email-producers.md). Clips after the cutoff are the next window's.
        const hi = cutoff ?? row.cutoff ?? now();
        const lo = row.since ?? new Date(row.dueAt.getTime() - CLIP_WINDOW_FALLBACK_MS);
        const sets = await clipsIn(row.subjectId, athleteId, lo, hi);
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
        };
      },
    };
  }

  // ---- 4: an athlete, the week -------------------------------------------------------------------

  async function weeklySummary(row: OutboxRow): Promise<Plan | Skip> {
    const monday = parseMonday(row.subjectId);
    if (monday === null) return skip("empty");
    // The generator's own test: a Monday email never says "Sunday".
    if (weeklyRowIsLate(row.subjectId, now())) return skip("late");
    return {
      facts: { prefKind: "weekly_summary", b2: "always", consentAthleteId: null },
      async build() {
        // The figures, the records and "of N planned" are the weekly generator's (lib/email/weekly), rebuilt now from the rows.
        const data = await buildWeeklySummary(weekly, { userId: row.recipientId, displayName: await nameOf(row.recipientId) }, weekRunOf(monday));
        if (data === null) return skip("empty");
        return { template: "weekly-summary", data, unsubscribe: "weekly_summary" };
      },
    };
  }

  // ---- 6, 7a, 7b: a clip thread ------------------------------------------------------------------

  /** The coaches an athlete has an ACTIVE link to right now: the only people whose comments an athlete is emailed about. */
  const linkedCoaches = (athleteId: string): Promise<Set<string>> =>
    once(`coaches:${athleteId}`, async () => {
      const links = await reader.listRows("coach_athlete_links", { athlete_id: athleteId, status: "active" }, { limit: 25 });
      return new Set(links.filter((l) => str(l, "status") === "active" && str(l, "athlete_id") === athleteId).flatMap((l) => str(l, "coach_id") ?? []));
    });

  /** One linked coach: their name. Two or more in one window: nobody's, so no coach is credited with another's words (Mackey F8). */
  async function speakerName(comments: Row[]): Promise<string> {
    const authors = new Set(comments.map((c) => str(c, "author_id")));
    return authors.size === 1 ? nameOf([...authors][0]) : "";
  }

  async function thread(row: OutboxRow): Promise<Plan | Skip> {
    const set = await authRow("sets", row.subjectId);
    const athleteId = str(set, "athlete_id");
    if (!set || athleteId === null) return skip("no-content");

    const toAthlete = row.recipientId === athleteId;
    // Whose words may go in this email, and nobody else's. To the athlete: the coaches linked to them NOW (6 and 7b). To a coach: the
    // athlete (7a), and only for a coach who is linked. Any other signed-in user can write a comment on this set, and none of it is quoted.
    if (!toAthlete && !(await linked(row.recipientId, athleteId))) return skip("unlinked");
    const speakers = toAthlete ? await linkedCoaches(athleteId) : new Set([athleteId]);

    const lo = row.since ?? new Date(row.dueAt.getTime() - THREAD_WINDOW_FALLBACK_MS);
    // (since, cutoff]: exclusive below, as the producer writes it (its opener sits one millisecond after `since`).
    const inWindow = async (hi: Date) => {
      const rows = authenticRows("set_comments", (await listAll(reader, "set_comments", { set_id: row.subjectId }, { max: THREAD_MAX, orderAsc: "created_at" })).rows);
      return rows.filter((c) => {
        const at = when(c, "created_at");
        return at !== null && at.getTime() > lo.getTime() && at.getTime() <= hi.getTime() && str(c, "athlete_id") === athleteId;
      });
    };
    const theirsOf = (all: Row[]) => all.filter((c) => str(c, "author_id") !== row.recipientId && speakers.has(str(c, "author_id") ?? ""));

    const first = await inWindow(row.cutoff ?? now());
    const theirs = theirsOf(first);
    if (theirs.length === 0) {
      // Comments by people who may not speak here (a revoked coach, a stranger): not quoted, and no reason to withhold anyone's email;
      // when nothing else is left the row is `unlinked`. Only the recipient's own words: `empty`. Nothing at all: deleted.
      if (first.some((c) => str(c, "author_id") !== row.recipientId)) return skip("unlinked");
      return skip(first.length > 0 ? "empty" : "no-content");
    }

    const variant: ThreadVariant = toAthlete ? (theirs.some((c) => str(c, "parent_id") === null) ? "comment" : "coach-reply") : "athlete-reply";
    const prefKind: PrefKind = variant === "comment" ? "comment" : "thread_reply";
    // B2 (Mackey F2): an opening coach comment (6) degrades to a text-free body; a coach's reply (7b) is gated like 7a. A window that
    // holds both is held to the stricter rule, so a reply never rides out under the lighter one.
    const hasReply = theirs.some((c) => str(c, "parent_id") !== null);
    const b2Variant: ThreadVariant = variant === "athlete-reply" ? "athlete-reply" : hasReply ? "coach-reply" : "comment";

    return {
      facts: { prefKind, b2: b2Rule("thread", b2Variant), consentAthleteId: athleteId, windowed: true },
      async build(cleared, cutoff) {
        // The text is read only here, after B2: it is the athlete's health data on the athlete-reply path. Read up to the cutoff the
        // claim fixed, so a comment after it is the next window's.
        const kept = theirsOf(await inWindow(cutoff ?? row.cutoff ?? now()));
        const bodies = kept.map((c) => clean(str(c, "body"), COMMENT_MAX)).filter((t) => t !== "");
        if (bodies.length === 0) return skip("no-content");
        // A coach's words reach Resend and a mailbox only while the athlete's consent is held (or the gate is off). Otherwise the
        // text-free body: no text and no count. `cleared.clips` is that state for every rule; a gated email is only built when it is open.
        const textFree = variant !== "athlete-reply" && !cleared.clips;
        const exerciseId = str(set, "exercise_id");
        const sessionId = str(set, "session_id");
        const session = sessionId ? await authRow("sessions", sessionId) : null;
        const common = {
          exercise: exerciseId ? clean(str(await exerciseOf(exerciseId), "name"), NAME_MAX) || "Exercise" : "Exercise",
          setLabel: setLabel(set),
          sessionDate: (when(session, "started_at") ?? when(set, "logged_at") ?? row.dueAt).toISOString(),
          setId: row.subjectId,
        };
        if (variant === "athlete-reply") {
          return { template: "athlete-replied", data: { athleteName: await nameOf(athleteId), ...common, replies: bodies }, unsubscribe: "thread_reply" };
        }
        return {
          template: "coach-commented",
          data: { coachName: await speakerName(kept), ...common, comments: textFree ? [] : bodies, kind: variant === "comment" ? "comment" : "reply", ...(textFree ? { textFree: true } : {}) },
          unsubscribe: variant === "comment" ? "comment" : "thread_reply",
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
    async build(row, cleared, cutoff) {
      const plan = await planOf(row);
      if (isSkip(plan)) return plan;
      const made = await plan.build(cleared, cutoff);
      if (isSkip(made)) return made;
      const template = findTemplate(made.template);
      if (!template) throw new Error(`email content: no template ${made.template}`);
      // The address is resolved last, so a row that skips for any other reason never asks for it.
      const to = await address(row.recipientId);
      if (to === null) return skip("no-address");
      const rendered = template.render(made.data, ctx);
      return { to, subject: rendered.subject, html: rendered.html, text: rendered.text, unsubscribe: made.unsubscribe };
    },
  };
}
