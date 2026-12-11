import { readFileSync } from "node:fs";
import { POLICIES } from "@/appwrite/documents/policy";
import { outboxRowId } from "../outbox-id";
import { fakeTables } from "@/lib/push/test-kit";
import { THREAD_WINDOW_MS } from "../outbox";
import { CLIPS_QUIET_MS, produceEmails, SESSION_FRESH_MS, WORKOUT_SETTLE_MS, type EmailProducerDeps } from "./produce";

const A = "athlete_a";
const C = "coach_c";
const L = "coach_louis";
const NOW = new Date("2026-12-11T12:00:00.000Z");
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();
const iso = (ms: number) => new Date(ms).toISOString();

const link = (coach: string, athlete = A, status = "active") => ({ coach_id: coach, athlete_id: athlete, status });

const session = (over: Record<string, unknown> = {}) => ({
  $id: "s1",
  $tableId: "sessions",
  $databaseId: "sticksnboulders",
  athlete_id: A,
  finished_at: minutesAgo(2),
  notes: "knee felt grumpy",
  name: "Heavy singles",
  set_count: 12,
  tonnage_kg: 5400,
  $permissions: POLICIES.sessions({ athleteId: A }),
  ...over,
});

const clipSet = (over: Record<string, unknown> = {}) => ({
  $id: "set1",
  $tableId: "sets",
  $databaseId: "sticksnboulders",
  athlete_id: A,
  session_id: "s1",
  exercise_id: "ex_squat",
  video_file_id: "file1",
  notes: "felt heavy",
  $createdAt: minutesAgo(3),
  $updatedAt: minutesAgo(1),
  $permissions: POLICIES.sets({ athleteId: A }),
  ...over,
});

const comment = (over: Record<string, unknown> = {}) => ({
  $id: "c1",
  $tableId: "set_comments",
  $databaseId: "sticksnboulders",
  set_id: "set1",
  athlete_id: A,
  author_id: C,
  parent_id: null,
  body: "Brace earlier. Secret coaching words.",
  $createdAt: minutesAgo(1),
  $permissions: POLICIES.set_comments({ athleteId: A, authorId: C }),
  ...over,
});

const athleteReply = (over: Record<string, unknown> = {}) =>
  comment({
    $id: "c2",
    author_id: A,
    parent_id: "c1",
    body: "Back is sore, private words.",
    $permissions: POLICIES.set_comments({ athleteId: A, authorId: A }),
    ...over,
  });

const SESSION_DOCS = "databases.sticksnboulders.collections.sessions.documents.s1.update";
const SESSION_ROWS = "databases.sticksnboulders.tables.sessions.rows.s1.update";
const SET_UPDATE = "databases.sticksnboulders.tables.sets.rows.set1.update";
const SET_UPDATE_DOCS = "databases.sticksnboulders.collections.sets.documents.set1.update";
const SET_CREATE = "databases.sticksnboulders.tables.sets.rows.set1.create";
const COMMENT_ROWS = "databases.sticksnboulders.tables.set_comments.rows.c1.create";
const COMMENT_DOCS = "databases.sticksnboulders.collections.set_comments.documents.c1.create";

interface Setup {
  links?: Array<Record<string, unknown>>;
  outbox?: Array<Record<string, unknown>>;
  sets?: Array<Record<string, unknown>>;
  /** Clip file times, by file id. */
  files?: Record<string, string>;
  /** Gate off or undeclared (the port is never asked), or the gate on with this answer. */
  consent?: "gate-off" | "gate-unset" | boolean | null | "throws";
}

