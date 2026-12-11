// @vitest-environment node
import { describe, expect, it } from "vitest";
import { decide, type Cleared, type B2Rule, type ConsentState } from "../consent-policy";
import { ownerProof } from "@/appwrite/documents/provenance";
import { flushOnce, type BuiltForSend, type ContentPort, type Finish, type OutboxRow, type OutboxStore } from "../flusher";
import { OUTBOX_KINDS } from "../outbox";
import { UNSUBSCRIBE_TARGET } from "@/lib/marketing/email/kit/headers";
import { HOSTILE, visibleText } from "@/lib/marketing/email/kit/testing";
import { defaultEmailPrefs } from "../prefs";
import { createContentPort, clean } from "./port";
import { fixtureSession, fixtureSet, fixtureSource } from "../weekly/fixture-source";
import { fakeReader, type FakeReader } from "./test-kit";
import type { Row } from "./reader";

const NOW = new Date("2026-12-13T18:05:00.000Z");
const ADDR = { coach: "casey.coach@example.invalid", athlete: "alex.athlete@example.invalid" };

const cleared = (rule: B2Rule): Cleared => {
  const verdict = decide(rule, "held");
  if (verdict.action !== "send") throw new Error("fixture: expected a send");
  return verdict.cleared;
};

const row = (over: Partial<OutboxRow> & Pick<OutboxRow, "kind" | "recipientId" | "subjectId">): OutboxRow => ({
  id: `r-${over.kind}`,
  refId: null,
  seq: 1,
  status: "pending",
  dueAt: new Date(NOW.getTime() - 60_000),
  since: null,
  cutoff: null,
  attempts: 0,
  claimedAt: null,
  createdAt: null,
  ...over,
});

const ex = (id: string, name: string, normalised: string, global = true): Row => ({ $id: id, name, normalised_name: normalised, is_global: global });
const st = (id: string, session: string, index: number, load: number, reps: number, at: string, over: Row = {}): Row => ({
  $id: id,
  session_id: session,
  athlete_id: "ath1",
  exercise_id: "squat",
  set_index: index,
  load_kg: load,
  reps,
  rpe: null,
  is_warmup: false,
  failed: false,
  e1rm_kg: null,
  logged_at: at,
  client_set_id: `c-${id}`,
  ...over,
});

/** The user-writable tables carry the stamp their own author's write helper would give them; a forged row does not. */
const STAMPED = ["profiles", "sessions", "sets", "set_comments"] as const;
function stamped(tables: Record<string, Row[]>): Record<string, Row[]> {
  const out = { ...tables };
  for (const table of STAMPED) {
    out[table] = (tables[table] ?? []).map((r) => ("$permissions" in r ? r : { ...r, $permissions: ownerProof(table, r) ?? [] }));
  }
  return out;
}

function world(over: { tables?: Record<string, Row[]>; emails?: Record<string, string | null> } = {}): FakeReader {
  const reader = fakeReader(
    stamped({
      profiles: [
        { $id: "coach1", user_id: "coach1", display_name: "Casey Coach" },
        { $id: "ath1", user_id: "ath1", display_name: "Alex Athlete" },
      ],
      coach_athlete_links: [{ $id: "l1", coach_id: "coach1", athlete_id: "ath1", status: "active", linked_at: "2026-12-05T10:00:00.000Z" }],
      exercises: [ex("squat", "Squat", "squat"), ex("bench", "Bench Press", "bench press")],
      programs: [{ $id: "prog1", coach_id: "coach1", athlete_id: "ath1", name: "Winter strength", status: "published" }],
      program_weeks: [{ $id: "wk1", program_id: "prog1", position: 2, status: "published" }],
      program_days: [
        { $id: "d1", week_id: "wk1", position: 0, scheduled_on: "2026-12-14" },
        { $id: "d2", week_id: "wk1", position: 1, scheduled_on: "2026-12-16" },
        { $id: "d3", week_id: "wk1", position: 2, scheduled_on: "2026-12-18" },
      ],
      sessions: [
        { $id: "s0", athlete_id: "ath1", started_at: "2026-12-01T17:00:00.000Z", finished_at: "2026-12-01T18:00:00.000Z" },
        { $id: "s1", athlete_id: "ath1", started_at: "2026-12-08T17:00:00.000Z", finished_at: "2026-12-08T18:10:00.000Z" },
      ],
      sets: [
        st("h1", "s0", 0, 180, 3, "2026-12-01T17:30:00.000Z"),
        st("set-a", "s1", 0, 200, 1, "2026-12-08T17:30:00.000Z"),
        st("set-b", "s1", 1, 160, 5, "2026-12-08T17:45:00.000Z", { video_file_id: "vid1" }),
        st("set-w", "s1", 2, 100, 5, "2026-12-08T17:10:00.000Z", { is_warmup: true }),
      ],
      set_comments: [
        { $id: "cm1", set_id: "set-a", athlete_id: "ath1", author_id: "coach1", body: "Great bar speed", parent_id: null, created_at: "2026-12-13T17:50:00.000Z" },
        { $id: "cm2", set_id: "set-a", athlete_id: "ath1", author_id: "ath1", body: "Thanks coach, it felt quick", parent_id: "cm1", created_at: "2026-12-13T17:55:00.000Z" },
      ],
      ...over.tables,
    }),
    { coach1: ADDR.coach, ath1: ADDR.athlete, ...over.emails },
  );
  reader.files.set("set_videos/vid1", "2026-12-13T17:50:00.000Z");
  return reader;
}

