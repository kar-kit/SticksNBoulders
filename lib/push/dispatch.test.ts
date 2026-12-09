import { POLICIES } from "@/appwrite/documents/policy";
import { deliver, outcomeFor, targetOf, type PushTarget, type Send } from "./deliver";
import { dispatch } from "./dispatch";
import { testMessage, type PushMessage } from "./message";
import { fakeTables } from "./test-kit";

const A = "athlete_a";
const C = "coach_c";
const L = "coach_louis";
const NOW = new Date("2026-11-04T12:00:00Z");
const JUST_NOW = new Date(NOW.getTime() - 20_000).toISOString();
const LAST_WEEK = new Date(NOW.getTime() - 7 * 24 * 60 * 60_000).toISOString();

const device = (id: string, userId: string, over: Record<string, unknown> = {}) => ({
  $id: id,
  user_id: userId,
  endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
  p256dh: "B".repeat(87),
  auth: "a".repeat(22),
  notify_clips: true,
  notify_replies: true,
  ...over,
});

const set = (over: Record<string, unknown> = {}) => ({
  $id: "set1",
  $tableId: "sets",
  $databaseId: "sticksnboulders",
  athlete_id: A,
  exercise_id: "ex_squat",
  video_file_id: "file1",
  $permissions: POLICIES.sets({ athleteId: A }),
  ...over,
});

const reply = (over: Record<string, unknown> = {}) => ({
  $id: "c1",
  $tableId: "set_comments",
  set_id: "set1",
  athlete_id: A,
  author_id: A,
  parent_id: "c0",
  body: "Felt good",
  $permissions: POLICIES.set_comments({ athleteId: A, authorId: A }),
  ...over,
});

const UPDATE = "databases.sticksnboulders.collections.sets.documents.set1.update";
const CREATE = "databases.sticksnboulders.tables.sets.rows.set1.create";
const COMMENT = "databases.sticksnboulders.collections.set_comments.documents.c1.create";

function setup(opts: { links?: Array<Record<string, unknown>>; devices?: Array<Record<string, unknown>>; status?: Record<string, number> } = {}) {
  const db = fakeTables(
    {
      coach_athlete_links: (opts.links ?? [{ $id: "l1", coach_id: C, athlete_id: A, status: "active" }]).map((l, i) => ({ $id: `l${i}`, ...l })),
      push_subscriptions: opts.devices ?? [device("phone", C)],
      profiles: [{ $id: A, display_name: "Joey" }],
      exercises: [{ $id: "ex_squat", name: "Squat" }],
    },
    { file1: JUST_NOW, old: LAST_WEEK },
  );
  const sent: Array<{ target: PushTarget; message: PushMessage }> = [];
  const send: Send = async (target, payload) => {
    sent.push({ target, message: JSON.parse(payload) as PushMessage });
    return { statusCode: opts.status?.[target.rowId] ?? 201 };
  };
  const deps = { reader: db.reader, write: db.write(NOW), send, now: () => NOW, log: () => {} };
  return { db, sent, deps };
}