function setup(opts: Setup = {}) {
  const db = fakeTables(
    {
      coach_athlete_links: (opts.links ?? [link(C)]).map((l, i) => ({ $id: `l${i}`, ...l })),
      sets: opts.sets ?? [{ $id: "set1", athlete_id: A, session_id: "s1", video_file_id: "file1" }],
      email_outbox: opts.outbox ?? [],
    },
    opts.files ?? { file1: minutesAgo(1), old: minutesAgo(60 * 24 * 7) },
  );
  // null is a real answer ("unknown"), so `??` would turn it into gate-off.
  const consent = opts.consent === undefined ? "gate-off" : opts.consent;
  const asked: string[] = [];
  const deps: EmailProducerDeps = {
    reader: db.reader,
    write: db.write(NOW),
    now: () => NOW,
    consent: {
      gate: consent === "gate-off" ? "off" : consent === "gate-unset" ? "unset" : "on",
      held: async (athleteId) => {
        asked.push(athleteId);
        if (consent === "throws") throw new Error("consents unreadable");
        return typeof consent === "boolean" || consent === null ? consent : null;
      },
    },
  };
  const outbox = () => db.tables.email_outbox;
  return { db, deps, outbox, asked };
}

describe("workout completed (email 3)", () => {
  it.each([SESSION_DOCS, SESSION_ROWS])("plans one email per active coach, from %s", async (event) => {
    const { deps, outbox } = setup({ links: [link(C), link(L), link("coach_former", A, "revoked")] });
    const result = await produceEmails(deps, event, session());
    expect(result).toMatchObject({ action: "enqueued", kind: "workout_completed", recipients: 2, created: 2, existing: 0 });
    expect(outbox().map((r) => r.recipient_id).sort()).toEqual([C, L]);
    expect(outbox()[0]).toMatchObject({
      kind: "workout_completed",
      subject_id: "s1",
      seq: 1,
      status: "pending",
      attempts: 0,
      due_at: iso(NOW.getTime() + WORKOUT_SETTLE_MS),
    });
  });

  it("writes ids and timings only: no note, no session name, no address, no figures", async () => {
    const { deps, db } = setup();
    await produceEmails(deps, SESSION_ROWS, session());
    const [write] = db.writes;
    expect(Object.keys(write.data ?? {}).sort()).toEqual(["attempts", "due_at", "kind", "recipient_id", "seq", "status", "subject_id"]);
    expect(JSON.stringify(write)).not.toMatch(/knee|grumpy|Heavy singles|5400|@/);
    // Server-only table: no session may read or write it.
    expect(write.permissions).toEqual([]);
    expect(write.tableId).toBe("email_outbox");
  });

  it("uses the deterministic row id, so a repeat is a 409", async () => {
    const { deps, db } = setup();
    await produceEmails(deps, SESSION_ROWS, session());
    expect(db.writes[0].rowId).toBe(outboxRowId({ kind: "workout_completed", subjectId: "s1", recipientId: C, seq: 1 }));
    expect(db.writes[0].rowId).toMatch(/^eo_[0-9a-f]{30}$/);
  });

  it("plans exactly once when both event spellings fire, and once more for every later update to the session", async () => {
    const { deps, outbox } = setup();
    expect(await produceEmails(deps, SESSION_DOCS, session())).toMatchObject({ created: 1, existing: 0 });
    expect(await produceEmails(deps, SESSION_ROWS, session())).toMatchObject({ created: 0, existing: 1 });
    // A rename or History edit of the finished session is one more update.
    expect(await produceEmails(deps, SESSION_ROWS, session({ name: "Renamed" }))).toMatchObject({ created: 0, existing: 1 });
    expect(outbox()).toHaveLength(1);
  });

  it("survives two executions racing for the same session", async () => {
    const { deps, outbox } = setup();
    const results = await Promise.all([produceEmails(deps, SESSION_DOCS, session()), produceEmails(deps, SESSION_ROWS, session())]);
    expect(results.every((r) => r.action === "enqueued")).toBe(true);
    expect(outbox()).toHaveLength(1);
  });

  it.each([
    ["a session that is not finished", session({ finished_at: null })],
    ["a forged session", session({ $permissions: POLICIES.sessions({ athleteId: "athlete_b" }) })],
    ["a finish from before the freshness limit (an old session edited)", session({ finished_at: iso(NOW.getTime() - SESSION_FRESH_MS - 60_000) })],
    ["a finish time well in the future", session({ finished_at: iso(NOW.getTime() + 60 * 60_000) })],
  ])("plans nothing for %s", async (_name, row) => {
    const { deps, db } = setup();
    expect(await produceEmails(deps, SESSION_ROWS, row)).toMatchObject({ action: "skip" });
    expect(db.writes).toEqual([]);
  });

  it("accepts a session finished offline and synced hours later", async () => {
    const { deps, outbox } = setup();
    await produceEmails(deps, SESSION_ROWS, session({ finished_at: minutesAgo(60 * 5) }));
    expect(outbox()).toHaveLength(1);
  });

  it.each([
    ["no link at all", []],
    ["only a revoked link", [link(C, A, "revoked")]],
    ["only a link for somebody else's athlete", [link(C, "athlete_b")]],
    ["only a self-coached link", [link(A, A)]],
  ])("plans nothing with %s", async (_name, links) => {
    const { deps, db } = setup({ links });
    expect(await produceEmails(deps, SESSION_ROWS, session())).toMatchObject({ action: "skip", reason: "no active coach to tell" });
    expect(db.writes).toEqual([]);
  });

  it.each([false, null, true, "throws", "gate-unset"] as const)("plans it whatever the consent (%s): it degrades at flush, it is not dropped", async (consent) => {
    const { deps, outbox } = setup({ consent });
    await produceEmails(deps, SESSION_ROWS, session());
    expect(outbox()).toHaveLength(1);
  });

  it("does not read the consent at all: email 3 never needs it at enqueue", async () => {
    const { deps, asked } = setup({ consent: false });
    await produceEmails(deps, SESSION_ROWS, session());
    expect(asked).toEqual([]);
  });
});