/** The weekly generator's own source (its fixture), holding the same athlete: one finished session on Tuesday 8 December, a record on it, three planned days. */
const weeklyWorld = (withSession = true) =>
  fixtureSource([
    {
      userId: "ath1",
      displayName: "Alex Athlete",
      sessions: withSession ? [fixtureSession("s1", "2026-12-08T17:00:00.000Z")] : [],
      sets: [fixtureSet("s0", "sq", 180, 3, "2026-12-01T17:30:00.000Z"), ...(withSession ? [fixtureSet("s1", "sq", 200, 1, "2026-12-08T17:30:00.000Z")] : [])],
      planned: { "2026-12-07": 3 },
    },
  ]);

const portFor = (reader: FakeReader, weekly = weeklyWorld()) => createContentPort({ reader, weekly, now: () => NOW });

const ROWS = {
  access_redeemed: row({ kind: "access_redeemed", recipientId: "coach1", subjectId: "code1", refId: "ath1" }),
  welcome: row({ kind: "welcome", recipientId: "ath1", subjectId: "ath1", refId: "coach1" }),
  program_updated: row({ kind: "program_updated", recipientId: "ath1", subjectId: "prog1", refId: "wk1" }),
  workout_completed: row({ kind: "workout_completed", recipientId: "coach1", subjectId: "s1" }),
  weekly_summary: row({ kind: "weekly_summary", recipientId: "ath1", subjectId: "2026-12-07" }),
  clips_ready: row({ kind: "clips_ready", recipientId: "coach1", subjectId: "s1", since: new Date("2026-12-13T17:40:00.000Z") }),
  comment: row({ id: "r-comment", kind: "thread", recipientId: "ath1", subjectId: "set-a", since: new Date("2026-12-13T17:45:00.000Z") }),
  athleteReply: row({ id: "r-reply", kind: "thread", recipientId: "coach1", subjectId: "set-a", since: new Date("2026-12-13T17:45:00.000Z") }),
};

/** Runs facts then build under a given consent state, as the engine does, and returns what the engine would send (or the skip). */
async function builtUnder(port: ContentPort, r: OutboxRow, state: ConsentState, cutoff?: Date) {
  const facts = await port.facts(r);
  if ("skip" in facts) return facts;
  const verdict = decide(facts.b2, state);
  if (verdict.action !== "send") return { skip: verdict.action } as const;
  return port.build(r, verdict.cleared, cutoff);
}

/** Runs facts then build, as the engine does, with the right B2 proof. */
async function built(port: ContentPort, r: OutboxRow, cutoff?: Date): Promise<BuiltForSend> {
  const facts = await port.facts(r);
  if ("skip" in facts) throw new Error(`skipped: ${facts.skip}`);
  const made = await port.build(r, cleared(facts.b2), cutoff);
  if ("skip" in made) throw new Error(`skipped: ${made.skip}`);
  return made;
}

describe("every kind produces an email the kit would pass", () => {
  const cases: Array<[string, OutboxRow, string, string | null]> = [
    ["1a coach: has joined", ROWS.access_redeemed, "coach", "access_redeemed"],
    ["1b athlete: thank-you", ROWS.welcome, "athlete", "all"],
    ["2 athlete: program updated", ROWS.program_updated, "athlete", "program_updated"],
    ["3 coach: workout completed", ROWS.workout_completed, "coach", "workout_completed"],
    ["4 athlete: weekly summary", ROWS.weekly_summary, "athlete", "weekly_summary"],
    ["5 coach: clips ready", ROWS.clips_ready, "coach", "clips_ready"],
    ["6 athlete: coach comment", ROWS.comment, "athlete", "comment"],
    ["7a coach: athlete reply", ROWS.athleteReply, "coach", "thread_reply"],
  ];

  it.each(cases)("%s", async (_label, r, who, target) => {
    const email = await built(portFor(world()), r);
    expect(email.to).toBe(who === "coach" ? ADDR.coach : ADDR.athlete);
    expect(email.unsubscribe).toBe(target);
    expect(email.subject.length).toBeGreaterThan(0);
    expect(email.subject).not.toMatch(/[\r\n<>]/);
    expect(email.html).toMatch(/<html lang="en-GB"/);
    expect(email.html).not.toMatch(/<script|<iframe|<form|undefined|NaN|\[object/i);
    expect(email.text.length).toBeGreaterThan(20);
    expect(`${email.subject}${visibleText(email.html)}${email.text}`).not.toMatch(/[–—]/);
    // Every link is the site's or its asset directory, with nothing personal in the query.
    for (const url of email.html.matchAll(/href="([^"]+)"/g)) {
      if (url[1].startsWith("mailto:")) continue;
      expect(url[1]).toMatch(/^https:\/\/www\.sticksnboulders\.co\.uk(\/|$)/);
      expect(url[1]).not.toMatch(/[?&](token|key|email|uid|user|userid|session|secret|auth|code)=/i);
    }
  });

  it("the unsubscribe target is the one the kit declares for the template (the thank-you included)", async () => {
    const email = await built(portFor(world()), ROWS.welcome);
    expect(email.unsubscribe).toBe(UNSUBSCRIBE_TARGET["athlete-welcome"]);
  });

  it("states the real facts: names, program, week, days, session figures, clips, weekly numbers", async () => {
    const port = portFor(world());
    const joined = await built(port, ROWS.access_redeemed);
    expect(joined.subject).toContain("Alex");

    const welcome = await built(port, ROWS.welcome);
    expect(visibleText(welcome.html)).toContain("Casey");

    const program = await built(port, ROWS.program_updated);
    const programText = visibleText(program.html);
    expect(programText).toContain("Winter strength");
    expect(programText).toContain("Week 3");
    expect(programText).toContain("3 training days");

    const workout = await built(port, ROWS.workout_completed);
    const workoutText = visibleText(workout.html);
    expect(workoutText).toContain("Alex");
    expect(workoutText).toContain("1 h 10 min");
    expect(workoutText).toContain("200 kg x 1");

    const clips = await built(port, ROWS.clips_ready);
    expect(clips.subject).toContain("Alex");
    expect(visibleText(clips.html)).toContain("Squat");

    const week = await built(port, ROWS.weekly_summary);
    expect(week.subject).toContain("Alex");
    expect(visibleText(week.html)).toContain("You did 1 of 3 planned sessions");
    // "Of N planned" is the generator's: three published days that week, one done.
  });

  it("names the clip on the workout email only when B2 cleared the clip line", async () => {
    const r = ROWS.workout_completed;
    const port = portFor(world());
    const facts = await port.facts(r);
    if ("skip" in facts) throw new Error("fixture");
    expect(facts.b2).toBe("degrade");
    const withClips = await port.build(r, cleared("degrade"));
    const none = decide("degrade", "withheld");
    if (none.action !== "send") throw new Error("fixture");
    const without = await port.build(r, none.cleared);
    if ("skip" in withClips || "skip" in without) throw new Error("fixture");
    expect(visibleText(withClips.html)).toMatch(/clip/i);
    expect(visibleText(without.html)).not.toMatch(/clip/i);
  });
});