describe("dispatch: a clip", () => {
  it("tells the athlete's coach, on every device that wants clips", async () => {
    const { sent, deps } = setup({ devices: [device("phone", C), device("laptop", C), device("muted", C, { notify_clips: false })] });
    const result = await dispatch(deps, UPDATE, set());
    expect(result).toMatchObject({ action: "sent", kind: "clip", recipients: 1, devices: 2, delivered: 2 });
    expect(sent.map((s) => s.target.rowId).sort()).toEqual(["laptop", "phone"]);
    expect(sent[0].message).toMatchObject({ title: "Joey uploaded a clip", body: "Squat · ready to review", tag: `clips:${A}`, key: "set1:file1" });
  });

  it("tells every active coach, and only them", async () => {
    const { sent, deps } = setup({
      links: [
        { coach_id: C, athlete_id: A, status: "active" },
        { coach_id: L, athlete_id: A, status: "active" },
        { coach_id: "coach_former", athlete_id: A, status: "revoked" },
      ],
      devices: [device("c", C), device("l", L), device("f", "coach_former"), device("stranger", "user_x")],
    });
    await dispatch(deps, UPDATE, set());
    expect(sent.map((s) => s.target.userId).sort()).toEqual([C, L]);
  });

  it("does not buzz for an edit to a set whose clip is old", async () => {
    const { sent, deps } = setup();
    expect(await dispatch(deps, UPDATE, set({ video_file_id: "old" }))).toEqual({ action: "skip", reason: "set updated, clip is not new" });
    expect(sent).toEqual([]);
  });

  it("does not need the file check for a set created with its clip", async () => {
    const { sent, deps } = setup();
    await dispatch(deps, CREATE, set({ video_file_id: "old" }));
    expect(sent).toHaveLength(1);
  });

  it("never notifies a self-coached athlete about their own clip", async () => {
    const { sent, deps } = setup({ links: [{ coach_id: A, athlete_id: A, status: "active" }], devices: [device("own", A)] });
    expect(await dispatch(deps, UPDATE, set())).toEqual({ action: "skip", reason: "no active coach to tell" });
    expect(sent).toEqual([]);
  });

  it("says so when no coach device wants it", async () => {
    const { deps } = setup({ devices: [device("muted", C, { notify_clips: false })] });
    expect(await dispatch(deps, UPDATE, set())).toMatchObject({ action: "skip" });
  });
});

describe("dispatch: a reply", () => {
  it("tells the coach, with the reply as the body", async () => {
    const { sent, deps } = setup();
    const result = await dispatch(deps, COMMENT, reply());
    expect(result).toMatchObject({ action: "sent", kind: "reply" });
    expect(sent[0].message).toMatchObject({ title: "Joey replied", body: "Felt good", key: "c1", tag: `replies:${A}` });
  });

  it("respects the replies switch", async () => {
    const { sent, deps } = setup({ devices: [device("phone", C, { notify_replies: false })] });
    await dispatch(deps, COMMENT, reply());
    expect(sent).toEqual([]);
  });

  it("never tells the coach about their own comment", async () => {
    const { sent, deps } = setup();
    await dispatch(deps, COMMENT, reply({ author_id: C, $permissions: POLICIES.set_comments({ athleteId: A, authorId: C }) }));
    expect(sent).toEqual([]);
  });

  it("never fires on a reaction", async () => {
    const { sent, deps } = setup();
    const reaction = { $id: "r1", $tableId: "comment_reactions", athlete_id: A, author_id: A, emoji: "👍" };
    await dispatch(deps, "databases.sticksnboulders.tables.comment_reactions.rows.r1.create", reaction);
    expect(sent).toEqual([]);
  });

  it("works without a profile name", async () => {
    const { db, sent, deps } = setup();
    db.tables.profiles = [];
    await dispatch(deps, COMMENT, reply());
    expect(sent[0].message.title).toBe("Your athlete replied");
  });
});

const sick = (over: Record<string, unknown> = {}) => ({
  $id: "sk-1",
  $tableId: "sick_days",
  $databaseId: "sticksnboulders",
  athlete_id: A,
  starts_on: "2026-11-27",
  ends_on: "2026-11-28",
  note: "Flu, back Thursday",
  $permissions: POLICIES.sick_days({ athleteId: A }),
  ...over,
});
const SICK = "databases.sticksnboulders.tables.sick_days.rows.sk-1.create";