describe("clips ready (email 5)", () => {
  it.each([SET_UPDATE, SET_UPDATE_DOCS, SET_CREATE])("opens a batch per coach for the session, from %s", async (event) => {
    const { deps, outbox } = setup({ links: [link(C), link(L)] });
    const result = await produceEmails(deps, event, clipSet());
    expect(result).toMatchObject({ action: "enqueued", kind: "clips_ready", recipients: 2, created: 2 });
    expect(outbox().map((r) => [r.recipient_id, r.subject_id, r.seq, r.status])).toEqual([
      [C, "s1", 1, "pending"],
      [L, "s1", 1, "pending"],
    ]);
    expect(outbox()[0].due_at).toBe(iso(NOW.getTime() + CLIPS_QUIET_MS));
  });

  it("starts the window just before the clip, so the opener sits inside it", async () => {
    const { deps, outbox } = setup();
    await produceEmails(deps, SET_UPDATE, clipSet());
    // The clip file is what the flusher reads; its time is the lower bound.
    expect(Date.parse(outbox()[0].since as string)).toBe(Date.parse(minutesAgo(1)) - 1);
  });

  it("writes ids and timings only: no note, no exercise, no file id", async () => {
    const { deps, db } = setup();
    await produceEmails(deps, SET_UPDATE, clipSet());
    expect(JSON.stringify(db.writes[0].data)).not.toMatch(/felt heavy|ex_squat|file1/);
  });

  it("puts a second clip from the same workout in the open window, writing nothing", async () => {
    const { deps, db, outbox } = setup({ sets: [{ $id: "set1", athlete_id: A }, { $id: "set2", athlete_id: A }], files: { file1: minutesAgo(1), file2: minutesAgo(1) } });
    await produceEmails(deps, SET_UPDATE, clipSet());
    const writes = db.writes.length;
    const second = await produceEmails(deps, "databases.sticksnboulders.tables.sets.rows.set2.update", clipSet({ $id: "set2", video_file_id: "file2" }));
    expect(second).toMatchObject({ created: 0, existing: 1 });
    expect(db.writes).toHaveLength(writes);
    expect(outbox()).toHaveLength(1);
  });

  it("batches per workout: a clip from another session opens its own window", async () => {
    const { deps, outbox } = setup();
    await produceEmails(deps, SET_UPDATE, clipSet());
    await produceEmails(deps, SET_UPDATE, clipSet({ $id: "set9", session_id: "s2" }));
    expect(outbox().map((r) => r.subject_id).sort()).toEqual(["s1", "s2"]);
  });

  it("opens seq 2 from the previous window's cutoff once the first has gone out", async () => {
    const cutoff = minutesAgo(30);
    const { deps, outbox } = setup({
      outbox: [{ $id: outboxRowId({ kind: "clips_ready", subjectId: "s1", recipientId: C, seq: 1 }), kind: "clips_ready", subject_id: "s1", recipient_id: C, seq: 1, status: "sent", cutoff }],
    });
    await produceEmails(deps, SET_UPDATE, clipSet());
    const next = outbox().find((r) => r.seq === 2);
    expect(next).toMatchObject({ status: "pending", since: cutoff });
  });

  it.each(["sending", "skipped", "failed"])("also opens a new window after a %s one", async (status) => {
    const { deps, outbox } = setup({
      outbox: [{ $id: outboxRowId({ kind: "clips_ready", subjectId: "s1", recipientId: C, seq: 1 }), kind: "clips_ready", subject_id: "s1", recipient_id: C, seq: 1, status }],
    });
    await produceEmails(deps, SET_UPDATE, clipSet());
    expect(outbox().find((r) => r.seq === 2)).toMatchObject({ status: "pending" });
  });

  it("reads the newest window, not the oldest, to decide whether one is open", async () => {
    const mk = (seq: number, status: string) => ({
      $id: outboxRowId({ kind: "clips_ready", subjectId: "s1", recipientId: C, seq }),
      kind: "clips_ready",
      subject_id: "s1",
      recipient_id: C,
      seq,
      status,
    });
    // Oldest pending, newest sent: a read of the wrong end would see a window open and write nothing.
    const { deps, outbox } = setup({ outbox: [mk(1, "pending"), mk(2, "sent")] });
    await produceEmails(deps, SET_UPDATE, clipSet());
    expect(outbox().find((r) => r.seq === 3)).toMatchObject({ status: "pending" });
  });

  describe("an update is an upload only when the clip is new", () => {
    it("skips a set edit whose clip file is old", async () => {
      const { deps, db } = setup({ files: { file1: minutesAgo(60 * 24 * 7) } });
      expect(await produceEmails(deps, SET_UPDATE, clipSet())).toMatchObject({ action: "skip", reason: "set updated, clip is not new" });
      expect(db.writes).toEqual([]);
    });

    it("skips when the clip file cannot be read", async () => {
      const { deps, db } = setup({ files: {} });
      expect(await produceEmails(deps, SET_UPDATE, clipSet())).toMatchObject({ action: "skip" });
      expect(db.writes).toEqual([]);
    });

    it("does not ask for the file on a create, which is the upload", async () => {
      const { deps, outbox } = setup({ files: {} });
      await produceEmails(deps, SET_CREATE, clipSet());
      expect(outbox()).toHaveLength(1);
    });
  });

  describe("B2: consent", () => {
    // Only a WITHHELD athlete stops a row. Unknown, unreadable and an undeclared
    // gate are planned, and the flusher defers them and decides at send time.
    it.each([
      ["gate off", "gate-off", 1],
      ["gate undeclared", "gate-unset", 1],
      ["held", true, 1],
      ["withheld", false, 0],
      ["unknown", null, 1],
      ["unreadable", "throws", 1],
    ] as const)("%s plans %s batch(es)", async (_name, consent, rows) => {
      const { deps, outbox } = setup({ consent });
      const result = await produceEmails(deps, SET_UPDATE, clipSet());
      expect(outbox()).toHaveLength(rows);
      if (rows === 0) expect(result).toMatchObject({ action: "skip", reason: "athlete does not hold the health consent" });
    });

    it("asks about the athlete who owns the clip, and only with the gate on", async () => {
      const on = setup({ consent: true });
      await produceEmails(on.deps, SET_UPDATE, clipSet());
      expect(on.asked).toEqual([A]);
      for (const consent of ["gate-off", "gate-unset"] as const) {
        const off = setup({ consent });
        await produceEmails(off.deps, SET_UPDATE, clipSet());
        expect(off.asked).toEqual([]);
      }
    });
  });

  it.each([
    ["a forged set", clipSet({ $permissions: POLICIES.sets({ athleteId: "athlete_b" }) })],
    ["a set with no clip", clipSet({ video_file_id: "" })],
    ["a set with no session", clipSet({ session_id: "" })],
  ])("plans nothing for %s", async (_name, row) => {
    const { deps, db } = setup();
    expect(await produceEmails(deps, SET_UPDATE, row)).toMatchObject({ action: "skip" });
    expect(db.writes).toEqual([]);
  });

  it("plans nothing when the only link is revoked", async () => {
    const { deps, db } = setup({ links: [link(C, A, "revoked")] });
    expect(await produceEmails(deps, SET_UPDATE, clipSet())).toMatchObject({ action: "skip", reason: "no active coach to tell" });
    expect(db.writes).toEqual([]);
  });

  it("does not read the consent when there is nobody to tell", async () => {
    const { deps, asked } = setup({ links: [], consent: true });
    await produceEmails(deps, SET_UPDATE, clipSet());
    expect(asked).toEqual([]);
  });
});