describe("program_updated reads its wording from ref_id, as the program producer writes it", () => {
  const prog = (refId: string | null) => row({ id: `r-prog-${refId}`, kind: "program_updated", recipientId: "ath1", subjectId: "prog1", refId });

  it("a week id is that week published, the program id is the block, null is an edit of a published week", async () => {
    const port = portFor(world());
    const week = await built(port, prog("wk1"));
    expect(week.subject).toMatch(/published Week 3/);
    expect(visibleText(week.html)).toContain("3 training days");
    const block = await built(port, prog("prog1"));
    expect(block.subject).toMatch(/published your new program/);
    expect(visibleText(block.html)).toContain("Week 3");
    // An edit records no week, so the email names none and does not invent a day count.
    const edit = await built(port, prog(null));
    expect(edit.subject).toMatch(/updated your program/);
    expect(visibleText(edit.html)).not.toMatch(/training day|Week \d/);
  });

  it("an edit or a block of a program that is no longer published says nothing, and so does a draft week", async () => {
    const draftProgram = world({ tables: { programs: [{ $id: "prog1", coach_id: "coach1", athlete_id: "ath1", name: "x", status: "archived" }] } });
    for (const ref of [null, "prog1", "wk1"]) {
      const f = await portFor(draftProgram).facts(prog(ref));
      expect(f, String(ref)).toEqual({ skip: "empty" });
    }
    const f = await portFor(world({ tables: { program_weeks: [{ $id: "wk1", program_id: "prog1", position: 2, status: "draft" }] } })).facts(prog("wk1"));
    expect(f).toEqual({ skip: "empty" });
  });

  it("a week id that belongs to another program is not trusted", async () => {
    const f = await portFor(world({ tables: { program_weeks: [{ $id: "wk1", program_id: "other", position: 2, status: "published" }] } })).facts(prog("wk1"));
    expect(f).toEqual({ skip: "empty" });
  });
});

describe("the weekly email is the generator's", () => {
  it("skips a week the generator says is empty, and a row more than twelve hours past Sunday 18:00 as late", async () => {
    const port = portFor(world(), weeklyWorld(false));
    const r = ROWS.weekly_summary;
    const facts = await port.facts(r);
    if ("skip" in facts) throw new Error("fixture");
    expect(await port.build(r, cleared("always"))).toEqual({ skip: "empty" });
    const lateNow = createContentPort({ reader: world(), weekly: weeklyWorld(), now: () => new Date("2026-12-14T08:00:00.000Z") });
    expect(await lateNow.facts(r)).toEqual({ skip: "late" });
  });
});

describe("the facts the engine decides on", () => {
  it("maps each kind to its switch, its B2 rule and whose consent to ask about", async () => {
    const port = portFor(world());
    const facts = async (r: OutboxRow) => {
      const f = await port.facts(r);
      if ("skip" in f) throw new Error(`skipped: ${f.skip}`);
      return f;
    };
    expect(await facts(ROWS.access_redeemed)).toEqual({ prefKind: "access_redeemed", b2: "always", consentAthleteId: null });
    expect(await facts(ROWS.welcome)).toEqual({ prefKind: null, b2: "always", consentAthleteId: null });
    expect(await facts(ROWS.program_updated)).toEqual({ prefKind: "program_updated", b2: "always", consentAthleteId: null });
    expect(await facts(ROWS.workout_completed)).toEqual({ prefKind: "workout_completed", b2: "degrade", consentAthleteId: "ath1" });
    expect(await facts(ROWS.weekly_summary)).toEqual({ prefKind: "weekly_summary", b2: "always", consentAthleteId: null });
    expect(await facts(ROWS.clips_ready)).toEqual({ prefKind: "clips_ready", b2: "gated", consentAthleteId: "ath1", windowed: true });
    expect(await facts(ROWS.comment)).toEqual({ prefKind: "comment", b2: "degrade", consentAthleteId: "ath1", windowed: true });
    expect(await facts(ROWS.athleteReply)).toEqual({ prefKind: "thread_reply", b2: "gated", consentAthleteId: "ath1", windowed: true });
  });

  it("a coach reply to a thread is the gated thread_reply (7b follows 7a), and an athlete reply is gated", async () => {
    const reader = world({
      tables: {
        set_comments: [
          { $id: "cm1", set_id: "set-a", athlete_id: "ath1", author_id: "ath1", body: "Was that depth ok?", parent_id: null, created_at: "2026-12-13T17:40:00.000Z" },
          { $id: "cm3", set_id: "set-a", athlete_id: "ath1", author_id: "coach1", body: "Yes, good depth", parent_id: "cm1", created_at: "2026-12-13T17:50:00.000Z" },
        ],
      },
    });
    const facts = await portFor(reader).facts(ROWS.comment);
    expect(facts).toEqual({ prefKind: "thread_reply", b2: "gated", consentAthleteId: "ath1", windowed: true });
    const email = await built(portFor(reader), ROWS.comment);
    expect(email.unsubscribe).toBe("thread_reply");
    expect(visibleText(email.html)).toContain("Yes, good depth");
  });

  it("does not resolve an address or read comment text to give the facts", async () => {
    const reader = world();
    const port = portFor(reader);
    for (const r of Object.values(ROWS)) await port.facts(r);
    expect(reader.calls.addressLookups).toEqual([]);
    const email = await built(portFor(reader), ROWS.athleteReply);
    expect(email.to).toBe(ADDR.coach);
    expect(reader.calls.addressLookups).toEqual(["coach1"]);
  });
});

