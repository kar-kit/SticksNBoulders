import { POLICIES } from "@/appwrite/documents/policy";
import { classifyEmailEvent } from "./email-event";

const A = "athlete_a";
const C = "coach_c";

const sessionRow = (over: Record<string, unknown> = {}) => ({
  $id: "s1",
  $tableId: "sessions",
  athlete_id: A,
  finished_at: "2026-12-11T10:00:00.000Z",
  notes: "knee felt grumpy",
  name: "Heavy singles",
  $permissions: POLICIES.sessions({ athleteId: A }),
  ...over,
});

const setRow = (over: Record<string, unknown> = {}) => ({
  $id: "set1",
  $tableId: "sets",
  athlete_id: A,
  session_id: "s1",
  video_file_id: "file1",
  $updatedAt: "2026-12-11T10:05:00.000Z",
  $permissions: POLICIES.sets({ athleteId: A }),
  ...over,
});

const commentRow = (over: Record<string, unknown> = {}) => ({
  $id: "c1",
  $tableId: "set_comments",
  set_id: "set1",
  athlete_id: A,
  author_id: C,
  body: "Brace earlier",
  parent_id: null,
  $createdAt: "2026-12-11T10:10:00.000Z",
  $permissions: POLICIES.set_comments({ athleteId: A, authorId: C }),
  ...over,
});

const SESSION_UPDATE_DOCS = "databases.sticksnboulders.collections.sessions.documents.s1.update";
const SESSION_UPDATE_ROWS = "databases.sticksnboulders.tables.sessions.rows.s1.update";

describe("classifyEmailEvent: a finished session", () => {
  it.each([SESSION_UPDATE_DOCS, SESSION_UPDATE_ROWS])("is a workout, from %s", (event) => {
    expect(classifyEmailEvent(event, sessionRow())).toEqual({
      kind: "workout",
      athleteId: A,
      sessionId: "s1",
      finishedAt: "2026-12-11T10:00:00.000Z",
    });
  });

  it("reads the table from either id the row carries", () => {
    expect(classifyEmailEvent(SESSION_UPDATE_DOCS, sessionRow({ $tableId: undefined, $collectionId: "sessions" })).kind).toBe("workout");
  });

  it("carries no note and no name: the event is ids and a time", () => {
    const out = classifyEmailEvent(SESSION_UPDATE_ROWS, sessionRow());
    expect(JSON.stringify(out)).not.toMatch(/knee|grumpy|Heavy singles/);
  });

  it.each([
    ["a session still being logged", sessionRow({ finished_at: null })],
    ["a finish time that is not a date", sessionRow({ finished_at: "yesterday-ish" })],
    ["a session with no athlete", sessionRow({ athlete_id: "" })],
  ])("skips %s", (_name, row) => {
    expect(classifyEmailEvent(SESSION_UPDATE_ROWS, row).kind).toBe("skip");
  });

  it("skips a forged session: validate-row is about to delete it", () => {
    const forged = sessionRow({ $permissions: POLICIES.sessions({ athleteId: "athlete_b" }) });
    expect(classifyEmailEvent(SESSION_UPDATE_ROWS, forged)).toMatchObject({ kind: "skip", reason: expect.stringMatching(/authorship/) });
  });

  it("skips a create and a delete: only finishing is an update", () => {
    expect(classifyEmailEvent("databases.sticksnboulders.tables.sessions.rows.s1.create", sessionRow()).kind).toBe("skip");
    expect(classifyEmailEvent("databases.sticksnboulders.tables.sessions.rows.s1.delete", sessionRow()).kind).toBe("skip");
  });
});

describe("classifyEmailEvent: a clip", () => {
  it("batches by the set's session, and says an update must prove the clip is new", () => {
    expect(classifyEmailEvent("databases.sticksnboulders.tables.sets.rows.set1.update", setRow())).toMatchObject({
      kind: "clip",
      athleteId: A,
      setId: "set1",
      sessionId: "s1",
      videoFileId: "file1",
      needsFreshFile: true,
    });
    expect(classifyEmailEvent("databases.sticksnboulders.collections.sets.documents.set1.create", setRow())).toMatchObject({
      kind: "clip",
      needsFreshFile: false,
    });
  });

  it.each([
    ["a set with no clip", setRow({ video_file_id: "" })],
    ["a set with no session, which cannot be batched", setRow({ session_id: "" })],
    ["a set with no athlete", setRow({ athlete_id: "" })],
    ["a forged set", setRow({ $permissions: POLICIES.sets({ athleteId: "athlete_b" }) })],
  ])("skips %s", (_name, row) => {
    expect(classifyEmailEvent("databases.sticksnboulders.tables.sets.rows.set1.update", row).kind).toBe("skip");
  });

  it("skips a set delete", () => {
    expect(classifyEmailEvent("databases.sticksnboulders.tables.sets.rows.set1.delete", setRow()).kind).toBe("skip");
  });
});

describe("classifyEmailEvent: a comment", () => {
  const CREATE = "databases.sticksnboulders.tables.set_comments.rows.c1.create";

  it("is a thread item, with no body", () => {
    const out = classifyEmailEvent(CREATE, commentRow());
    expect(out).toEqual({
      kind: "thread",
      athleteId: A,
      authorId: C,
      setId: "set1",
      commentId: "c1",
      isReply: false,
      createdAt: "2026-12-11T10:10:00.000Z",
    });
    expect(JSON.stringify(out)).not.toContain("Brace earlier");
  });

  it("says a reply is a reply by its parent", () => {
    expect(classifyEmailEvent(CREATE, commentRow({ parent_id: "c0" }))).toMatchObject({ kind: "thread", isReply: true });
  });

  it("falls back to created_at when the row has no $createdAt", () => {
    const row = commentRow({ $createdAt: undefined, created_at: "2026-12-11T09:00:00.000Z" });
    expect(classifyEmailEvent(CREATE, row)).toMatchObject({ createdAt: "2026-12-11T09:00:00.000Z" });
  });

  it("skips a forged comment, a comment missing an id, and an update or delete", () => {
    expect(classifyEmailEvent(CREATE, commentRow({ $permissions: POLICIES.set_comments({ athleteId: A, authorId: "intruder" }) })).kind).toBe("skip");
    expect(classifyEmailEvent(CREATE, commentRow({ set_id: "" })).kind).toBe("skip");
    expect(classifyEmailEvent(CREATE.replace(".create", ".update"), commentRow()).kind).toBe("skip");
    expect(classifyEmailEvent(CREATE.replace(".create", ".delete"), commentRow()).kind).toBe("skip");
  });
});

describe("classifyEmailEvent: everything else", () => {
  it.each(["comment_reactions", "set_reviews", "sick_days", "bodyweight_entries", "profiles", ""])("never emails for %s", (table) => {
    expect(classifyEmailEvent("databases.sticksnboulders.tables.x.rows.r.create", { $id: "r", $tableId: table })).toMatchObject({ kind: "skip" });
  });
});