describe("a coach's comment, to the athlete (emails 6 and 7b)", () => {
  it.each([COMMENT_ROWS, COMMENT_DOCS])("opens a 15-minute batch for the athlete, from %s", async (event) => {
    const { deps, outbox } = setup();
    const result = await produceEmails(deps, event, comment());
    expect(result).toMatchObject({ action: "enqueued", kind: "thread", recipients: 1, created: 1 });
    expect(outbox()).toHaveLength(1);
    expect(outbox()[0]).toMatchObject({
      kind: "thread",
      recipient_id: A,
      subject_id: "set1",
      seq: 1,
      status: "pending",
      due_at: iso(NOW.getTime() + THREAD_WINDOW_MS),
    });
  });

  it("stores no comment text: the flusher fetches it at send time", async () => {
    const { deps, db } = setup();
    await produceEmails(deps, COMMENT_ROWS, comment());
    expect(JSON.stringify(db.writes)).not.toMatch(/Brace earlier|Secret coaching/);
    expect(Object.keys(db.writes[0].data ?? {})).not.toContain("body");
  });

  it("keeps the opening comment inside its own window", async () => {
    const { deps, outbox } = setup();
    await produceEmails(deps, COMMENT_ROWS, comment());
    expect(Date.parse(outbox()[0].since as string)).toBe(Date.parse(minutesAgo(1)) - 1);
  });

  it("treats the opening comment and a reply the same way: one batch per thread and recipient", async () => {
    const { deps, outbox } = setup();
    await produceEmails(deps, COMMENT_ROWS, comment());
    const second = await produceEmails(deps, COMMENT_ROWS, comment({ $id: "c3", parent_id: "c1", body: "And drive" }));
    expect(second).toMatchObject({ created: 0, existing: 1 });
    expect(outbox()).toHaveLength(1);
  });

  it("opens a new window for a comment that lands after the first has been sent", async () => {
    const cutoff = minutesAgo(20);
    const { deps, outbox } = setup({
      outbox: [{ $id: outboxRowId({ kind: "thread", subjectId: "set1", recipientId: A, seq: 1 }), kind: "thread", subject_id: "set1", recipient_id: A, seq: 1, status: "sent", cutoff }],
    });
    await produceEmails(deps, COMMENT_ROWS, comment());
    expect(outbox().find((r) => r.seq === 2)).toMatchObject({ status: "pending", since: cutoff });
  });

  it("a duplicate event for a comment already emailed opens only an empty window, which the flusher skips as empty", async () => {
    // The cutoff is the newest comment seen, so the duplicate sits at or before it.
    const cutoff = minutesAgo(1);
    const { deps, outbox } = setup({
      outbox: [{ $id: outboxRowId({ kind: "thread", subjectId: "set1", recipientId: A, seq: 1 }), kind: "thread", subject_id: "set1", recipient_id: A, seq: 1, status: "sent", cutoff }],
    });
    await produceEmails(deps, COMMENT_ROWS, comment({ $createdAt: cutoff }));
    const next = outbox().find((r) => r.seq === 2);
    expect(next?.since).toBe(cutoff);
  });

  it("survives both spellings racing for one comment", async () => {
    const { deps, outbox } = setup();
    const results = await Promise.all([produceEmails(deps, COMMENT_ROWS, comment()), produceEmails(deps, COMMENT_DOCS, comment())]);
    expect(results.every((r) => r.action === "enqueued")).toBe(true);
    expect(outbox()).toHaveLength(1);
  });

  it("batches separately per set thread", async () => {
    const { deps, outbox } = setup({ sets: [{ $id: "set1", athlete_id: A }, { $id: "set2", athlete_id: A }] });
    await produceEmails(deps, COMMENT_ROWS, comment());
    await produceEmails(deps, COMMENT_ROWS, comment({ $id: "c9", set_id: "set2" }));
    expect(outbox().map((r) => r.subject_id).sort()).toEqual(["set1", "set2"]);
  });

  it("emails the athlete only: a second coach's comment never goes to the first coach", async () => {
    const { deps, outbox } = setup({ links: [link(C), link(L)] });
    await produceEmails(deps, COMMENT_ROWS, comment({ author_id: L, $permissions: POLICIES.set_comments({ athleteId: A, authorId: L }) }));
    expect(outbox().map((r) => r.recipient_id)).toEqual([A]);
  });

  it.each([false, null, "throws", true, "gate-unset"] as const)("an opening comment (6) degrades, so it is planned whatever the consent (%s), and never reads it", async (consent) => {
    const { deps, outbox, asked } = setup({ consent });
    await produceEmails(deps, COMMENT_ROWS, comment());
    expect(outbox()).toHaveLength(1);
    expect(asked).toEqual([]);
  });

  describe("a coach's reply (7b) follows the 7a rule (Mackey F2)", () => {
    const reply = (over: Record<string, unknown> = {}) => comment({ $id: "c2", parent_id: "c0", ...over });

    it.each([
      ["gate off", "gate-off", 1],
      ["gate undeclared", "gate-unset", 1],
      ["held", true, 1],
      ["withheld", false, 0],
      ["unknown", null, 1],
      ["unreadable", "throws", 1],
    ] as const)("%s plans %s batch(es)", async (_name, consent, rows) => {
      const { deps, outbox } = setup({ consent });
      const result = await produceEmails(deps, COMMENT_ROWS, reply());
      expect(outbox()).toHaveLength(rows);
      if (rows === 0) expect(result).toMatchObject({ action: "skip", reason: "athlete does not hold the health consent" });
    });

    it("asks about the athlete the thread belongs to, and only with the gate on", async () => {
      const on = setup({ consent: true });
      await produceEmails(on.deps, COMMENT_ROWS, reply());
      expect(on.asked).toEqual([A]);
      const off = setup({ consent: "gate-off" });
      await produceEmails(off.deps, COMMENT_ROWS, reply());
      expect(off.asked).toEqual([]);
    });
  });

  describe("guards", () => {
    it("sends nothing for a coach whose link was revoked: a late comment from a former coach", async () => {
      const { deps, db } = setup({ links: [link(C, A, "revoked")] });
      expect(await produceEmails(deps, COMMENT_ROWS, comment())).toMatchObject({ action: "skip", reason: "author has no active link to the athlete" });
      expect(db.writes).toEqual([]);
    });

    it("sends nothing for an author with no link at all", async () => {
      const { deps, db } = setup({ links: [] });
      await produceEmails(deps, COMMENT_ROWS, comment({ author_id: "stranger", $permissions: POLICIES.set_comments({ athleteId: A, authorId: "stranger" }) }));
      expect(db.writes).toEqual([]);
    });

    it("sends nothing when the only active link is to a different coach or athlete", async () => {
      const { deps, db } = setup({ links: [link(L), link(C, "athlete_b")] });
      await produceEmails(deps, COMMENT_ROWS, comment());
      expect(db.writes).toEqual([]);
    });

    it("asks the link table for this coach and this athlete, active only", async () => {
      const { deps, db } = setup();
      await produceEmails(deps, COMMENT_ROWS, comment());
      expect(db.lists.filter((l) => l.tableId === "coach_athlete_links")).toEqual([{ tableId: "coach_athlete_links", where: { athlete_id: A, coach_id: C, status: "active" } }]);
    });

    it("sends nothing for a forged comment", async () => {
      const { deps, db } = setup();
      const forged = comment({ $permissions: POLICIES.set_comments({ athleteId: A, authorId: "intruder" }) });
      expect(await produceEmails(deps, COMMENT_ROWS, forged)).toMatchObject({ action: "skip" });
      expect(db.writes).toEqual([]);
    });

    it("sends nothing for a comment that names an athlete who does not own the set", async () => {
      const { deps, db } = setup({ sets: [{ $id: "set1", athlete_id: "athlete_b" }] });
      expect(await produceEmails(deps, COMMENT_ROWS, comment())).toMatchObject({ action: "skip", reason: expect.stringMatching(/does not own the set/) });
      expect(db.writes).toEqual([]);
    });

    it("sends nothing for a comment on a set that is not there", async () => {
      const { deps, db } = setup({ sets: [] });
      expect(await produceEmails(deps, COMMENT_ROWS, comment())).toMatchObject({ action: "skip" });
      expect(db.writes).toEqual([]);
    });

    it("never emails a coach about their own comment, even when they are also the athlete", async () => {
      // A coach commenting on their own set: author and athlete are one person.
      const own = comment({ author_id: C, athlete_id: C, $permissions: POLICIES.set_comments({ athleteId: C, authorId: C }) });
      const { deps, db } = setup({ links: [link(C, C), link(L, C)], sets: [{ $id: "set1", athlete_id: C }] });
      const result = await produceEmails(deps, COMMENT_ROWS, own);
      // Their coach Louis hears an athlete's reply; they themselves hear nothing.
      expect(db.writes.map((w) => w.data?.recipient_id)).toEqual([L]);
      expect(result).toMatchObject({ recipients: 1 });
    });

    it("never emails a self-coached athlete about their own reply", async () => {
      const { deps, db } = setup({ links: [link(A, A)] });
      expect(await produceEmails(deps, COMMENT_ROWS, athleteReply())).toMatchObject({ action: "skip", reason: "no active coach to tell" });
      expect(db.writes).toEqual([]);
    });
  });
});