describe("what the port skips, with the reason the engine records", () => {
  const skipOf = async (reader: FakeReader, r: OutboxRow, stage: "facts" | "build" = "facts") => {
    const port = portFor(reader);
    const facts = await port.facts(r);
    if (stage === "facts") return "skip" in facts ? facts.skip : "none";
    if ("skip" in facts) return facts.skip;
    const made = await port.build(r, cleared(facts.b2));
    return "skip" in made ? made.skip : "none";
  };
  const revoked = { tables: { coach_athlete_links: [{ $id: "l1", coach_id: "coach1", athlete_id: "ath1", status: "revoked" }] } };

  it("link revoked: unlinked, for every coach-and-athlete email except the thank-you", async () => {
    const reader = world(revoked);
    for (const key of ["access_redeemed", "program_updated", "workout_completed", "clips_ready", "comment", "athleteReply"] as const) {
      expect(await skipOf(reader, ROWS[key]), key).toBe("unlinked");
    }
  });

  it("the thank-you still goes when the link is gone, and says nothing about a coach", async () => {
    const email = await built(portFor(world(revoked)), ROWS.welcome);
    expect(visibleText(email.html)).not.toContain("Casey");
  });

  it("nothing left to say: a draft or archived program, an unfinished session, no clips, a week with no session", async () => {
    expect(await skipOf(world({ tables: { programs: [{ $id: "prog1", coach_id: "coach1", athlete_id: "ath1", name: "x", status: "draft" }] } }), ROWS.program_updated)).toBe("empty");
    expect(await skipOf(world({ tables: { program_weeks: [{ $id: "wk1", program_id: "prog1", position: 2, status: "draft" }] } }), ROWS.program_updated)).toBe("empty");
    expect(await skipOf(world({ tables: { sessions: [{ $id: "s1", athlete_id: "ath1", started_at: "2026-12-08T17:00:00.000Z", finished_at: null }] } }), ROWS.workout_completed)).toBe("empty");
    expect(await skipOf(world({ tables: { sets: [st("set-a", "s1", 0, 200, 1, "2026-12-08T17:30:00.000Z")] } }), ROWS.clips_ready, "build")).toBe("empty");
    expect(await skipOf(world(), row({ kind: "weekly_summary", recipientId: "ath1", subjectId: "2026-11-02" }))).toBe("late");
    expect(await skipOf(world(), row({ kind: "weekly_summary", recipientId: "ath1", subjectId: "not-a-date" }))).toBe("empty");
    // A date that is not a Monday is not a week label.
    expect(await skipOf(world(), row({ kind: "weekly_summary", recipientId: "ath1", subjectId: "2026-12-08" }))).toBe("empty");
  });

  it("no address: the account has none, or is gone", async () => {
    expect(await skipOf(world({ emails: { coach1: null } }), ROWS.workout_completed, "build")).toBe("no-address");
    const gone = world();
    gone.emails.delete("ath1");
    expect(await skipOf(gone, ROWS.welcome, "build")).toBe("no-address");
  });

  it("a deleted comment: no-content, and the recipient's own words: empty", async () => {
    expect(await skipOf(world({ tables: { set_comments: [] } }), ROWS.comment)).toBe("no-content");
    expect(await skipOf(world({ tables: { sets: [] } }), ROWS.comment)).toBe("no-content");
    // Only the athlete wrote in the window, and the athlete is the recipient: nothing for them.
    const own = world({
      tables: { set_comments: [{ $id: "cm2", set_id: "set-a", athlete_id: "ath1", author_id: "ath1", body: "Note to self", parent_id: null, created_at: "2026-12-13T17:55:00.000Z" }] },
    });
    expect(await skipOf(own, ROWS.comment)).toBe("empty");
  });

  it("a comment outside the window is not in the email", async () => {
    const old = world({
      tables: { set_comments: [{ $id: "cm0", set_id: "set-a", athlete_id: "ath1", author_id: "coach1", body: "Last week", parent_id: null, created_at: "2026-12-10T10:00:00.000Z" }] },
    });
    expect(await skipOf(old, ROWS.comment)).toBe("no-content");
  });

  it("a comment that is only blank is no content", async () => {
    const blank = world({
      tables: { set_comments: [{ $id: "cm1", set_id: "set-a", athlete_id: "ath1", author_id: "coach1", body: "  \r\n ", parent_id: null, created_at: "2026-12-13T17:50:00.000Z" }] },
    });
    expect(await skipOf(blank, ROWS.comment, "build")).toBe("no-content");
  });

  it("a transient failure throws, so the engine leaves the row pending rather than burning it", async () => {
    const reader = world();
    reader.failAddressFor = "coach1";
    await expect(built(portFor(reader), ROWS.workout_completed)).rejects.toThrow("users api down");
  });
});