describe("dispatch: calling in sick (F31)", () => {
  it("tells the athlete's coach, with the days and no note", async () => {
    const { sent, deps } = setup();
    const result = await dispatch(deps, SICK, sick());
    expect(result).toMatchObject({ action: "sent", kind: "sick", recipients: 1, devices: 1, delivered: 1 });
    expect(sent[0].message).toMatchObject({
      title: "Joey is not training",
      body: "Fri 27 Nov to Sat 28 Nov",
      tag: `sick:${A}`,
      key: "sk-1",
      url: `/coach/athletes/${A}`,
      groupUrl: "/coach/roster",
    });
    expect(JSON.stringify(sent[0].message)).not.toContain("Flu");
  });

  it("says one day as one day", async () => {
    const { sent, deps } = setup();
    await dispatch(deps, SICK, sick({ ends_on: "2026-11-27" }));
    expect(sent[0].message.body).toBe("Fri 27 Nov");
  });

  it("tells every active coach and only them, never an unlinked or former one", async () => {
    const { sent, deps } = setup({
      links: [
        { coach_id: C, athlete_id: A, status: "active" },
        { coach_id: L, athlete_id: A, status: "active" },
        { coach_id: "coach_former", athlete_id: A, status: "revoked" },
      ],
      devices: [device("c", C), device("l", L), device("f", "coach_former"), device("stranger", "user_x")],
    });
    await dispatch(deps, SICK, sick());
    expect(sent.map((s) => s.target.userId).sort()).toEqual([C, L]);
  });

  it("does not tell an athlete who coaches themselves, or one with no coach", async () => {
    const own = setup({ links: [{ coach_id: A, athlete_id: A, status: "active" }], devices: [device("own", A)] });
    expect(await dispatch(own.deps, SICK, sick())).toEqual({ action: "skip", reason: "no active coach to tell" });
    const none = setup({ links: [] });
    expect(await dispatch(none.deps, SICK, sick())).toEqual({ action: "skip", reason: "no active coach to tell" });
    expect([...own.sent, ...none.sent]).toEqual([]);
  });

  it("is not switched off by muting clips and replies: a coach must still hear an athlete is ill", async () => {
    const { sent, deps } = setup({ devices: [device("phone", C, { notify_clips: false, notify_replies: false })] });
    await dispatch(deps, SICK, sick());
    expect(sent).toHaveLength(1);
  });

  it("says so when the coach has no device on", async () => {
    const { sent, deps } = setup({ devices: [] });
    expect(await dispatch(deps, SICK, sick())).toEqual({ action: "skip", reason: "no coach device is on" });
    expect(sent).toEqual([]);
  });

  it("never fires for a forged call-in, an update or a delete", async () => {
    const { sent, deps } = setup();
    await dispatch(deps, SICK, sick({ $permissions: ['read("users")', 'update("user:user_x")'] }));
    await dispatch(deps, "databases.sticksnboulders.tables.sick_days.rows.sk-1.update", sick());
    await dispatch(deps, "databases.sticksnboulders.tables.sick_days.rows.sk-1.delete", sick());
    expect(sent).toEqual([]);
  });

  it("works without a profile name", async () => {
    const { sent, deps } = setup();
    deps.reader.getRow = async () => null;
    await dispatch(deps, SICK, sick());
    expect(sent[0].message.title).toBe("Your athlete is not training");
  });
});

describe("dispatch: cleanup", () => {
  it("removes a device the push service says is gone, keeps one that merely failed, and stamps the one that worked", async () => {
    const { db, deps } = setup({
      devices: [device("gone404", C), device("gone410", C), device("flaky", C), device("fine", C)],
      status: { gone404: 404, gone410: 410, flaky: 503 },
    });
    const result = await dispatch(deps, UPDATE, set());
    expect(result).toMatchObject({ delivered: 1, removed: 2, failed: 1 });
    expect(db.tables.push_subscriptions.map((r) => r.$id).sort()).toEqual(["fine", "flaky"]);
    const stamp = db.writes.find((w) => w.op === "update" && w.rowId === "fine")!;
    expect(stamp.data).toEqual({ last_success_at: NOW.toISOString() });
    expect(stamp.permissions).toEqual(POLICIES.push_subscriptions({ userId: C }));
  });
});