describe("an athlete's reply, to the coaches (email 7a)", () => {
  it("opens a batch for every active coach and no one else", async () => {
    const { deps, outbox } = setup({ links: [link(C), link(L), link("coach_former", A, "revoked"), link("coach_x", "athlete_b")] });
    const result = await produceEmails(deps, COMMENT_ROWS, athleteReply());
    expect(result).toMatchObject({ action: "enqueued", kind: "thread", recipients: 2, created: 2 });
    expect(outbox().map((r) => r.recipient_id).sort()).toEqual([C, L]);
    expect(outbox().every((r) => r.subject_id === "set1" && r.seq === 1)).toBe(true);
  });

  it("stores no reply text", async () => {
    const { deps, db } = setup();
    await produceEmails(deps, COMMENT_ROWS, athleteReply());
    expect(JSON.stringify(db.writes)).not.toMatch(/sore|private words/);
  });

  describe("B2: consent", () => {
    it.each([
      ["gate off", "gate-off", 1],
      ["gate undeclared", "gate-unset", 1],
      ["held", true, 1],
      ["withheld", false, 0],
      ["unknown", null, 1],
      ["unreadable", "throws", 1],
    ] as const)("%s plans %s batch(es)", async (_name, consent, rows) => {
      const { deps, outbox } = setup({ consent });
      const result = await produceEmails(deps, COMMENT_ROWS, athleteReply());
      expect(outbox()).toHaveLength(rows);
      // Not even a count: nothing at all is planned for a withheld athlete.
      if (rows === 0) expect(result).toMatchObject({ action: "skip", reason: "athlete does not hold the health consent" });
    });

    it("asks about the athlete who wrote the reply", async () => {
      const { deps, asked } = setup({ consent: true });
      await produceEmails(deps, COMMENT_ROWS, athleteReply());
      expect(asked).toEqual([A]);
    });
  });

  it("sends nothing for a forged reply", async () => {
    const { deps, db } = setup();
    await produceEmails(deps, COMMENT_ROWS, athleteReply({ $permissions: POLICIES.set_comments({ athleteId: A, authorId: "intruder" }) }));
    expect(db.writes).toEqual([]);
  });
});