describe("hostile text", () => {
  it("names and comment text come out inert, in the page, the subject and the plain text", async () => {
    const reader = world({
      tables: {
        profiles: [
          { $id: "coach1", user_id: "coach1", display_name: HOSTILE },
          { $id: "ath1", user_id: "ath1", display_name: HOSTILE },
        ],
        exercises: [ex("squat", HOSTILE, "squat")],
        programs: [{ $id: "prog1", coach_id: "coach1", athlete_id: "ath1", name: HOSTILE, status: "published" }],
        set_comments: [{ $id: "cm1", set_id: "set-a", athlete_id: "ath1", author_id: "coach1", body: HOSTILE, parent_id: null, created_at: "2026-12-13T17:50:00.000Z" }],
      },
    });
    const port = portFor(reader);
    for (const key of Object.keys(ROWS) as Array<keyof typeof ROWS>) {
      let email: BuiltForSend;
      try {
        email = await built(port, ROWS[key]);
      } catch {
        continue; // a kind with nothing to say in this world
      }
      expect(email.html, key).not.toMatch(/<script|<iframe|<form|<img src=x/i);
      expect(email.subject, key).not.toMatch(/[\r\n<>]/);
      // The plain-text part is text/plain: markup in it is only characters, and a line break cannot reach a header (the subject is checked above, and the mailer refuses a header with one).
    }
    const comment = await built(port, ROWS.comment);
    expect(comment.html).toContain("&lt;script&gt;");
  });

  it("clean() flattens control characters and clips to the cap", () => {
    expect(clean("a\r\nb\u0000c d", 50)).toBe("a b c d");
    expect(clean("x".repeat(500), 280)).toHaveLength(280);
    expect(clean(null, 10)).toBe("");
  });

  it("a very long comment is clipped, and only the other party's words are quoted", async () => {
    const long = "word ".repeat(400);
    const reader = world({
      tables: {
        set_comments: [
          { $id: "cm1", set_id: "set-a", athlete_id: "ath1", author_id: "coach1", body: long, parent_id: null, created_at: "2026-12-13T17:50:00.000Z" },
          { $id: "cm2", set_id: "set-a", athlete_id: "ath1", author_id: "ath1", body: "ATHLETE-SECRET-TEXT", parent_id: "cm1", created_at: "2026-12-13T17:55:00.000Z" },
        ],
      },
    });
    const toAthlete = await built(portFor(reader), ROWS.comment);
    expect(visibleText(toAthlete.html)).not.toContain("ATHLETE-SECRET-TEXT");
    expect(visibleText(toAthlete.html).length).toBeLessThan(long.length);
    const toCoach = await built(portFor(reader), ROWS.athleteReply);
    expect(visibleText(toCoach.html)).toContain("ATHLETE-SECRET-TEXT");
    expect(visibleText(toCoach.html)).not.toContain("word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word");
  });
});

describe("a stranger cannot put words in a thread email or displace the real one", () => {
  const STRANGER_TEXT = "STRANGER-PHISHING-TEXT click here";
  const comment = (id: string, author: string, body: string, at: string, over: Row = {}): Row => ({ $id: id, set_id: "set-a", athlete_id: "ath1", author_id: author, body, parent_id: null, created_at: at, ...over });
  const coachWords = comment("cm1", "coach1", "Great bar speed", "2026-12-13T17:50:00.000Z");
  const athleteWords = comment("cm2", "ath1", "Thanks coach, it felt quick", "2026-12-13T17:55:00.000Z", { parent_id: "cm1" });
  const strangerWords = comment("cm9", "stranger", STRANGER_TEXT, "2026-12-13T17:52:00.000Z");

  it("to the athlete: only a linked coach's words are quoted, and the real email is still sent", async () => {
    const reader = world({ tables: { set_comments: [coachWords, strangerWords, athleteWords] } });
    const email = await built(portFor(reader), ROWS.comment);
    expect(visibleText(email.html)).toContain("Great bar speed");
    expect(email.html + email.text + email.subject).not.toContain("STRANGER-PHISHING");
  });

  it("to the athlete: a stranger's comment alone is not an email (unlinked), and a revoked coach's words are not quoted", async () => {
    const onlyStranger = world({ tables: { set_comments: [strangerWords] } });
    expect(await portFor(onlyStranger).facts(ROWS.comment)).toEqual({ skip: "unlinked" });
    const revoked = world({
      tables: { set_comments: [coachWords, athleteWords], coach_athlete_links: [{ $id: "l1", coach_id: "coach1", athlete_id: "ath1", status: "revoked" }] },
    });
    expect(await portFor(revoked).facts(ROWS.comment)).toEqual({ skip: "unlinked" });
  });

  it("to the coach: only the athlete's replies are quoted, never a stranger's", async () => {
    const reader = world({ tables: { set_comments: [coachWords, athleteWords, strangerWords] } });
    const email = await built(portFor(reader), ROWS.athleteReply);
    expect(visibleText(email.html)).toContain("Thanks coach, it felt quick");
    expect(email.html + email.text).not.toContain("STRANGER-PHISHING");
    expect(email.html + email.text).not.toContain("Great bar speed");
  });

  it("a forged comment (an author_id its writer cannot vouch for) is dropped, so a coach's name cannot be borrowed", async () => {
    const forged = comment("cm8", "coach1", "FORGED-IN-THE-COACHS-NAME", "2026-12-13T17:51:00.000Z", { $permissions: ownerProof("set_comments", { author_id: "stranger" }) });
    const email = await built(portFor(world({ tables: { set_comments: [coachWords, forged] } })), ROWS.comment);
    expect(email.html + email.text).not.toContain("FORGED-IN-THE-COACHS-NAME");
    expect(visibleText(email.html)).toContain("Great bar speed");
    // And alone, it is nothing: not even a reason to look at the row again.
    expect(await portFor(world({ tables: { set_comments: [forged] } })).facts(ROWS.comment)).toEqual({ skip: "no-content" });
  });

  it("a comment that names the athlete but sits on another set is not read", async () => {
    const elsewhere = comment("cm7", "coach1", "ON-ANOTHER-SET", "2026-12-13T17:51:00.000Z", { set_id: "set-zzz" });
    const email = await built(portFor(world({ tables: { set_comments: [coachWords, elsewhere] } })), ROWS.comment);
    expect(email.html + email.text).not.toContain("ON-ANOTHER-SET");
  });

  it("a forged set, session or profile is not trusted: nothing is built from it", async () => {
    const forgedSet = st("set-a", "s1", 0, 200, 1, "2026-12-08T17:30:00.000Z", { $permissions: ownerProof("sets", { athlete_id: "stranger" }) });
    expect(await portFor(world({ tables: { sets: [forgedSet], set_comments: [coachWords] } })).facts(ROWS.comment)).toEqual({ skip: "no-content" });
    const forgedSession = { $id: "s1", athlete_id: "ath1", started_at: "2026-12-08T17:00:00.000Z", finished_at: "2026-12-08T18:10:00.000Z", $permissions: ownerProof("sessions", { athlete_id: "stranger" }) };
    expect(await portFor(world({ tables: { sessions: [forgedSession] } })).facts(ROWS.workout_completed)).toEqual({ skip: "empty" });
    // A squatted profile is not a name: the squatter's row does not use the athlete's id.
    const squat = world({ tables: { profiles: [{ $id: "stranger", user_id: "ath1", display_name: "SQUATTER", $permissions: ownerProof("profiles", { user_id: "stranger" }) }] } });
    expect(visibleText((await built(portFor(squat), ROWS.access_redeemed)).html)).not.toContain("SQUATTER");
  });
});