describe("deliver", () => {
  it("maps push service answers to what happens to the row", () => {
    expect(outcomeFor(201)).toBe("delivered");
    expect(outcomeFor(404)).toBe("gone");
    expect(outcomeFor(410)).toBe("gone");
    for (const code of [0, 400, 403, 413, 429, 500]) expect(outcomeFor(code), String(code)).toBe("failed");
  });

  it("counts a send that throws as failed and keeps the row", async () => {
    const db = fakeTables({ push_subscriptions: [device("phone", C)] });
    const target = targetOf(device("phone", C))!;
    const result = await deliver(
      { send: async () => Promise.reject(new Error("ECONNRESET")), write: db.write(NOW), log: () => {} },
      [target],
      testMessage(NOW),
    );
    expect(result).toEqual({ delivered: 0, removed: 0, failed: 1 });
    expect(db.tables.push_subscriptions).toHaveLength(1);
  });

  it("does not fail the send when the bookkeeping does", async () => {
    const db = fakeTables({ push_subscriptions: [] });
    const result = await deliver({ send: async () => ({ statusCode: 201 }), write: db.write(NOW), log: () => {} }, [targetOf(device("ghost", C))!], testMessage(NOW));
    expect(result.delivered).toBe(1);
  });

  it("will not target a row missing a field", () => {
    expect(targetOf({ ...device("x", C), auth: "" })).toBeNull();
  });
});


describe("dispatch and the health-consent gate (B1)", () => {
  it("without the gate (HEALTH_CONSENT_GATE off) a clip notifies exactly as before", async () => {
    const { deps, sent } = setup();
    const result = await dispatch(deps, CREATE, set());
    expect(result).toMatchObject({ action: "sent", kind: "clip" });
    expect(sent).toHaveLength(1);
  });

  it("with the gate on and the consent held, a clip notifies", async () => {
    const { deps, sent } = setup();
    const asked: string[] = [];
    const result = await dispatch({ ...deps, healthConsent: async (id) => (asked.push(id), true) }, CREATE, set());
    expect(result).toMatchObject({ action: "sent" });
    expect(asked).toEqual([A]);
    expect(sent).toHaveLength(1);
  });

  it("with the gate on and the consent not held, a clip sends nothing and reads no links or devices", async () => {
    const { deps, sent, db } = setup();
    const result = await dispatch({ ...deps, healthConsent: async () => false }, CREATE, set());
    expect(result).toEqual({ action: "skip", reason: "athlete does not hold the health consent" });
    expect(sent).toEqual([]);
    expect(db.lists.map((l) => l.tableId)).toEqual([]);
  });

  it("a consent that could not be read does not stop a clip notification, which carries no health text", async () => {
    const { deps, sent } = setup();
    await dispatch({ ...deps, healthConsent: async () => null }, CREATE, set());
    expect(sent).toHaveLength(1);
  });

  it("an athlete's reply is hidden from the coach while the consent is not held, so it is not announced either", async () => {
    const { deps, sent } = setup();
    const asked = vi.fn(async () => false);
    const result = await dispatch({ ...deps, healthConsent: asked }, COMMENT, reply());
    expect(asked).toHaveBeenCalled();
    expect(result).toMatchObject({ action: "skip" });
    expect(sent).toHaveLength(0);
  });

  it("an athlete's reply notifies as before when the consent is held", async () => {
    const { deps, sent } = setup();
    await dispatch({ ...deps, healthConsent: async () => true }, COMMENT, reply());
    expect(sent).toHaveLength(1);
  });

  it("an athlete's reply is not sent when the consent cannot be read: it carries the athlete's own words (round-2 L2)", async () => {
    const { deps, sent } = setup();
    const result = await dispatch({ ...deps, healthConsent: async () => null }, COMMENT, reply());
    expect(result).toMatchObject({ action: "skip", reason: expect.stringContaining("could not be read") });
    expect(sent).toHaveLength(0);
  });
});