describe("what is never an email", () => {
  it.each([
    ["a comment update", "databases.sticksnboulders.tables.set_comments.rows.c1.update", comment()],
    ["a comment delete", "databases.sticksnboulders.tables.set_comments.rows.c1.delete", comment()],
    ["a session create", "databases.sticksnboulders.tables.sessions.rows.s1.create", session()],
    ["a session delete", "databases.sticksnboulders.tables.sessions.rows.s1.delete", session()],
    ["a sick day", "databases.sticksnboulders.tables.sick_days.rows.k1.create", { $id: "k1", $tableId: "sick_days", athlete_id: A }],
    ["a reaction", "databases.sticksnboulders.tables.comment_reactions.rows.r1.create", { $id: "r1", $tableId: "comment_reactions" }],
  ])("%s", async (_name, event, row) => {
    const { deps, db } = setup();
    expect(await produceEmails(deps, event, row as Record<string, unknown>)).toMatchObject({ action: "skip" });
    expect(db.writes).toEqual([]);
  });
});

describe("failures are the caller's to log", () => {
  it("propagates an outbox write failure, so the Function can log it and still answer 200", async () => {
    const { deps } = setup();
    deps.write = {
      ...deps.write,
      writer: {
        ...deps.write.writer,
        createRow: async () => {
          throw Object.assign(new Error("create email_outbox/eo_x: 404 table not found"), { code: 404 });
        },
      },
    };
    await expect(produceEmails(deps, SESSION_ROWS, session())).rejects.toThrow(/404/);
  });

  it("treats a 409 as already planned, never as a failure", async () => {
    const { deps } = setup();
    deps.write = {
      ...deps.write,
      writer: {
        ...deps.write.writer,
        createRow: async () => {
          throw Object.assign(new Error("exists"), { code: 409 });
        },
      },
    };
    expect(await produceEmails(deps, SESSION_ROWS, session())).toMatchObject({ action: "enqueued", created: 0, existing: 1 });
  });
});

describe("what the producer path never touches", () => {
  // Design A0 and C3: the Function stays out of address handling and out of
  // sending. A widened key or an imported mailer would be a different design.
  const sources = ["lib/email/producers/produce.ts", "lib/email/producers/enqueue.ts", "lib/push/email-event.ts", "functions/notify/src/main.ts"];

  it.each(sources)("%s reads no address and holds no mailer", (file) => {
    const text = readFileSync(file, "utf8");
    expect(text).not.toMatch(/RESEND|createResendMailer|lib\/marketing\/email/);
    expect(text).not.toMatch(/\/users\b|Users\.(get|list)|users\.read/);
  });
});