describe("B2 for a coach's words (Mackey F2): 6 degrades, 7b is gated", () => {
  const SECRET = "KNEE-HEALTH-TEXT-SENTINEL";
  const base = { set_id: "set-a", athlete_id: "ath1", author_id: "coach1", parent_id: null as string | null };
  const opening = { $id: "cm1", ...base, body: SECRET, created_at: "2026-12-13T17:50:00.000Z" };
  const athleteReply = { $id: "cm2", set_id: "set-a", athlete_id: "ath1", author_id: "ath1", body: "My knee is sore", parent_id: "cm1", created_at: "2026-12-13T17:55:00.000Z" };
  const coachReply = { $id: "cm3", ...base, body: `${SECRET}-REPLY`, parent_id: "cm1", created_at: "2026-12-13T17:58:00.000Z" };
  const text = (e: { html: string; text: string; subject: string }) => e.html + e.text + e.subject;
  const STATES: ConsentState[] = ["off", "held", "withheld", "unknown"];

  it.each([
    ["off", true],
    ["held", true],
    ["withheld", false],
    ["unknown", false],
  ] as const)("6, consent %s: text is %s", async (state, hasText) => {
    const reader = world({ tables: { set_comments: [opening] } });
    const mail = await builtUnder(portFor(reader), ROWS.comment, state);
    if ("skip" in mail) throw new Error("6 is never skipped for consent");
    expect(text(mail).includes(SECRET)).toBe(hasText);
    expect(mail.unsubscribe).toBe("comment");
  });

  it("the text-free body says only that a coach commented: no text, no count, nothing from the comment, an open-the-app link", async () => {
    const many = [opening, { ...opening, $id: "cm4", body: "second SECOND-SENTINEL", created_at: "2026-12-13T17:51:00.000Z" }, { ...opening, $id: "cm5", body: "third THIRD-SENTINEL", created_at: "2026-12-13T17:52:00.000Z" }];
    const mail = await builtUnder(portFor(world({ tables: { set_comments: many } })), ROWS.comment, "withheld");
    if ("skip" in mail) throw new Error("not skipped");
    const all = text(mail);
    for (const gone of [SECRET, "SECOND-SENTINEL", "THIRD-SENTINEL", "3 new comments", "new comments"]) expect(all).not.toContain(gone);
    expect(mail.subject).toBe("Casey commented on your clip");
    expect(visibleText(mail.html)).toContain("A new comment from Casey");
    expect(visibleText(mail.html)).toContain("Open the app to read it.");
    expect(mail.html).toContain("/history/clips/set-a");
  });

  it("with the consent gate on and the answer unreadable, 6 still goes, text-free (it is never deferred or dropped)", async () => {
    for (const state of ["withheld", "unknown"] as const) {
      const mail = await builtUnder(portFor(world({ tables: { set_comments: [opening] } })), ROWS.comment, state);
      expect("skip" in mail).toBe(false);
    }
  });

  it.each([
    ["off", "send"],
    ["held", "send"],
    ["withheld", "skip"],
    ["unknown", "defer"],
  ] as const)("7b, consent %s: %s", async (state, action) => {
    const reader = world({ tables: { set_comments: [{ ...opening, body: "opening" }, athleteReply, coachReply].map((c) => c) } });
    // Only the reply is in this window: it starts after the opening and the athlete's words.
    const row = { ...ROWS.comment, since: new Date("2026-12-13T17:57:00.000Z") };
    const mail = await builtUnder(portFor(reader), row, state);
    if (action === "send") {
      if ("skip" in mail) throw new Error("expected an email");
      expect(text(mail)).toContain(`${SECRET}-REPLY`);
      expect(mail.unsubscribe).toBe("thread_reply");
    } else {
      expect(mail).toEqual({ skip: action });
    }
  });

  it("a window holding an opening comment and a reply is held to the stricter rule", async () => {
    const reader = world({ tables: { set_comments: [opening, coachReply] } });
    const facts = await portFor(reader).facts(ROWS.comment);
    expect(facts).toMatchObject({ b2: "gated" });
    expect(await builtUnder(portFor(reader), ROWS.comment, "withheld")).toEqual({ skip: "skip" });
  });

  it("a reply that arrives after the plan, with consent not open, never puts its text in a degraded email", async () => {
    // Planned as a lone opening comment (degrade, so it sends text-free under `withheld`); the reply lands before the claim's cutoff.
    const port = portFor(world({ tables: { set_comments: [opening, coachReply] } }));
    const facts = await port.facts({ ...ROWS.comment, cutoff: new Date("2026-12-13T17:52:00.000Z") });
    expect(facts).toMatchObject({ b2: "degrade" });
    const cleared = decide("degrade", "withheld");
    if (cleared.action !== "send") throw new Error("expected send");
    const mail = await port.build({ ...ROWS.comment, cutoff: new Date("2026-12-13T17:52:00.000Z") }, cleared.cleared, new Date("2026-12-13T17:59:00.000Z"));
    if ("skip" in mail) throw new Error("not skipped");
    expect(text(mail)).not.toContain(SECRET);
  });

  it("the athlete's own words (7a) are unchanged: gated, text only when open", async () => {
    const reader = world({ tables: { set_comments: [opening, athleteReply] } });
    for (const state of STATES) {
      const mail = await builtUnder(portFor(reader), ROWS.athleteReply, state);
      if (state === "withheld") expect(mail).toEqual({ skip: "skip" });
      else if (state === "unknown") expect(mail).toEqual({ skip: "defer" });
      else expect("skip" in mail).toBe(false);
    }
  });
});

describe("whose name sits over the words (Mackey F8)", () => {
  const c = (id: string, author: string, body: string, at: string): Row => ({ $id: id, set_id: "set-a", athlete_id: "ath1", author_id: author, body, parent_id: null, created_at: at });

  it("credits a lone linked coach by name", async () => {
    const reader = world({ tables: { set_comments: [c("cm1", "coach1", "From Casey", "2026-12-13T17:50:00.000Z")] } });
    expect((await built(portFor(reader), ROWS.comment)).subject).toContain("Casey");
  });

  it("with two linked coaches in one window, credits neither: no name sits over the other's words", async () => {
    const reader = world({
      tables: {
        profiles: [
          { $id: "coach1", user_id: "coach1", display_name: "Casey Coach" },
          { $id: "coach2", user_id: "coach2", display_name: "Robin Second" },
          { $id: "ath1", user_id: "ath1", display_name: "Alex Athlete" },
        ],
        coach_athlete_links: [
          { $id: "l1", coach_id: "coach1", athlete_id: "ath1", status: "active", linked_at: "2026-12-05T10:00:00.000Z" },
          { $id: "l2", coach_id: "coach2", athlete_id: "ath1", status: "active", linked_at: "2026-12-06T10:00:00.000Z" },
        ],
        set_comments: [c("cm1", "coach1", "Words by the first", "2026-12-13T17:50:00.000Z"), c("cm2", "coach2", "Words by the second", "2026-12-13T17:51:00.000Z")],
      },
    });
    const mail = await built(portFor(reader), ROWS.comment);
    expect(visibleText(mail.html)).toContain("Words by the first");
    expect(visibleText(mail.html)).toContain("Words by the second");
    expect(mail.html + mail.text + mail.subject).not.toMatch(/Casey Coach|Robin|Casey/);
    expect(mail.subject).toContain("your coach");
  });

  it("a stranger and a revoked coach never reach the page, so cannot sit under the linked coach's name (the Tweek fix, confirmed)", async () => {
    const reader = world({
      tables: {
        set_comments: [c("cm1", "coach1", "Real coach words", "2026-12-13T17:50:00.000Z"), c("cm9", "stranger", "STRANGER-WORDS", "2026-12-13T17:51:00.000Z"), c("cm8", "coach_gone", "REVOKED-WORDS", "2026-12-13T17:52:00.000Z")],
        coach_athlete_links: [
          { $id: "l1", coach_id: "coach1", athlete_id: "ath1", status: "active", linked_at: "2026-12-05T10:00:00.000Z" },
          { $id: "l3", coach_id: "coach_gone", athlete_id: "ath1", status: "revoked" },
        ],
      },
    });
    const mail = await built(portFor(reader), ROWS.comment);
    expect(mail.html + mail.text).not.toMatch(/STRANGER-WORDS|REVOKED-WORDS/);
    expect(visibleText(mail.html)).toContain("Real coach words");
    expect(mail.subject).toContain("Casey");
  });
});

describe("thread windows", () => {
  it("builds up to the cutoff the claim fixed, else up to the row's own, else now: a later comment is the next window's", async () => {
    const port = portFor(world());
    // The claim fixed 17:52 (the athlete's reply at 17:55 and anything later is not in this window, and is not the coach's anyway).
    const early = await built(port, ROWS.comment, new Date("2026-12-13T17:52:00.000Z"));
    expect(visibleText(early.html)).toContain("Great bar speed");
    await expect(built(portFor(world()), row({ ...ROWS.comment, id: "r-too-early" }), new Date("2026-12-13T17:49:00.000Z"))).rejects.toThrow("no-content");
    const own = row({ ...ROWS.comment, id: "r-bounded", cutoff: new Date("2026-12-13T17:52:00.000Z") });
    expect(visibleText((await built(portFor(world()), own)).html)).toContain("Great bar speed");
  });

  it("with no `since`, looks back fifteen minutes from the due time", async () => {
    const r = row({ ...ROWS.comment, id: "r-nosince", since: null, dueAt: new Date("2026-12-13T17:55:00.000Z") });
    const email = await built(portFor(world()), r);
    expect(visibleText(email.html)).toContain("Great bar speed");
  });

  it("reads the window as (since, cutoff]: a comment exactly at `since` is the previous window's, one exactly at the cutoff is this one's", async () => {
    const at = (iso: string, over: Partial<OutboxRow> = {}) => row({ ...ROWS.comment, id: "r-edge", since: new Date(iso), ...over });
    const port = portFor(world());
    // The producer's opener sits one millisecond after `since`, so it is inside.
    expect(visibleText((await built(port, at("2026-12-13T17:49:59.999Z"))).html)).toContain("Great bar speed");
    // Only the athlete's own 17:55 comment is left in that window, and the athlete is the recipient.
    await expect(built(portFor(world()), at("2026-12-13T17:50:00.000Z"))).rejects.toThrow("empty");
    const bounded = await built(portFor(world()), at("2026-12-13T17:40:00.000Z"), new Date("2026-12-13T17:50:00.000Z"));
    expect(visibleText(bounded.html)).toContain("Great bar speed");
  });

  it("a clip batch reads the same window over upload times, and a clip after the cutoff waits for the next one", async () => {
    const port = portFor(world());
    expect(visibleText((await built(port, ROWS.clips_ready)).html)).toMatch(/Squat/);
    const early = row({ ...ROWS.clips_ready, id: "r-early" });
    await expect(built(portFor(world()), early, new Date("2026-12-13T17:45:00.000Z"))).rejects.toThrow("empty");
    const edge = row({ ...ROWS.clips_ready, id: "r-edge", since: new Date("2026-12-13T17:50:00.000Z") });
    await expect(built(portFor(world()), edge)).rejects.toThrow("empty");
    // Without a file record the set's own last change places it.
    const noFile = world({ tables: { sets: [st("set-b", "s1", 1, 160, 5, "2026-12-08T17:45:00.000Z", { video_file_id: "vid1", $updatedAt: "2026-12-13T17:55:00.000Z" })] } });
    noFile.files.clear();
    expect(visibleText((await built(portFor(noFile), ROWS.clips_ready)).html)).toMatch(/Squat/);
  });
});

describe("the whole engine with the real port", () => {
  function engine(reader: FakeReader, rows: OutboxRow[]) {
    const finished: Array<{ id: string; outcome: Finish }> = [];
    const claimed: Array<{ id: string; cutoff?: Date }> = [];
    const store: OutboxStore = {
      listDue: async () => rows.map((r) => ({ $id: r.id, kind: r.kind, recipient_id: r.recipientId, subject_id: r.subjectId, ref_id: r.refId, seq: r.seq, status: "pending", due_at: r.dueAt.toISOString(), since: r.since?.toISOString() ?? null, cutoff: r.cutoff?.toISOString() ?? null, attempts: 0 })),
      listStaleSending: async () => [],
      claim: async (r, _now, cutoff) => {
        claimed.push({ id: r.id, cutoff });
        return true;
      },
      release: async () => {},
      finish: async (r, outcome) => void finished.push({ id: r.id, outcome }),
      countSentSince: async () => 0,
      countAllSentSince: async () => 0,
      listExpired: async () => [],
      remove: async () => {},
    };
    const logs: string[] = [];
    const sent: Array<{ to: string; html: string; text: string; headers?: Record<string, string> }> = [];
    return { finished, claimed, logs, sent, store, reader, run: (gate: "on" | "off" | "unset", held: boolean | null) =>
      flushOnce({
        store,
        prefs: async () => defaultEmailPrefs(),
        consent: { gate, held: async () => held },
        content: createContentPort({ reader, weekly: weeklyWorld(), now: () => NOW }),
        mailer: async (email) => {
          sent.push(email as never);
          return { ok: true, id: "prov-1" };
        },
        live: true,
        allowlist: { mode: "everyone" },
        unsubscribe: { keys: [{ id: 1, secret: "u".repeat(40) }] as never, siteUrl: "https://www.sticksnboulders.co.uk" },
        now: () => NOW,
        log: (line) => void logs.push(line),
      }) };
  }

  it("sends each kind, records the thread cutoff, and logs no address, name or comment text", async () => {
    const reader = world();
    const e = engine(reader, [ROWS.access_redeemed, ROWS.welcome, ROWS.workout_completed, ROWS.comment]);
    const report = await e.run("on", true);
    expect(report.sent).toBe(4);
    // The window's upper bound goes with the claim, so a producer opening the next window sees it at once.
    expect(e.claimed.find((c) => c.id === "r-comment")?.cutoff).toEqual(NOW);
    expect(e.claimed.find((c) => c.id === "r-welcome")?.cutoff).toBeUndefined();
    expect(e.sent.every((m) => m.headers?.["List-Unsubscribe"] && m.headers["List-Unsubscribe-Post"])).toBe(true);
    const everything = e.logs.join("\n");
    for (const secret of [ADDR.coach, ADDR.athlete, "Casey", "Alex", "Great bar speed", "Winter strength", "@"]) expect(everything).not.toContain(secret);
  });

  it("a withheld athlete gets no clips email, and an unreadable consent defers it", async () => {
    const reader = world();
    const withheld = engine(reader, [ROWS.clips_ready]);
    expect((await withheld.run("on", false)).skipped).toEqual({ "no-consent": 1 });
    const unknown = engine(reader, [ROWS.athleteReply]);
    const report = await unknown.run("on", null);
    expect(report.deferred).toBe(1);
    expect(unknown.sent).toHaveLength(0);
  });

  it("a deleted comment is skipped no-content and nothing is sent", async () => {
    const e = engine(world({ tables: { set_comments: [] } }), [ROWS.comment]);
    const report = await e.run("on", true);
    expect(report.skipped).toEqual({ "no-content": 1 });
    expect(e.sent).toHaveLength(0);
  });

  it("covers every outbox kind", () => {
    const covered = new Set(Object.values(ROWS).map((r) => r.kind));
    expect([...covered].sort()).toEqual([...OUTBOX_KINDS].sort());
  });
});
