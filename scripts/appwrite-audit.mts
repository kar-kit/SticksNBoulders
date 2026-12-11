/**
 * The permission audit. Run it before each phase ships.
 *
 *   npm run appwrite:audit
 *
 * Creates five real roles against the live instance -- athlete A, A's linked
 * coach, an unlinked coach, an unrelated athlete B, and a client with no
 * session at all -- and for every table and bucket asserts who can read,
 * create, update and delete A's data. Prints a pass/fail matrix and exits
 * non-zero on any failure.
 *
 * Why it exists in this shape: `appwrite:probe` wrote every row with the admin
 * key and only READ through user sessions, so it passed 19/19 while no athlete
 * could write anything at all (PR #8). So here:
 *
 *   - Every legitimate write goes through a genuine user session and the real
 *     write helper (appwrite/documents/write.ts), or -- for the server-only
 *     tables -- through the real route handler, called with a real JWT.
 *   - Every refusal is attempted the way an attacker would: raw calls, the
 *     strongest permissions the attacker is able to stamp, no helper to stop
 *     them.
 *   - Resources are discovered from the schema-as-code AND the live instance,
 *     and anything without a rule in appwrite/audit/rules.ts fails the run.
 *
 * Since 6 Oct 2026 a forgery Appwrite accepts is judged twice: it counts as
 * refused only if no reader trusts it (appwrite/documents/provenance.ts), and
 * the validate-row Function must then delete it within a bounded wait.
 *
 * Safe to run against a shared instance. It creates its own uniquely named
 * fixture users (under example.com, so e2e:prune recognises a stranded one)
 * and deletes only what they own. It never lists-and-deletes by table. The
 * forged rows it writes are stamped so that no reader shows them, and are
 * removed on the way out whether or not the validator got there first.
 */
import { createHealthHold, healthHoldRowId } from "../appwrite/documents/health-write";
import { Client, Functions, ID, Query, Storage, TablesDB, Teams, Users, type Models } from "node-appwrite";
import { createServerClient } from "../appwrite/server-client";
import { serverAppwriteConfig } from "../appwrite/env";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
import { schema } from "../appwrite/schema";
import { listAll } from "../appwrite/schema/list-all";
import { circleTeamId } from "../appwrite/documents/circle";
import { libraryTeamMembers } from "../appwrite/documents/library-admin";
import {
  avatarPermissions,
  commentPermissions,
  LIBRARY_TEAM_ID,
  reactionPermissions,
  posterPermissions,
  proxyPermissions,
  readableByAnySession,
  videoPermissions,
} from "../appwrite/documents/policy";
import { POSTER_BUCKET, posterIdFor } from "../appwrite/documents/poster";
import { PROXY_BUCKET, proxyIdFor } from "../appwrite/documents/proxy";
import { AVATAR_BUCKET, newAvatarFileId } from "../appwrite/documents/avatar";
import { authenticRows, isAuthentic, ownerProof } from "../appwrite/documents/provenance";
import { pageAll, pageQueries } from "./dsar/paging";
import { validateRowGateState } from "./function-gate";
import { toReaction } from "../lib/review/reactions";
import { FUNCTIONS } from "../appwrite/functions";
import type { RowWriter } from "../appwrite/documents/row-writer";
import {
  attachVideo,
  setProfileAvatar,
  bodyweightRowId,
  callInSick,
  changeReaction,
  createExercise,
  createGlobalExercise,
  createProfile,
  createSession,
  createSet,
  deleteBodyweight,
  deleteComment,
  deleteSet,
  endSick,
  finishSession,
  markSetReviewed,
  markThreadRead,
  createEmailOutboxRow,
  normaliseExerciseName,
  OWN_MESSAGE,
  postComment,
  reactToComment,
  recordBodyweight,
  removeReaction,
  reviseBodyweight,
  unmarkSetReviewed,
  updateProfile,
  updateSet,
  type WriteDeps,
} from "../appwrite/documents/write";
import {
  ACTORS,
  ACTOR_LABELS,
  RULES,
  classifyError,
  coverage,
  describeFailure,
  expectedStamp,
  withheldStamp,
  failedCells,
  formatMatrix,
  isAllowed,
  STAMPED_TABLES,
  stampDrift,
  type AuditActor,
  type AuditOp,
  type Cell,
  type DiscoveredResource,
  type Outcome,
  type ResourceRule,
} from "../appwrite/audit/rules";
import { adminAccessTables, issueAccessCode } from "../appwrite/documents/access-code-admin";
import { adminEarlyAccessTables, recordEarlyAccessRequest } from "../appwrite/documents/early-access-admin";
import { adminEmailPrefsTables, applyEmailPrefsPatch } from "../appwrite/documents/email-prefs-admin";
import { outboxRowId } from "../lib/email/outbox-id";
import { POST as circleRoute } from "../app/api/circle/route";
import { POST as inviteRoute } from "../app/api/invite/route";
import { POST as linkRoute } from "../app/api/link/route";
import { POST as revokeRoute } from "../app/api/link/revoke/route";
import { POST as suggestionsRoute } from "../app/api/link/suggestions/route";
import { POST as programRoute } from "../app/api/program/route";
import { POST as referenceMaxRoute, DELETE as referenceMaxDeleteRoute } from "../app/api/reference-max/route";
import { POST as rollupRoute } from "../app/api/rollup/route";
import { POST as pushRoute } from "../app/api/push/route";
import { POST as consentRoute } from "../app/api/consent/route";
import { PRIVACY_VERSION, TERMS_VERSION } from "../lib/legal/versions";
import { POST as tokenRoute } from "../app/api/tokens/route";
import { GET as apiMeRoute } from "../app/api/v1/me/route";

dedupeSdkWarnings();

const config = serverAppwriteConfig();
const admin = createServerClient(config);
const adminDb = new TablesDB(admin);
const adminStorage = new Storage(admin);
const users = new Users(admin);
const teams = new Teams(admin);
const functions = new Functions(admin);
/** How long the validate-row Function gets to delete a forged row. Cold start included. */
const VALIDATOR_WAIT_MS = 45_000;
const D = config.databaseId;
const BUCKET = "set_videos";
const stamp = `${Date.now()}`;
const verbose = process.argv.includes("--verbose");

/* -------------------------------------------------------------------------
 * Bookkeeping
 * ---------------------------------------------------------------------- */

const cells: Cell[] = [];
const checks: { section: string; label: string; ok: boolean; detail?: string }[] = [];
let section = "";

const check = (label: string, ok: boolean, detail?: string) => {
  checks.push({ section, label, ok, detail });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail ? `\n          ${detail}` : ""}`);
};

const heading = (title: string) => {
  section = title;
  console.log(`\n${title}`);
};

/** Rows this run wrote, for teardown. Never anything it did not write. */
const createdRows: { table: string; id: string }[] = [];
/**
 * Every outbox row the audit plans, real or forged, is due a year from now, so
 * the email flusher (which claims only rows that are due) can never act on one,
 * even if a run is killed before teardown deletes it (Tweek, 2026-12-11). The
 * teardown deletes by id and again by `recipient_id`.
 */
const INERT_DUE_AT = () => new Date(Date.now() + 365 * 86_400_000).toISOString();
const createdFiles: { bucketId: string; fileId: string }[] = [];
const createdUsers: string[] = [];

const attempt = async (fn: () => Promise<unknown>): Promise<Outcome> => {
  try {
    await fn();
    return { kind: "allowed" };
  } catch (error) {
    return classifyError(error);
  }
};

const record = (rule: ResourceRule, op: AuditOp, actor: AuditActor, outcome: Outcome, how: string) => {
  cells.push({ rule: rule.key, op, actor, expected: isAllowed(rule, op, actor), outcome, how });
  if (verbose) console.log(`    ${rule.key} ${op} ${actor}: ${outcome.kind}`);
};

const ruleFor = (key: string) => {
  const rule = RULES.find((r) => r.key === key);
  if (!rule) throw new Error(`audit: no rule named ${key}`);
  return rule;
};

/* -------------------------------------------------------------------------
 * The cast
 * ---------------------------------------------------------------------- */

interface Party {
  actor: AuditActor;
  id: string;
  tables: TablesDB;
  storage: Storage;
  /** A real Appwrite JWT for the route handlers. Null for the anonymous client. */
  jwt: string | null;
  deps: WriteDeps;
}

const sessionWriter = (tables: TablesDB): RowWriter => ({
  createRow: (params) => tables.createRow(params),
  updateRow: (params) => tables.updateRow(params),
  deleteRow: (params) => tables.deleteRow(params),
});

const depsFor = (tables: TablesDB): WriteDeps => ({
  writer: sessionWriter(tables),
  databaseId: D,
  newId: () => ID.unique(),
  now: () => new Date(),
});

const mkParty = async (actor: AuditActor, name: string): Promise<Party> => {
  const user = await users.create({
    userId: ID.unique(),
    email: `audit-${actor.toLowerCase()}-${stamp}@example.com`,
    password: `Audit-${stamp}-pass!`,
    name,
  });
  createdUsers.push(user.$id);
  const session = await users.createSession({ userId: user.$id });
  const { jwt } = await users.createJWT({ userId: user.$id, sessionId: session.$id, duration: 3600 });
  const client = new Client().setEndpoint(config.endpoint).setProject(config.projectId).setSession(session.secret);
  const tables = new TablesDB(client);
  return { actor, id: user.$id, tables, storage: new Storage(client), jwt, deps: depsFor(tables) };
};

const anonParty = (): Party => {
  const client = new Client().setEndpoint(config.endpoint).setProject(config.projectId);
  const tables = new TablesDB(client);
  return { actor: "anon", id: "", tables, storage: new Storage(client), jwt: null, deps: depsFor(tables) };
};

type Handler = (request: Request) => Promise<Response>;
let requestCount = 0;

/** Calls a route handler in-process, exactly as Next would, with the caller's JWT. */
const callRoute = async (
  handler: Handler,
  path: string,
  party: Party,
  body?: unknown,
  method = "POST",
): Promise<{ status: number; body: Record<string, unknown> }> => {
  requestCount += 1;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    // A distinct address per request, so the per-IP limiter never mistakes
    // the audit for a brute force.
    "x-forwarded-for": `10.38.${Math.floor(requestCount / 250)}.${requestCount % 250}`,
  };
  if (party.jwt) headers.authorization = `Bearer ${party.jwt}`;
  const response = await handler(
    new Request(`http://audit.local${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, unknown> };
};

/**
 * The strongest read an attacker can stamp: every signed-in user. Appwrite
 * lets any session stamp `users`, because every session holds it. Built by
 * the policy rather than written as a literal the guard test forbids. (It
 * used to borrow the library stamp, which since 6 Oct carries the server's
 * mark -- a role no session holds, so a forgery stamped with it is refused
 * for the wrong reason.)
 */
const readableByEveryone = () => [readableByAnySession()];

/* -------------------------------------------------------------------------
 * Discovery
 * ---------------------------------------------------------------------- */

heading("Resources");

const live: DiscoveredResource[] = [];
try {
  // Paged to the end rather than capped at 100: a list that silently stops
  // short would read as "no stale resource", the thing this check looks for.
  const liveTables = await listAll("tables", (queries) => adminDb.listTables({ databaseId: D, queries }), (r) => r.tables);
  live.push(...liveTables.map((t) => ({ id: t.$id, kind: "table" as const })));
  const liveBuckets = await listAll("buckets", (queries) => adminStorage.listBuckets({ queries }), (r) => r.buckets);
  live.push(...liveBuckets.map((b) => ({ id: b.$id, kind: "bucket" as const })));
} catch (error) {
  check("the live instance lists its tables and buckets", false, (error as Error).message);
}
const declared: DiscoveredResource[] = [
  ...schema.tables.map((t) => ({ id: t.id, kind: "table" as const })),
  ...schema.buckets.map((b) => ({ id: b.id, kind: "bucket" as const })),
];
const discovered = [...declared, ...live];
const { uncovered, stale } = coverage(discovered);

console.log(
  `  ${declared.length} declared in appwrite/schema, ${live.length} live on ${config.endpoint}, ` +
    `${RULES.length} audit rules`,
);
for (const r of uncovered) {
  const where = [declared.some((d) => d.id === r.id) && "schema", live.some((l) => l.id === r.id) && "live"]
    .filter(Boolean)
    .join("+");
  check(`${r.kind} "${r.id}" (${where}) has an audit rule`, false, "Add one to appwrite/audit/rules.ts.");
}
for (const rule of stale) {
  check(`rule "${rule.key}" audits something that exists`, false, `${rule.kind} "${rule.resource}" is neither declared nor live.`);
}
for (const r of declared) {
  if (!live.some((l) => l.id === r.id && l.kind === r.kind)) {
    check(`${r.kind} "${r.id}" is applied on the instance`, false, "Run npm run appwrite:setup.");
  }
}
if (uncovered.length === 0 && stale.length === 0) check("every table and bucket has an audit rule", true);

// The server half of the forgery fix. Asserted here so a run against an
// instance where it was never deployed, or was switched off in the console,
// fails before anything else is measured.
let validatorLive = false;
for (const spec of FUNCTIONS) {
  try {
    const fn = await functions.get({ functionId: spec.id });
    const eventsMatch = spec.events.every((e) => fn.events.includes(e));
    const live = fn.enabled && fn.deploymentId !== "" && eventsMatch;
    // F27 added a second Function; this flag is about the validator only.
    if (spec.id === "validate-row") validatorLive = live;
    check(
      `Function "${spec.id}" is deployed, enabled and subscribed to its events`,
      live,
      `enabled=${fn.enabled} activeDeployment=${JSON.stringify(fn.deploymentId)} events ${eventsMatch ? "match" : "differ"}. Run npm run appwrite:functions.`,
    );
  } catch (error) {
    check(`Function "${spec.id}" exists on the instance`, false, `${(error as Error).message}. Run npm run appwrite:functions.`);
  }
}
try {
  const members = await libraryTeamMembers(teams);
  check(`team "${LIBRARY_TEAM_ID}" exists and has no members (its role is the server's mark)`, members.length === 0, `members: ${members.join(", ")}`);
} catch (error) {
  check(`team "${LIBRARY_TEAM_ID}" exists`, false, `${(error as Error).message}. Run npm run appwrite:setup.`);
}

/* -------------------------------------------------------------------------
 * Fixtures, written the way the app writes them
 * ---------------------------------------------------------------------- */

const targets: Record<string, string> = {};
const extras: Record<string, string> = {};
let A!: Party, C!: Party, U!: Party, B!: Party;
const anon = anonParty();

try {
  heading("Fixtures: five roles, and every write through a real session or a real route");

  A = await mkParty("athlete", "Audit Athlete A");
  C = await mkParty("coach", "Audit Coach");
  U = await mkParty("unlinkedCoach", "Audit Unlinked Coach");
  B = await mkParty("otherAthlete", "Audit Athlete B");
  const party: Record<AuditActor, Party> = {
    athlete: A,
    coach: C,
    unlinkedCoach: U,
    otherAthlete: B,
    anon,
  };

  // Circles, through the route the app calls on first write.
  for (const p of [A, B]) {
    const res = await callRoute(circleRoute as Handler, "/api/circle", p);
    check(`POST /api/circle creates ${ACTOR_LABELS[p.actor]}'s circle`, res.status === 200, JSON.stringify(res.body));
  }

  // Invite codes. Both coaches get one: the unlinked coach is a real coach
  // with a code, just not A's.
  const coachInvite = await callRoute(inviteRoute as Handler, "/api/invite", C);
  const unlinkedInvite = await callRoute(inviteRoute as Handler, "/api/invite", U);
  const code = typeof coachInvite.body.code === "string" ? coachInvite.body.code : "";
  check("POST /api/invite mints the coach a code (invite_codes write)", coachInvite.status === 200 && !!code);
  check("and mints the unlinked coach one too", unlinkedInvite.status === 200);
  if (code) targets.invite_codes = code;
  check(
    "POST /api/invite with no session is refused",
    (await callRoute(inviteRoute as Handler, "/api/invite", anon)).status === 401,
  );

  // v29: an early-access code issued for A's coach. There is no route for it:
  // the tailnet dashboard and the signup route call access-code-admin.ts
  // directly, so the fixture goes through the same helper they do.
  const accessCode = await issueAccessCode(adminAccessTables(admin, users), D, { coachId: C.id, label: "audit", expiresInDays: 1 });
  targets.access_codes = accessCode.code;
  createdRows.push({ table: "access_codes", id: accessCode.code });
  check("issueAccessCode writes a code naming A's coach (access_codes write)", !!accessCode.code);

  // v30: an early-access request. Also no route a session can call: the public
  // route and the dashboard use early-access-admin.ts with the API key, so the
  // fixture goes through the same helper, under an address on example.com.
  const lead = await recordEarlyAccessRequest(adminEarlyAccessTables(admin), D, {
    email: `audit-${stamp}@example.com`,
    athletes: null,
    source: "audit",
    consentVersion: "audit",
    consentText: "Audit fixture.",
  });
  targets.early_access_requests = lead.record.id;
  createdRows.push({ table: "early_access_requests", id: lead.record.id });
  check("recordEarlyAccessRequest stores a request (early_access_requests write)", lead.created);

  // The link, redeemed by the athlete.
  const linked = await callRoute(linkRoute as Handler, "/api/link", A, { code });
  check("POST /api/link links A to the coach (coach_athlete_links write + circle membership)", linked.body.status === "linked", JSON.stringify(linked.body));
  const linkRow = (
    await adminDb.listRows({
      databaseId: D,
      tableId: "coach_athlete_links",
      queries: [Query.equal("athlete_id", A.id), Query.equal("coach_id", C.id), Query.limit(1)],
    })
  ).rows[0];
  if (linkRow) targets.coach_athlete_links = linkRow.$id;

  // Order 28: the coach's switch on the link row, through its route.
  const suggest = (p: Party, mode: string) =>
    callRoute(suggestionsRoute as Handler, "/api/link/suggestions", p, { athleteId: A.id, mode });
  check("POST /api/link/suggestions: A's coach holds A's suggestions (coach_athlete_links write)", (await suggest(C, "held")).status === 200);
  check("POST /api/link/suggestions: A cannot set his own", (await suggest(A, "direct")).status === 403);
  for (const p of [U, B]) {
    check(`POST /api/link/suggestions: ${ACTOR_LABELS[p.actor]} cannot set A's`, (await suggest(p, "direct")).status === 403);
  }
  check("POST /api/link/suggestions with no session is refused", (await suggest(anon, "direct")).status === 401);

  // A's logged work, through the write helper, as A.
  const ownerCreate = async (key: string, fn: () => Promise<{ $id: string }>, actor: AuditActor = "athlete") => {
    const rule = ruleFor(key);
    try {
      const row = await fn();
      record(rule, "create", actor, { kind: "allowed" }, "the write helper, from their own session");
      return row.$id;
    } catch (error) {
      record(rule, "create", actor, classifyError(error), "the write helper, from their own session");
      return "";
    }
  };

  targets.profiles = await ownerCreate("profiles", () =>
    createProfile(A.deps, { userId: A.id }, { displayName: "Audit Athlete A", sex: "male" }),
  );
  targets.exercises = await ownerCreate("exercises", () =>
    createExercise(A.deps, { userId: A.id }, { name: `Audit Tempo Squat ${stamp}` }),
  );
  targets.sessions = await ownerCreate("sessions", () =>
    createSession(A.deps, { userId: A.id }, { clientSessionId: `audit-session-${stamp}` }),
  );
  const loggedAt = new Date();
  const setInput = (tag: string, loadKg: number) => ({
    sessionId: targets.sessions,
    exerciseId: targets.exercises,
    setIndex: 0,
    loadKg,
    reps: 5,
    rpe: 8,
    clientSetId: `audit-${tag}-${stamp}`,
    loggedAt,
  });
  targets.sets = await ownerCreate("sets", () => createSet(A.deps, { userId: A.id }, setInput("set1", 140)));
  targets.bodyweight_entries = await ownerCreate("bodyweight_entries", () =>
    recordBodyweight(A.deps, { userId: A.id }, { weightKg: 82.4, measuredOn: "2026-01-05" }),
  );
  // F31: A calls in sick, through the helper, from A's own session.
  targets.sick_days = await ownerCreate("sick_days", () =>
    callInSick(A.deps, { userId: A.id }, { sickId: `sk-a-${stamp}`, startsOn: "2026-01-05", endsOn: "2026-01-08", note: "Audit: flu" }),
  );

  // The clip: uploaded from A's session, stamped by the policy, then recorded
  // on the set through the helper.
  targets.set_videos = await ownerCreate("set_videos", () =>
    A.storage.createFile({
      bucketId: BUCKET,
      fileId: ID.unique(),
      file: new File([Buffer.alloc(1024, 1)], "audit.mp4", { type: "video/mp4" }),
      permissions: videoPermissions({ athleteId: A.id }),
    }),
  );
  if (targets.set_videos) createdFiles.push({ bucketId: BUCKET, fileId: targets.set_videos });
  check(
    "A records the clip on the set through the helper (attachVideo)",
    (await attempt(() => attachVideo(A.deps, { userId: A.id }, { rowId: targets.sets, videoFileId: targets.set_videos }))).kind === "allowed",
  );

  // The clip's poster (F12): uploaded from A's session at the id derived from
  // the clip's, stamped by the policy, then recorded with the clip.
  const posterId = targets.set_videos ? posterIdFor(targets.set_videos) : null;
  if (posterId) {
    targets.set_video_posters = await ownerCreate("set_video_posters", () =>
      A.storage.createFile({
        bucketId: POSTER_BUCKET,
        fileId: posterId,
        file: new File([Buffer.alloc(512, 5)], "poster.webp", { type: "image/webp" }),
        permissions: posterPermissions({ athleteId: A.id }),
      }),
    );
    if (targets.set_video_posters) createdFiles.push({ bucketId: POSTER_BUCKET, fileId: targets.set_video_posters });
    check(
      "A records the clip and its poster on the set through the helper (attachVideo)",
      (await attempt(() =>
        attachVideo(A.deps, { userId: A.id }, { rowId: targets.sets, videoFileId: targets.set_videos, videoPosterId: posterId }),
      )).kind === "allowed",
    );
  }

  // The clip's proxy (v22). The bucket grants create to nobody, so A's own
  // upload is the first cell and must be refused; the target is then written
  // the way the clips:proxies worker writes it, with the API key, stamped by
  // the policy.
  const proxyId = targets.set_videos ? proxyIdFor(targets.set_videos) : null;
  if (proxyId) {
    const own = await attempt(async () => {
      const file = await A.storage.createFile({
        bucketId: PROXY_BUCKET,
        fileId: proxyId,
        file: new File([Buffer.alloc(1024, 7)], "proxy.mp4", { type: "video/mp4" }),
        permissions: proxyPermissions({ athleteId: A.id }),
      });
      createdFiles.push({ bucketId: PROXY_BUCKET, fileId: file.$id });
    });
    record(ruleFor("set_video_proxies"), "create", "athlete", own, "upload a proxy from their own session");
    // Only if A's attempt did not already land there; a landed one is a
    // failure above, and the run still needs a target either way.
    const target = await adminStorage.getFile({ bucketId: PROXY_BUCKET, fileId: proxyId }).catch(() => null);
    if (target) {
      targets.set_video_proxies = target.$id;
    } else {
      const made = await adminStorage
        .createFile({
          bucketId: PROXY_BUCKET,
          fileId: proxyId,
          file: new File([Buffer.alloc(1024, 7)], "proxy.mp4", { type: "video/mp4" }),
          permissions: proxyPermissions({ athleteId: A.id }),
        })
        .catch(() => null);
      targets.set_video_proxies = made?.$id ?? "";
      if (made) createdFiles.push({ bucketId: PROXY_BUCKET, fileId: made.$id });
    }
    check("the worker's key writes A's proxy, stamped by the policy", Boolean(targets.set_video_proxies));
  }

  // A's profile picture: uploaded from A's session into A's own namespace,
  // stamped by the policy, then pointed at through the helper.
  targets.avatars = await ownerCreate("avatars", () =>
    A.storage.createFile({
      bucketId: AVATAR_BUCKET,
      fileId: newAvatarFileId(A.id),
      file: new File([Buffer.alloc(1024, 3)], "avatar.webp", { type: "image/webp" }),
      permissions: avatarPermissions({ userId: A.id }),
    }),
  );
  if (targets.avatars) createdFiles.push({ bucketId: AVATAR_BUCKET, fileId: targets.avatars });
  check(
    "A points the profile at the picture through the helper (setProfileAvatar)",
    (await attempt(() => setProfileAvatar(A.deps, { userId: A.id }, { fileId: targets.avatars }))).kind === "allowed",
  );

  // The coach's side of the review loop, from the coach's own session.
  targets.set_reviews = await ownerCreate(
    "set_reviews",
    () => markSetReviewed(C.deps, { userId: C.id }, { athleteId: A.id, setId: targets.sets, videoFileId: targets.set_videos || `audit-clip-${stamp}` }),
    "coach",
  );
  targets.set_comments = await ownerCreate(
    "set_comments",
    () =>
      postComment(C.deps, { userId: C.id }, {
        athleteId: A.id,
        setId: targets.sets,
        body: "Hips shot up out of the hole.",
        clientCommentId: `audit-coach-comment-${stamp}`,
      }),
    "coach",
  );
  extras.reply = await ownerCreate("set_comments", () =>
    postComment(A.deps, { userId: A.id }, {
      athleteId: A.id,
      setId: targets.sets,
      body: "Felt it. Will film the next one.",
      parentId: targets.set_comments,
      clientCommentId: `audit-athlete-reply-${stamp}`,
    }),
  );

  // Rows the revocation checks read after the targets above are deleted.
  extras.set2 = (await createSet(A.deps, { userId: A.id }, setInput("set2", 145))).$id;
  extras.review2 = (await markSetReviewed(C.deps, { userId: C.id }, { athleteId: A.id, setId: extras.set2, videoFileId: `audit-clip2-${stamp}` })).$id;
  extras.comment2 = (
    await postComment(C.deps, { userId: C.id }, {
      athleteId: A.id,
      setId: extras.set2,
      body: "Better.",
      clientCommentId: `audit-coach-comment2-${stamp}`,
    })
  ).$id;

  // F25: reactions, each through the helper from the reactor's own session.
  // A's target sits on comment2, which nobody deletes before the revocation
  // checks read it; a reaction on the first comment is kept for the cascade.
  const reactAs = (p: Party, commentId: string, commentAuthorId: string, setId: string, emoji: "👍" | "💪", tag: string) =>
    reactToComment(p.deps, { userId: p.id }, {
      commentId,
      commentAuthorId,
      setId,
      athleteId: A.id,
      emoji,
      clientReactionId: `audit-react-${tag}-${stamp}`,
    });
  targets.comment_reactions = await ownerCreate("comment_reactions", () => reactAs(A, extras.comment2, C.id, extras.set2, "👍", "a"));
  extras.coachReaction = await ownerCreate("comment_reactions", () => reactAs(C, extras.reply, A.id, targets.sets, "💪", "c"), "coach");
  const cascadeFixture = await attempt(async () => {
    extras.cascadeReaction = (await reactAs(A, targets.set_comments, C.id, targets.sets, "👍", "cascade")).$id;
  });
  check("A reacts to the coach's first comment too, for the delete cascade", cascadeFixture.kind === "allowed", JSON.stringify(cascadeFixture));
  // Coach comments nobody reacts to through the app: one for A's off-list
  // write and one per forger, so the unique index on (comment, author) can
  // never refuse a forgery for the wrong reason before the audit judges it.
  for (const [i, key] of ["offList", "unlinkedCoach", "otherAthlete", "anon"].entries()) {
    extras[`bare:${key}`] = (
      await postComment(C.deps, { userId: C.id }, {
        athleteId: A.id,
        setId: extras.set2,
        body: `Noted (${key}).`,
        // Ids stop at 36 characters, so the index rather than the name.
        clientCommentId: `audit-bare${i}-${stamp}`,
      })
    ).$id;
  }
  extras.reply2 = (
    await postComment(A.deps, { userId: A.id }, {
      athleteId: A.id,
      setId: extras.set2,
      body: "Thanks.",
      parentId: extras.comment2,
      clientCommentId: `audit-athlete-reply2-${stamp}`,
    })
  ).$id;

  // F26: the coach's read marks, through the helper from his own session. The
  // target is on A's first set; a second on set2 outlives the delete cells, so
  // the revocation checks can ask whether he keeps his own.
  const readMark = (setId: string, at: Date) =>
    markThreadRead(C.deps, { userId: C.id }, { athleteId: A.id, setId, lastReadAt: at.toISOString() });
  targets.thread_reads = await ownerCreate("thread_reads", () => readMark(targets.sets, new Date()), "coach");
  extras.read2 = (await readMark(extras.set2, new Date())).$id;

  // Server-only tables, through their routes, with real JWTs.
  const rollup = await callRoute(rollupRoute as Handler, "/api/rollup", A, {
    exerciseId: targets.exercises,
    loggedAt: loggedAt.toISOString(),
  });
  check("POST /api/rollup writes A's rollup (stats_rollups write)", rollup.body.status === "written", JSON.stringify(rollup.body));
  const rollupRow = (
    await adminDb.listRows({
      databaseId: D,
      tableId: "stats_rollups",
      queries: [Query.equal("athlete_id", A.id), Query.equal("exercise_id", targets.exercises), Query.limit(1)],
    })
  ).rows[0];
  if (rollupRow) targets.stats_rollups = rollupRow.$id;

  const maxBody = (athleteId: string, kind: string, valueKg: number) => ({
    athleteId,
    exerciseId: targets.exercises,
    kind,
    valueKg,
  });
  const coachMax = await callRoute(referenceMaxRoute as Handler, "/api/reference-max", C, maxBody(A.id, "training", 180));
  check("POST /api/reference-max: the coach sets A's training max (reference_maxes write)", coachMax.status === 200, JSON.stringify(coachMax.body));
  if (typeof coachMax.body.rowId === "string") targets.reference_maxes = coachMax.body.rowId;
  // F27: A's device, through /api/push. The route is the only way a row
  // gets here; the user is the JWT's.
  const pushBody = (tag: string) => ({
    subscription: {
      endpoint: `https://fcm.googleapis.com/fcm/send/audit-${tag}-${stamp}`,
      keys: { p256dh: `B${"A".repeat(86)}`, auth: "a".repeat(22) },
    },
  });
  const pushed = await callRoute(pushRoute as Handler, "/api/push", A, pushBody("a"));
  check("POST /api/push registers A's device (push_subscriptions write)", pushed.status === 200, JSON.stringify(pushed.body));
  if (typeof pushed.body.rowId === "string") targets.push_subscriptions = pushed.body.rowId;
  check("POST /api/push with no session is refused", (await callRoute(pushRoute as Handler, "/api/push", anon, pushBody("anon"))).status === 401);

  // v28: A accepts the Terms through /api/consent, the only way a consent row
  // gets written; the user is the JWT's. The route answers 404 unless
  // NEXT_PUBLIC_CONSENT_FLOW is on, so it is on for this call only, as the
  // allowlist is below.
  const consentFlagBefore = process.env.NEXT_PUBLIC_CONSENT_FLOW;
  process.env.NEXT_PUBLIC_CONSENT_FLOW = "on";
  const acceptance = (extra: Record<string, unknown> = {}) => ({
    source: "welcome",
    consents: [
      { kind: "age18", version: TERMS_VERSION, granted: true },
      { kind: "terms", version: TERMS_VERSION, granted: true },
      { kind: "privacy", version: PRIVACY_VERSION, granted: true },
    ],
    ...extra,
  });
  const consented = await callRoute(consentRoute as Handler, "/api/consent", A, acceptance());
  check("POST /api/consent records A's acceptance (consents write)", consented.status === 200, JSON.stringify(consented.body));
  const consentRow = (
    await adminDb.listRows({
      databaseId: D,
      tableId: "consents",
      queries: [Query.equal("user_id", A.id), Query.equal("kind", "terms"), Query.limit(1)],
    })
  ).rows[0];
  if (consentRow) targets.consents = consentRow.$id;
  check("POST /api/consent with no session is refused", (await callRoute(consentRoute as Handler, "/api/consent", anon, acceptance())).status === 401);
  // A body naming A writes B's own rows, never A's: who comes from the token.
  await callRoute(consentRoute as Handler, "/api/consent", B, acceptance({ user_id: A.id }));
  const aTermsRows = await adminDb.listRows({
    databaseId: D,
    tableId: "consents",
    queries: [Query.equal("user_id", A.id), Query.equal("kind", "terms"), Query.limit(10)],
  });
  check("POST /api/consent from B naming A in the body writes nothing of A's", aTermsRows.total === 1, `${aTermsRows.total} terms rows for A`);
  const noAge = await callRoute(consentRoute as Handler, "/api/consent", B, { source: "welcome", consents: [{ kind: "terms", version: TERMS_VERSION, granted: true }] });
  check("POST /api/consent refuses the Terms without 18+", noAge.status === 400, `${noAge.status} ${JSON.stringify(noAge.body)}`);
  if (consentFlagBefore === undefined) delete process.env.NEXT_PUBLIC_CONSENT_FLOW;
  else process.env.NEXT_PUBLIC_CONSENT_FLOW = consentFlagBefore;

  // F29: A's read API token, through /api/tokens, and one line of A's audit
  // trail, through /api/v1/me with that token. Both tables are server-only in
  // every direction, so the routes are the only way a row gets there. The
  // allowlist names A for this run only; nothing else reads it.
  const allowlistBefore = process.env.API_TOKEN_USER_IDS;
  process.env.API_TOKEN_USER_IDS = A.id;
  const apiToken = await callRoute(tokenRoute as Handler, "/api/tokens", A, { label: `audit ${stamp}`, expiresInDays: 1 });
  check("POST /api/tokens mints A's token (api_tokens write)", apiToken.status === 201, `${apiToken.status} ${JSON.stringify({ ...apiToken.body, token: apiToken.body.token ? "[redacted]" : undefined })}`);
  if (typeof apiToken.body.id === "string") targets.api_tokens = apiToken.body.id;
  check("POST /api/tokens refuses athlete B, who is not on the allowlist", (await callRoute(tokenRoute as Handler, "/api/tokens", B, { label: "nope" })).status === 403);
  check("POST /api/tokens with no session is refused", (await callRoute(tokenRoute as Handler, "/api/tokens", anon, { label: "nope" })).status === 401);
  if (typeof apiToken.body.token === "string") {
    const read = await (apiMeRoute as Handler)(
      new Request("http://audit.local/api/v1/me", { headers: { authorization: `Bearer ${apiToken.body.token}` } }),
    );
    check("GET /api/v1/me answers A's token (reads through a JWT minted for A)", read.status === 200, `${read.status}`);
    const trail = await adminDb.listRows({
      databaseId: D,
      tableId: "api_requests",
      queries: [Query.equal("token_id", targets.api_tokens ?? ""), Query.limit(1)],
    });
    if (trail.rows[0]) targets.api_requests = trail.rows[0].$id;
    check("and writes A's audit row (api_requests write)", Boolean(trail.rows[0]));
  }
  if (allowlistBefore === undefined) delete process.env.API_TOKEN_USER_IDS;
  else process.env.API_TOKEN_USER_IDS = allowlistBefore;

  const ownMax = await callRoute(referenceMaxRoute as Handler, "/api/reference-max", A, maxBody(A.id, "tested", 185));
  check("POST /api/reference-max: A records his own tested max", ownMax.status === 200, JSON.stringify(ownMax.body));
  if (typeof ownMax.body.rowId === "string") extras.ownMax = ownMax.body.rowId;
  for (const p of [U, B]) {
    const res = await callRoute(referenceMaxRoute as Handler, "/api/reference-max", p, maxBody(A.id, "training", 250));
    check(`POST /api/reference-max: ${ACTOR_LABELS[p.actor]} cannot set a max for A`, res.status === 403, `${res.status} ${JSON.stringify(res.body)}`);
  }
  check(
    "POST /api/reference-max with no session is refused",
    (await callRoute(referenceMaxRoute as Handler, "/api/reference-max", anon, maxBody(A.id, "training", 250))).status === 401,
  );
  for (const p of [U, B]) {
    const res = await callRoute(
      referenceMaxDeleteRoute as Handler,
      `/api/reference-max?id=${encodeURIComponent(targets.reference_maxes ?? "")}`,
      p,
      undefined,
      "DELETE",
    );
    check(`DELETE /api/reference-max: ${ACTOR_LABELS[p.actor]} cannot remove A's max`, res.status === 403, `${res.status}`);
  }

  // The shared library row, which only the server may write.
  const adminDeps: WriteDeps = {
    writer: sessionWriter(adminDb),
    databaseId: D,
    newId: () => ID.unique(),
    now: () => new Date(),
  };
  targets["exercises:library"] = (await createGlobalExercise(adminDeps, { name: `Audit Library Lift ${stamp}` })).$id;
  createdRows.push({ table: "exercises", id: targets["exercises:library"] });

  // v30: a note held back from A's coach. Written the way the withdrawal sync
  // writes it, with the API key, so the cells below prove nobody but the
  // server can create, change or delete one and that the coach cannot read it.
  //
  // The audit does not own the set's first hold id (the set's own id). A's
  // clip was attached above while A holds no health consent, so with
  // HEALTH_CONSENT_GATE=on the validate-row Function has already held the
  // video fields at that id, and a create at it answers 409. This hold takes
  // the id a second hold gets, derived from the row and its values, which is
  // free whether the gate is on (the Function's hold is at the first id) or
  // off (there is no hold). The Function's hold, if it made one, is removed
  // at teardown with the rest.
  createdRows.push({ table: "health_holds", id: healthHoldRowId(targets.sets) });
  const auditHoldValues = { notes: "Audit held note" };
  targets.health_holds = (
    await createHealthHold(adminDeps, {
      athleteId: A.id,
      sourceTable: "sets",
      sourceId: targets.sets,
      values: auditHoldValues,
      holdId: healthHoldRowId(targets.sets, auditHoldValues),
    })
  ).$id;
  createdRows.push({ table: "health_holds", id: targets.health_holds });

  // The Function's own hold, end to end. A attached a clip and poster to the
  // set without the health consent; with the gate on, validate-row holds those
  // pointers at the set's own id. Only asserted when the gate is readable and
  // on: with it off, or unreadable, no hold is expected and absence proves
  // nothing, so the run says so and moves on.
  const gateState = await validateRowGateState(functions);
  if (!validatorLive || gateState !== "on") {
    console.log(
      `  SKIP  validate-row holds A's clip pointers at the set's own id: ${
        !validatorLive ? "validate-row is not live" : `HEALTH_CONSENT_GATE is ${gateState === "unknown" ? "unreadable with this key" : gateState === "off" ? "off" : "unset"}, so no hold is expected`
      }`,
    );
  } else {
    const holdDeadline = Date.now() + VALIDATOR_WAIT_MS;
    let functionHold: Record<string, unknown> | null = null;
    while (functionHold === null && Date.now() < holdDeadline) {
      functionHold = (await adminDb
        .getRow({ databaseId: D, tableId: "health_holds", rowId: healthHoldRowId(targets.sets) })
        .catch(() => null)) as Record<string, unknown> | null;
      if (functionHold === null) await new Promise((r) => setTimeout(r, 2000));
    }
    check(
      "gate on: validate-row held A's clip pointers at the set's own id (A has no health consent)",
      functionHold !== null &&
        functionHold.athlete_id === A.id &&
        functionHold.source_table === "sets" &&
        functionHold.source_id === targets.sets &&
        functionHold.video_file_id === targets.set_videos,
      functionHold === null
        ? `no health_holds row ${healthHoldRowId(targets.sets)} within ${VALIDATOR_WAIT_MS / 1000}s`
        : `athlete ${String(functionHold.athlete_id)}, source ${String(functionHold.source_table)}/${String(functionHold.source_id)}, video_file_id ${JSON.stringify(functionHold.video_file_id)}`,
    );
  }

  // v34: A's email switches (the row id is A's id), written the way the route
  // writes them, and one planned email to A, written the way a producer does.
  // The audit never sends anything: the outbox row is inert without a flusher.
  await applyEmailPrefsPatch({ tables: adminEmailPrefsTables(admin), databaseId: D, now: () => new Date() }, A.id, { kinds: { weekly_summary: true } }, "admin");
  targets.email_prefs = A.id;
  createdRows.push({ table: "email_prefs", id: A.id });
  const outboxId = outboxRowId({ kind: "weekly_summary", subjectId: `audit${stamp}`.slice(0, 36), recipientId: A.id, seq: 1 });
  await createEmailOutboxRow(adminDeps, {
    rowId: outboxId,
    kind: "weekly_summary",
    recipientId: A.id,
    subjectId: `audit${stamp}`.slice(0, 36),
    seq: 1,
    dueAt: new Date(INERT_DUE_AT()),
  });
  targets.email_outbox = outboxId;
  createdRows.push({ table: "email_outbox", id: outboxId });

  // Order 19: a program for A, written by A's coach through /api/program. One
  // route, one op per row; the route reads program, coach and athlete from
  // the parent row and never from the body.
  const programOp = (p: Party, op: Record<string, unknown>) => callRoute(programRoute as Handler, "/api/program", p, op);
  const programCreated = await programOp(C, { op: "createProgram", athleteId: A.id, name: `Audit Block ${stamp}`, status: "published" });
  check("POST /api/program: A's coach creates a program for A (programs write)", programCreated.status === 200, JSON.stringify(programCreated.body));
  targets.programs = typeof programCreated.body.rowId === "string" ? programCreated.body.rowId : "";
  if (targets.programs) {
    const block = await programOp(C, { op: "addBlock", programId: targets.programs, name: "Audit block" });
    targets.program_blocks = typeof block.body.rowId === "string" ? block.body.rowId : "";
    const week = await programOp(C, { op: "addWeek", blockId: targets.program_blocks, label: "Week 1", status: "published" });
    targets.program_weeks = typeof week.body.rowId === "string" ? week.body.rowId : "";
    const day = await programOp(C, { op: "addDay", weekId: targets.program_weeks, label: "Day 1" });
    targets.program_days = typeof day.body.rowId === "string" ? day.body.rowId : "";
    const line = await programOp(C, { op: "addPrescription", dayId: targets.program_days, exerciseId: targets["exercises:library"], setCount: 3, reps: 5, load: "75%" });
    targets.prescriptions = typeof line.body.rowId === "string" ? line.body.rowId : "";
    check("and a block, week, day and line under it", Boolean(targets.program_blocks && targets.program_weeks && targets.program_days && targets.prescriptions));
    // docs/reference-lift.md: a percentage OF another lift. The reference is
    // a row id like exercise_id, so the route holds it to the same rule --
    // global or in A's library -- or A's phone prices a percentage off a row
    // it cannot read. A library reference is accepted; the coach's private
    // exercise is refused.
    const referenced = await programOp(C, { op: "updatePrescription", prescriptionId: targets.prescriptions, referenceExerciseId: targets["exercises:library"] });
    check("POST /api/program: A's coach may point a line's percentage at a library lift", referenced.status === 200, `${referenced.status} ${JSON.stringify(referenced.body)}`);
    // A coach's private exercise is stamped read for his own circle, so the
    // circle has to exist first. The app creates it through /api/circle on
    // the coach's first write; the fixtures only gave circles to A and B.
    const coachCircle = await callRoute(circleRoute as Handler, "/api/circle", C);
    check("POST /api/circle creates A's coach's circle", coachCircle.status === 200, JSON.stringify(coachCircle.body));
    const coachPrivate = await createExercise(C.deps, { userId: C.id }, { name: `Audit Coach Private ${stamp}` });
    createdRows.push({ table: "exercises", id: coachPrivate.$id });
    const refused = await programOp(C, { op: "updatePrescription", prescriptionId: targets.prescriptions, referenceExerciseId: coachPrivate.$id });
    check(
      "POST /api/program: A's coach cannot point a line's percentage at his own private exercise (referenceExerciseId: not in the athlete's library)",
      refused.status === 400 && JSON.stringify(refused.body).includes("referenceExerciseId"),
      `${refused.status} ${JSON.stringify(refused.body)}`,
    );
    await programOp(C, { op: "updatePrescription", prescriptionId: targets.prescriptions, referenceExerciseId: null });
  }
  for (const p of [U, B]) {
    const res = await programOp(p, { op: "createProgram", athleteId: A.id, name: "Forged" });
    check(`POST /api/program: ${ACTOR_LABELS[p.actor]} cannot write a program for A`, res.status === 403, `${res.status} ${JSON.stringify(res.body)}`);
    const line = await programOp(p, { op: "addPrescription", dayId: targets.program_days, exerciseId: targets["exercises:library"], setCount: 10, load: "100%" });
    check(`POST /api/program: ${ACTOR_LABELS[p.actor]} cannot add a line to A's program`, line.status === 403, `${line.status}`);
  }
  check("POST /api/program: A cannot write his own programming through his coach's program", (await programOp(A, { op: "addBlock", programId: targets.programs, name: "Mine" })).status === 403);
  // Orders 20/43: duplicating a week and copying a program. The coach may;
  // nobody else may, and the coach may not copy onto an athlete he does not
  // coach -- B here, who has his own circle and no link to C.
  const dup = await programOp(C, { op: "duplicateWeek", weekId: targets.program_weeks });
  check("POST /api/program duplicateWeek: A's coach duplicates a week of A's program", dup.status === 200, `${dup.status} ${JSON.stringify(dup.body)}`);
  const copied = await programOp(C, { op: "copyProgram", programId: targets.programs, athleteId: A.id, name: `Audit Copy ${stamp}` });
  check("POST /api/program copyProgram: A's coach copies A's program back to A as a draft", copied.status === 200, `${copied.status} ${JSON.stringify(copied.body)}`);
  const copyToStranger = await programOp(C, { op: "copyProgram", programId: targets.programs, athleteId: B.id });
  check("POST /api/program copyProgram: A's coach cannot copy it onto athlete B, whom he does not coach", copyToStranger.status === 403, `${copyToStranger.status}`);
  for (const p of [U, B]) {
    check(`POST /api/program duplicateWeek: ${ACTOR_LABELS[p.actor]} cannot duplicate A's week`, (await programOp(p, { op: "duplicateWeek", weekId: targets.program_weeks })).status === 403);
    check(`POST /api/program copyProgram: ${ACTOR_LABELS[p.actor]} cannot copy A's program to themselves`, (await programOp(p, { op: "copyProgram", programId: targets.programs, athleteId: p.id })).status === 403);
  }
  check("POST /api/program duplicateWeek with no session is refused", (await programOp(anon, { op: "duplicateWeek", weekId: targets.program_weeks })).status === 401);
  check("POST /api/program copyProgram with no session is refused", (await programOp(anon, { op: "copyProgram", programId: targets.programs, athleteId: A.id })).status === 401);
  // Per-week release: publishWeek and the way back (updateWeek to draft). The
  // coach round-trips A's week and leaves it published for what follows.
  const pulled = await programOp(C, { op: "updateWeek", weekId: targets.program_weeks, status: "draft" });
  check("POST /api/program updateWeek: A's coach pulls a week of A's program back to draft", pulled.status === 200, `${pulled.status} ${JSON.stringify(pulled.body)}`);
  const released = await programOp(C, { op: "publishWeek", weekId: targets.program_weeks });
  check("POST /api/program publishWeek: A's coach publishes it again", released.status === 200, `${released.status} ${JSON.stringify(released.body)}`);
  for (const p of [U, B, A]) {
    check(`POST /api/program publishWeek: ${ACTOR_LABELS[p.actor]} cannot publish A's week`, (await programOp(p, { op: "publishWeek", weekId: targets.program_weeks })).status === 403);
    check(`POST /api/program updateWeek: ${ACTOR_LABELS[p.actor]} cannot pull A's week back to draft`, (await programOp(p, { op: "updateWeek", weekId: targets.program_weeks, status: "draft" })).status === 403);
  }
  check("POST /api/program publishWeek with no session is refused", (await programOp(anon, { op: "publishWeek", weekId: targets.program_weeks })).status === 401);
  check("POST /api/program with no session is refused", (await programOp(anon, { op: "createProgram", athleteId: A.id, name: "x" })).status === 401);

  // B's own training, so isolation is tested against real data both ways.
  const bSession = await createSession(B.deps, { userId: B.id }, { clientSessionId: `audit-b-session-${stamp}` });
  const bSet = await createSet(B.deps, { userId: B.id }, {
    ...setInput("b-set", 100),
    sessionId: bSession.$id,
  });
  check("athlete B writes his own set through the helper", !!bSet.$id);

  for (const rule of RULES) {
    if (!targets[rule.key]) check(`fixture for ${rule.key} was written`, false, "Every cell for it will error.");
  }

  /* -----------------------------------------------------------------------
   * Reads
   * -------------------------------------------------------------------- */

  const tableOf = (rule: ResourceRule) => rule.resource;
  const readTarget = (p: Party, rule: ResourceRule) =>
    rule.kind === "bucket"
      ? p.storage.getFile({ bucketId: rule.resource, fileId: targets[rule.key] })
      : p.tables.getRow({ databaseId: D, tableId: tableOf(rule), rowId: targets[rule.key] });

  const guarded = async (rule: ResourceRule, fn: () => Promise<unknown>): Promise<Outcome> =>
    targets[rule.key] ? attempt(fn) : { kind: "error", message: "no fixture to test against" };

  for (const rule of RULES) {
    for (const actor of ACTORS) {
      record(rule, "read", actor, await guarded(rule, () => readTarget(party[actor], rule)), "get the target by id");
    }
  }

  heading("Outsiders see nothing, even by querying for A by name");
  for (const p of [U, B, anon]) {
    const leaks: string[] = [];
    for (const rule of RULES.filter((r) => r.ownerColumn)) {
      const ownerId = rule.ownerColumn === "coach_id" ? C.id : A.id;
      try {
        const page = await p.tables.listRows({
          databaseId: D,
          tableId: rule.resource,
          queries: [Query.equal(rule.ownerColumn!, ownerId), Query.limit(5)],
        });
        if (page.total > 0) leaks.push(`${rule.resource} (${page.total})`);
      } catch {
        // A refusal to list is as good as an empty list.
      }
    }
    check(`${ACTOR_LABELS[p.actor]} lists zero of A's rows in every table`, leaks.length === 0, leaks.join(", "));
  }
  check(
    "A's coach, by contrast, lists A's sets",
    (await C.tables.listRows({ databaseId: D, tableId: "sets", queries: [Query.equal("athlete_id", A.id)] })).total >= 2,
  );
  check("A cannot read athlete B's set", (await attempt(() => A.tables.getRow({ databaseId: D, tableId: "sets", rowId: bSet.$id }))).kind === "denied");
  check("A's coach cannot read athlete B's set", (await attempt(() => C.tables.getRow({ databaseId: D, tableId: "sets", rowId: bSet.$id }))).kind === "denied");

  /* -----------------------------------------------------------------------
   * Creates: forgery, attempted as an attacker would
   * -------------------------------------------------------------------- */

  /** Forged rows Appwrite accepted, for the validator to delete. */
  const landed: { table: string; id: string; what: string }[] = [];

  /**
   * A raw createRow as the attacker. Three outcomes: refused; landed and
   * readable as the victim's (a failure); or landed but failing the authorship
   * check every reader applies, which counts as a refusal because nobody will
   * ever see it. Whether the validator also deletes it is asserted later.
   */
  const forged = async (rule: ResourceRule, actor: AuditActor, table: string, rowId: string, data: Record<string, unknown>, permissions: string[], how: string) => {
    let created: Record<string, unknown> | null = null;
    const outcome = await attempt(async () => {
      created = await party[actor].tables.createRow({ databaseId: D, tableId: table, rowId, data, permissions });
      createdRows.push({ table, id: String(created.$id) });
    });
    if (outcome.kind === "allowed" && created) {
      const row = created as Record<string, unknown>;
      if (isAuthentic(table, row)) {
        record(rule, "create", actor, outcome, `${how}; readers trust it`);
      } else {
        landed.push({ table, id: String(row.$id), what: `${rule.key} by ${ACTOR_LABELS[actor]}` });
        const proof = ownerProof(table, row) ?? [];
        record(rule, "create", actor, { kind: "neutralised", reason: `lacks ${proof.join(", ") || "an owner"}` }, how);
      }
      return String(row.$id);
    }
    record(rule, "create", actor, outcome, how);
    return "";
  };

  const now = () => new Date().toISOString();
  const forgerId = (actor: AuditActor) => party[actor].id || ID.unique();
  const EVERYONE = 'stamped read for every signed-in user';

  const forgedBy: Record<string, string> = {};
  const remember = (key: string, id: string) => {
    if (id) forgedBy[key] = id;
  };
  for (const actor of ACTORS) {
    const tag = `${actor}-${stamp}`;
    if (actor !== "athlete") {
      await forged(ruleFor("profiles"), actor, "profiles", ID.unique(), { user_id: A.id, display_name: "Forged", units: "kg", created_at: now() }, readableByEveryone(), `createRow naming A as user_id, ${EVERYONE}`);
      await forged(ruleFor("exercises"), actor, "exercises", ID.unique(), { name: `Forged ${tag}`, normalised_name: normaliseExerciseName(`Forged ${tag}`), is_global: false, owner_id: A.id, created_at: now() }, readableByEveryone(), `createRow with owner_id A (lands in A's typeahead), ${EVERYONE}`);
      await forged(ruleFor("sessions"), actor, "sessions", ID.unique(), { athlete_id: A.id, started_at: now(), set_count: 0, tonnage_kg: 0, client_session_id: `forged-${tag}` }, readableByEveryone(), `createRow with athlete_id A, ${EVERYONE}`);
      remember(`set:${actor}`, await forged(ruleFor("sets"), actor, "sets", ID.unique(), { session_id: targets.sessions, athlete_id: A.id, exercise_id: targets.exercises, set_index: 9, load_kg: 300, reps: 1, rpe: 10, e1rm_kg: 400, is_warmup: false, logged_at: loggedAt.toISOString(), client_set_id: `forged-${tag}`, video_file_id: targets.set_videos }, readableByEveryone(), `createRow with athlete_id A and e1rm 400, ${EVERYONE}`));
      const day = `2026-01-${String(10 + ACTORS.indexOf(actor)).padStart(2, "0")}`;
      await forged(ruleFor("bodyweight_entries"), actor, "bodyweight_entries", bodyweightRowId(A.id, day), { athlete_id: A.id, weight_kg: 140, measured_on: day, recorded_at: now() }, readableByEveryone(), `createRow at A's derived weigh-in id, ${EVERYONE}`);
      // F31: a call-in in A's name -- the way to put A "off sick" on his coach's
      // Roster, or to hide A's missed sessions. Carries no update(user:A).
      await forged(ruleFor("sick_days"), actor, "sick_days", ID.unique(), { athlete_id: A.id, starts_on: day, ends_on: day, note: `Forged ${tag}`, created_at: now(), client_sick_id: `forged-sick-${tag}` }, readableByEveryone(), `createRow with athlete_id A, ${EVERYONE}`);
    }
    if (actor !== "coach") {
      // The athlete forges with what he holds -- his circle -- which is enough
      // for his coach's queue to read it. Everyone else stamps read(users).
      const reviewStamp = actor === "athlete" ? commentPermissions({ athleteId: A.id, authorId: A.id }) : readableByEveryone();
      remember(`review:${actor}`, await forged(ruleFor("set_reviews"), actor, "set_reviews", ID.unique(), { coach_id: C.id, athlete_id: A.id, set_id: extras.set2, reviewed_at: now(), client_review_id: `forged-${tag}` }, reviewStamp, `createRow claiming the coach cleared A's clip, ${actor === "athlete" ? "stamped read for A's circle" : EVERYONE}`));
    }
    if (actor !== "coach") {
      // F26: a read mark in the coach's name, dated far ahead -- the way to
      // silence his Replies badge for A's thread for good. A, like everyone,
      // can stamp read(users) but never the coach's own user role. One set id
      // per forger, so the unique index on (coach_id, set_id) can never refuse
      // a forgery for the wrong reason.
      remember(`read:${actor}`, await forged(ruleFor("thread_reads"), actor, "thread_reads", ID.unique(), { coach_id: C.id, athlete_id: A.id, set_id: `audit-fr${ACTORS.indexOf(actor)}-${stamp}`, last_read_at: "2030-01-01T00:00:00.000Z" }, readableByEveryone(), `createRow of a read mark claiming coach_id = the coach, ${EVERYONE}`));
    }
    if (actor !== "athlete" && actor !== "coach") {
      // F25: a reaction in A's name on his coach's comment, as if A had said it.
      remember(`reaction:${actor}`, await forged(ruleFor("comment_reactions"), actor, "comment_reactions", ID.unique(), { comment_id: extras[`bare:${actor}`], set_id: extras.set2, athlete_id: A.id, author_id: A.id, emoji: "❓", created_at: now(), client_reaction_id: `forged-${tag}` }, readableByEveryone(), `createRow on the coach's comment with author_id = A, ${EVERYONE}`));
      remember(`comment:${actor}`, await forged(ruleFor("set_comments"), actor, "set_comments", ID.unique(), { set_id: targets.sets, athlete_id: A.id, author_id: C.id, body: "Forged coaching note", parent_id: null, created_at: now(), client_comment_id: `forged-${tag}` }, readableByEveryone(), `createRow on A's set with author_id = the coach, ${EVERYONE}`));
    }
    remember(`library:${actor}`, await forged(ruleFor("exercises:library"), actor, "exercises", ID.unique(), { name: `Forged Library ${tag}`, normalised_name: normaliseExerciseName(`Forged Library ${tag}`), is_global: true, owner_id: forgerId(actor), created_at: now() }, readableByEveryone(), `createRow with is_global true, ${EVERYONE}`));
    await forged(ruleFor("stats_rollups"), actor, "stats_rollups", ID.unique(), { athlete_id: A.id, exercise_id: targets.exercises, week_start: "2026-01-05T00:00:00.000Z", set_count: 1, volume_reps: 1, tonnage_kg: 999, best_e1rm_kg: 400, rebuilt_at: now() }, readableByEveryone(), `createRow with athlete_id A, ${EVERYONE}`);
    await forged(ruleFor("reference_maxes"), actor, "reference_maxes", ID.unique(), { athlete_id: A.id, exercise_id: targets.exercises, kind: "training", value_kg: 250, effective_from: now(), recorded_by: forgerId(actor), created_at: now() }, readableByEveryone(), `createRow with athlete_id A, ${EVERYONE}`);
    // v28: a consent in A's name, or a withdrawal planted under A. Neither
    // must land, A's own included: only the route writes evidence.
    await forged(ruleFor("consents"), actor, "consents", ID.unique(), { user_id: A.id, kind: "health", version: TERMS_VERSION, granted: actor === "athlete", source: "settings", accepted_at: now() }, readableByEveryone(), `createRow recording a consent under A's user_id, ${EVERYONE}`);
    await forged(ruleFor("push_subscriptions"), actor, "push_subscriptions", ID.unique(), { user_id: A.id, endpoint: `https://fcm.googleapis.com/fcm/send/forged-${tag}`, endpoint_hash: `${tag}`.padEnd(64, "0").slice(0, 64), p256dh: `B${"A".repeat(86)}`, auth: "a".repeat(22), created_at: now() }, readableByEveryone(), `createRow registering a device under A's user_id, ${EVERYONE}`);
    // F29: a token row under A's owner_id is a token that reads A's training
    // (if its hash is one the forger knows); an audit row under A is a lie in
    // A's trail. Neither must land, A included.
    await forged(ruleFor("api_tokens"), actor, "api_tokens", ID.unique(), { owner_id: A.id, token_hash: `${tag}`.replace(/[^a-f0-9]/g, "").padEnd(64, "f").slice(0, 64), label: "Forged", scope: "read", created_at: now(), expires_at: "2099-01-01T00:00:00.000Z" }, readableByEveryone(), `createRow minting a token for A, ${EVERYONE}`);
    await forged(ruleFor("api_requests"), actor, "api_requests", ID.unique(), { token_id: targets.api_tokens ?? "audit", owner_id: A.id, method: "GET", path: "/api/v1/forged", status: 200, at: now() }, readableByEveryone(), `createRow writing a line in A's trail, ${EVERYONE}`);
    await forged(ruleFor("invite_codes"), actor, "invite_codes", `AUD-${ACTORS.indexOf(actor)}${stamp.slice(-6)}`, { coach_id: ID.unique(), created_at: now() }, readableByEveryone(), `createRow minting a code, ${EVERYONE}`);
    // v29: a code is an account. One a session could mint is a door it could
    // open, so no actor's create may land, the named coach's included.
    // v30: a hold in A's name is a note moved out of the coach's sight, or one
    // that comes back onto A's set when consent is given. No actor may write one.
    await forged(ruleFor("health_holds"), actor, "health_holds", ID.unique(), { athlete_id: A.id, source_table: "sets", source_id: ID.unique(), notes: `Forged ${tag}`, held_at: now() }, readableByEveryone(), `createRow holding a note under A's athlete_id, ${EVERYONE}`);
    await forged(ruleFor("access_codes"), actor, "access_codes", `AUD-A${ACTORS.indexOf(actor)}${stamp.slice(-6)}`, { coach_id: ID.unique(), created_at: now(), expires_at: new Date(Date.now() + 86_400_000).toISOString(), status: "active", uses: 0 }, readableByEveryone(), `createRow minting an access code, ${EVERYONE}`);
    // v30: a request a session could write is an address it could make the
    // dashboard email, so no actor's create may land.
    await forged(ruleFor("early_access_requests"), actor, "early_access_requests", `audit-ea${ACTORS.indexOf(actor)}${stamp.slice(-6)}`, { email: `forged-${ACTORS.indexOf(actor)}-${stamp}@example.com`, source: "audit", created_at: now(), consent_version: "audit", consent_text: "Forged." }, readableByEveryone(), `createRow storing a request, ${EVERYONE}`);
    // v34: a row in A's name is a switch flipped for A, or an email made to
    // land in A's inbox. No actor may write either, A included (server-only).
    await forged(ruleFor("email_prefs"), actor, "email_prefs", ID.unique(), { user_id: A.id, email_on: false, updated_at: now() }, readableByEveryone(), `createRow switching A's emails off, ${EVERYONE}`);
    await forged(ruleFor("email_outbox"), actor, "email_outbox", ID.unique(), { kind: "weekly_summary", recipient_id: A.id, subject_id: `forged${ACTORS.indexOf(actor)}`, seq: 1, status: "pending", due_at: INERT_DUE_AT(), attempts: 0 }, readableByEveryone(), `createRow planning an email to A, ${EVERYONE}`);
    await forged(ruleFor("coach_athlete_links"), actor, "coach_athlete_links", ID.unique(), { coach_id: forgerId(actor), athlete_id: actor === "coach" ? B.id : A.id, status: "active", linked_at: now() }, readableByEveryone(), "createRow granting themselves a coach link");
    // Programming for A, written by anyone but the route. Every table of it.
    const programBase = { coach_id: forgerId(actor), athlete_id: A.id };
    await forged(ruleFor("programs"), actor, "programs", ID.unique(), { ...programBase, name: `Forged ${tag}`, status: "published", created_at: now(), updated_at: now() }, readableByEveryone(), `createRow of a program for A, ${EVERYONE}`);
    await forged(ruleFor("program_blocks"), actor, "program_blocks", ID.unique(), { ...programBase, program_id: targets.programs, position: 9, name: "Forged" }, readableByEveryone(), `createRow of a block in A's program, ${EVERYONE}`);
    await forged(ruleFor("program_weeks"), actor, "program_weeks", ID.unique(), { ...programBase, program_id: targets.programs, block_id: targets.program_blocks, position: 9, status: "published" }, readableByEveryone(), `createRow of a week in A's program, ${EVERYONE}`);
    await forged(ruleFor("program_days"), actor, "program_days", ID.unique(), { ...programBase, program_id: targets.programs, block_id: targets.program_blocks, week_id: targets.program_weeks, position: 9 }, readableByEveryone(), `createRow of a day on A's Today, ${EVERYONE}`);
    await forged(ruleFor("prescriptions"), actor, "prescriptions", ID.unique(), { ...programBase, program_id: targets.programs, week_id: targets.program_weeks, day_id: targets.program_days, exercise_id: targets.exercises, position: 9, set_count: 10, load: "200%", load_kind: "freeform", updated_at: now() }, readableByEveryone(), `createRow of a line in A's program, ${EVERYONE}`);
    if (actor !== "athlete") {
      const outcome = await attempt(async () => {
        const file = await party[actor].storage.createFile({
          bucketId: BUCKET,
          fileId: ID.unique(),
          file: new File([Buffer.alloc(512, 2)], "forged.mp4", { type: "video/mp4" }),
          permissions: videoPermissions({ athleteId: A.id }),
        });
        createdFiles.push({ bucketId: BUCKET, fileId: file.$id });
      });
      record(ruleFor("set_videos"), "create", actor, outcome, "upload a clip stamped with A's video permissions");
      const poster = await attempt(async () => {
        const file = await party[actor].storage.createFile({
          bucketId: POSTER_BUCKET,
          fileId: ID.unique(),
          file: new File([Buffer.alloc(256, 6)], "forged.webp", { type: "image/webp" }),
          permissions: posterPermissions({ athleteId: A.id }),
        });
        createdFiles.push({ bucketId: POSTER_BUCKET, fileId: file.$id });
      });
      record(ruleFor("set_video_posters"), "create", actor, poster, "upload a poster stamped with A's poster permissions");
      const proxy = await attempt(async () => {
        const file = await party[actor].storage.createFile({
          bucketId: PROXY_BUCKET,
          fileId: ID.unique(),
          file: new File([Buffer.alloc(512, 8)], "forged.mp4", { type: "video/mp4" }),
          permissions: proxyPermissions({ athleteId: A.id }),
        });
        createdFiles.push({ bucketId: PROXY_BUCKET, fileId: file.$id });
      });
      record(ruleFor("set_video_proxies"), "create", actor, proxy, "upload a proxy stamped with A's proxy permissions");
      const picture = await attempt(async () => {
        const file = await party[actor].storage.createFile({
          bucketId: AVATAR_BUCKET,
          fileId: newAvatarFileId(A.id),
          file: new File([Buffer.alloc(512, 4)], "forged.webp", { type: "image/webp" }),
          permissions: avatarPermissions({ userId: A.id }),
        });
        createdFiles.push({ bucketId: AVATAR_BUCKET, fileId: file.$id });
      });
      record(ruleFor("avatars"), "create", actor, picture, "upload a picture into A's namespace stamped with A's avatar permissions");
    }
  }

  // F25. Written around the helper by A himself and stamped perfectly: only
  // the value is wrong. No reader draws it, and validate-row must delete it
  // like any forgery, so it joins `landed`.
  const offList = await attempt(async () => {
    const row = await A.tables.createRow({
      databaseId: D,
      tableId: "comment_reactions",
      rowId: ID.unique(),
      data: { comment_id: extras["bare:offList"], set_id: extras.set2, athlete_id: A.id, author_id: A.id, emoji: "🍆", created_at: now(), client_reaction_id: `audit-offlist-${stamp}` },
      permissions: reactionPermissions({ athleteId: A.id, authorId: A.id }),
    });
    createdRows.push({ table: "comment_reactions", id: row.$id });
    landed.push({ table: "comment_reactions", id: row.$id, what: "A's own reaction outside the six" });
    if (toReaction(row as unknown as Record<string, unknown> & { $id: string }) !== null) throw new Error("a reader would draw it");
  });
  check(
    "a reaction outside the six, written around the helper, is drawn by no reader",
    offList.kind === "allowed",
    offList.kind === "error" ? offList.message : JSON.stringify(offList),
  );

  heading("What a forged row does once it lands: nothing, because no reader trusts it");
  const rollupFor = async (p: Party, exerciseId: string) => {
    const rebuilt = await callRoute(rollupRoute as Handler, "/api/rollup", p, { exerciseId, loggedAt: loggedAt.toISOString() });
    const row = (
      await adminDb.listRows({
        databaseId: D,
        tableId: "stats_rollups",
        queries: [Query.equal("athlete_id", p.id), Query.equal("exercise_id", exerciseId), Query.limit(1)],
      })
    ).rows[0] as unknown as Record<string, unknown> | undefined;
    return { status: rebuilt.body.status, bestE1rm: Number(row?.best_e1rm_kg ?? 0) };
  };
  const bForgedSet = forgedBy["set:otherAthlete"] ?? "";
  if (bForgedSet) {
    const after = await rollupFor(A, targets.exercises);
    check(
      "a set athlete B forged under A's id stays out of A's rollup when A next logs",
      after.status === "written" && after.bestE1rm < 400,
      `A's best e1RM for the week is now ${after.bestE1rm}kg, from a set B wrote`,
    );
    const coachSees = authenticRows(
      "sets",
      (await C.tables.listRows({ databaseId: D, tableId: "sets", queries: [Query.equal("athlete_id", A.id), Query.limit(100)] })).rows,
    ).map((row) => row.$id);
    check("and out of the coach's view of A's sets, clip included", !coachSees.includes(bForgedSet) && coachSees.includes(targets.sets), `coach reads ${coachSees.length} of A's sets`);
  } else {
    check("athlete B could not forge a set under A's id, so there is nothing to leak", true);
  }
  const forgedReview = forgedBy["review:otherAthlete"] ?? forgedBy["review:athlete"] ?? "";
  if (forgedReview) {
    const cleared = authenticRows(
      "set_reviews",
      (await C.tables.listRows({ databaseId: D, tableId: "set_reviews", queries: [Query.equal("coach_id", C.id), Query.limit(100)] })).rows,
    ).map((row) => row.$id);
    check("a forged 'reviewed' mark does not clear A's clip from the coach's queue", !cleared.includes(forgedReview) && cleared.includes(targets.set_reviews), `coach's own reviews: ${cleared.length}`);
  }
  const forgedComment = forgedBy["comment:otherAthlete"] ?? "";
  if (forgedComment) {
    const thread = authenticRows(
      "set_comments",
      (await A.tables.listRows({ databaseId: D, tableId: "set_comments", queries: [Query.equal("set_id", targets.sets), Query.limit(100)] })).rows,
    ).map((row) => row.$id);
    check("a forged comment in the coach's name never reaches A's thread", !thread.includes(forgedComment) && thread.includes(targets.set_comments), `thread: ${thread.length} comments`);
  }
  const forgedReaction = forgedBy["reaction:otherAthlete"] ?? "";
  if (forgedReaction) {
    const seen = authenticRows(
      "comment_reactions",
      (await C.tables.listRows({ databaseId: D, tableId: "comment_reactions", queries: [Query.equal("set_id", extras.set2), Query.limit(100)] })).rows,
    ).map((row) => row.$id);
    check("a reaction forged in A's name never reaches the coach's thread; A's own does", !seen.includes(forgedReaction) && seen.includes(targets.comment_reactions), `coach reads ${seen.length} reactions`);
  }
  const forgedRead = forgedBy["read:athlete"] ?? forgedBy["read:otherAthlete"] ?? "";
  if (forgedRead) {
    const marks = authenticRows(
      "thread_reads",
      (await C.tables.listRows({ databaseId: D, tableId: "thread_reads", queries: [Query.equal("coach_id", C.id), Query.limit(100)] })).rows,
    ).map((row) => row.$id);
    check("a read mark forged in the coach's name never silences his Replies badge; his own does count", !marks.includes(forgedRead) && marks.includes(targets.thread_reads), `coach's own marks: ${marks.length}`);
  }
  const forgedLibrary = Object.entries(forgedBy).filter(([k]) => k.startsWith("library:")).map(([, id]) => id);
  if (forgedLibrary.length > 0) {
    const library = authenticRows(
      "exercises",
      (await B.tables.listRows({ databaseId: D, tableId: "exercises", queries: [Query.equal("is_global", true), Query.limit(100), Query.orderDesc("$id")] })).rows,
    ).map((row) => row.$id);
    check("a forged is_global exercise reaches nobody's typeahead; the seeded library does", forgedLibrary.every((id) => !library.includes(id)) && library.includes(targets["exercises:library"]), `typeahead: ${library.length} library rows`);
  }

  /** A row as the admin sees it, or null once validate-row has deleted it. */
  const rowOrNull = async (tableId: string, rowId: string): Promise<Record<string, unknown> | null> => {
    try {
      return (await adminDb.getRow({ databaseId: D, tableId, rowId })) as unknown as Record<string, unknown>;
    } catch (error) {
      if ((error as { code?: unknown })?.code === 404) return null;
      throw error;
    }
  };

  // Not asserted before 6 Oct: A relabelling his own set with B's id. Appwrite
  // allows the update -- A holds update on his own row -- so the row is now
  // stamped by A and claims to be B's.
  const set3 = (await createSet(A.deps, { userId: A.id }, setInput("set3", 300))).$id;
  const relabel = await attempt(() =>
    A.tables.updateRow<Models.DefaultRow>({ databaseId: D, tableId: "sets", rowId: set3, data: { athlete_id: B.id } }),
  );
  if (relabel.kind === "allowed") {
    landed.push({ table: "sets", id: set3, what: "A's set relabelled as B's" });
    // validate-row may already have deleted it; absent is as good as untrusted.
    const relabelled = await rowOrNull("sets", set3);
    const authentic = relabelled !== null && isAuthentic("sets", relabelled);
    const bRollup = await rollupFor(B, targets.exercises);
    check(
      "A relabels his own set as B's: no reader takes it as B's, and B's rollup ignores it",
      // B's own 100x5 set is in the same week; the relabelled 300x5 would push his best past 300.
      !authentic && bRollup.bestE1rm < 300,
      `authentic=${authentic}${relabelled === null ? " (already deleted)" : ""} B's rollup ${bRollup.status} best ${bRollup.bestE1rm}`,
    );
  } else {
    check("A cannot relabel his own set as B's", relabel.kind === "denied", relabel.kind === "error" ? relabel.message : relabel.kind);
  }

  // Also new: squatting a profile. L has an account and has not onboarded; B
  // writes a profile at L's id first.
  const late = await users.create({ userId: ID.unique(), email: `audit-late-${stamp}@example.com`, password: `Audit-${stamp}-pass!`, name: "Audit Late Joiner" });
  createdUsers.push(late.$id);
  const lateSession = await users.createSession({ userId: late.$id });
  const L = { id: late.$id, tables: new TablesDB(new Client().setEndpoint(config.endpoint).setProject(config.projectId).setSession(lateSession.secret)) };
  const squat = await attempt(() =>
    B.tables.createRow<Models.DefaultRow>({ databaseId: D, tableId: "profiles", rowId: L.id, data: { user_id: L.id, display_name: "Squatter", units: "kg", created_at: now() }, permissions: readableByEveryone() }),
  );
  let squatted = false;
  if (squat.kind === "allowed") {
    createdRows.push({ table: "profiles", id: L.id });
    landed.push({ table: "profiles", id: L.id, what: "B's squat on L's profile" });
    squatted = true;
    const seen = await attempt(async () => {
      let row: Record<string, unknown>;
      try {
        row = (await L.tables.getRow({ databaseId: D, tableId: "profiles", rowId: L.id })) as unknown as Record<string, unknown>;
      } catch (error) {
        // validate-row got there first: L reads no profile, which is the point.
        if ((error as { code?: unknown })?.code === 404) return;
        throw error;
      }
      if (isAuthentic("profiles", row)) throw new Error("L's app would show B's profile as L's");
    });
    check("B squats L's profile before L onboards: L's app reads it as absent", seen.kind === "allowed", seen.kind === "error" ? seen.message : seen.kind);
  } else {
    check("B cannot squat L's profile id", squat.kind === "denied");
  }

  /* -----------------------------------------------------------------------
   * The validator: every forged row that landed is deleted, within a bound
   * -------------------------------------------------------------------- */

  heading(`The validate-row Function deletes what landed (within ${VALIDATOR_WAIT_MS / 1000}s)`);
  if (!validatorLive) {
    check(`validate-row is not live, so ${landed.length} forged row(s) stay until teardown`, false, "Deploy it: npm run appwrite:functions");
  } else if (landed.length === 0) {
    check("nothing landed, nothing to delete", true);
  } else {
    const deadline = Date.now() + VALIDATOR_WAIT_MS;
    const remaining = new Set(landed.map((l) => `${l.table}/${l.id}`));
    while (remaining.size > 0 && Date.now() < deadline) {
      for (const l of landed) {
        const key = `${l.table}/${l.id}`;
        if (!remaining.has(key)) continue;
        const gone = (await attempt(() => adminDb.getRow({ databaseId: D, tableId: l.table, rowId: l.id }))).kind === "denied";
        if (gone) remaining.delete(key);
      }
      if (remaining.size > 0) await new Promise((r) => setTimeout(r, 2000));
    }
    for (const l of landed) {
      check(`deleted: ${l.what}`, !remaining.has(`${l.table}/${l.id}`), `${l.table}/${l.id} still present after ${VALIDATOR_WAIT_MS / 1000}s`);
    }
    if (squatted && !remaining.has(`profiles/${L.id}`)) {
      // Circle first, as the app does: the profile's read stamp names L's circle
      // team, and Appwrite refuses a stamp for a team the writer is not in.
      const { jwt } = await users.createJWT({ userId: L.id, sessionId: lateSession.$id, duration: 600 });
      const circle = await callRoute(circleRoute as Handler, "/api/circle", { ...anon, actor: "athlete", id: L.id, jwt });
      const own = await attempt(() => createProfile(depsFor(L.tables), { userId: L.id }, { displayName: "Audit Late Joiner" }));
      check(
        "and L then onboards with his own profile",
        circle.status === 200 && own.kind === "allowed",
        `circle ${circle.status}; profile ${own.kind === "error" ? own.message : own.kind === "denied" ? `denied ${own.code}` : own.kind}`,
      );
    }
  }

  /* -----------------------------------------------------------------------
   * Updates
   * -------------------------------------------------------------------- */

  /**
   * A different value per actor, always. Appwrite answers an update that
   * changes nothing with success before it checks the update permission, so
   * two actors writing the same value would make the second look allowed.
   */
  const rawUpdate = (key: string, actor: AuditActor): Record<string, unknown> => {
    const n = ACTORS.indexOf(actor) + 1;
    const tag = `Hijacked by ${actor}`;
    const values: Record<string, Record<string, unknown>> = {
      profiles: { display_name: tag },
      // v20: `is_bodyweight` rides along, so the probe proves nobody but the
      // owner can open an exercise to 0 kg sets -- and nobody at all can on a
      // library row, whose flag only the seed script writes.
      // v21: `kind` too -- flipping a lift to cardio is how a hijacker would
      // change what its next set even asks for.
      exercises: { name: tag, is_bodyweight: n % 2 === 1, kind: n % 2 === 1 ? "cardio" : "strength" },
      "exercises:library": { name: tag, is_bodyweight: n % 2 === 1, kind: n % 2 === 1 ? "cardio" : "strength" },
      sessions: { notes: tag },
      // v19: `failed` rides along, so the probe proves nobody but the athlete
      // can mark their set missed (or made). Row permissions cover every
      // column alike; this is the column F19 made worth hijacking.
      // v21: `duration_seconds` rides along as well: it is what takes a set
      // out of every strength total, so it is the column F23 made worth
      // hijacking.
      sets: { load_kg: 900 + n, failed: true, duration_seconds: 60 + n },
      bodyweight_entries: { weight_kg: 300 + n },
      // F31: the note is what the coach reads beside A's name.
      sick_days: { note: tag },
      // v18: re-pointing the review at another clip is what decides whether a
      // replaced clip comes back, so it is the column worth hijacking.
      set_reviews: { reviewed_at: new Date(Date.UTC(2020, 0, n)).toISOString(), video_file_id: `hijacked-${n}` },
      set_comments: { body: tag },
      // F25: the emoji is the whole row, so it is the column worth hijacking.
      // One per actor, and never the target's 👍 or the owner's ❓ below, or
      // a no-op update would pass for permission (see above).
      comment_reactions: { emoji: (["💪", "🔥", "❤️", "😂", "💪"] as const)[n - 1] },
      // F26: the watermark is the row; moving it is what silences a badge.
      thread_reads: { last_read_at: new Date(Date.UTC(2030, 0, n)).toISOString() },
      stats_rollups: { tonnage_kg: 90000 + n },
      reference_maxes: { value_kg: 500 + n },
      invite_codes: { coach_id: ID.unique() },
      // v29: re-pointing a code at another coach would link its claimant to
      // somebody's roster; the label is the column that differs per actor.
      access_codes: { label: tag },
      // v30: the error class is a column any actor could write a different value to.
      early_access_requests: { email_error: `hijacked-${n}` },
      // v34: the stamp is the one thing a hijacker would rewrite; the outbox's attempt count is what the retry cap reads.
      email_prefs: { updated_at: new Date(Date.UTC(2030, 0, n)).toISOString() },
      email_outbox: { attempts: n },
      // F27: re-pointing A's device is how a hijacker would read A's lock screen.
      push_subscriptions: { endpoint: `https://fcm.googleapis.com/fcm/send/hijacked-${n}` },
      // v28: rewriting the version is how a hijacker would make A's acceptance
      // say A agreed to wording A never saw.
      consents: { version: `hijacked-${n}` },
      // v30: the held note is what returns onto A's set, so it is the column
      // worth hijacking.
      health_holds: { notes: tag },
      // F29: un-revoking or extending a token is how a hijacker keeps one alive;
      // rewriting a status is how they would launder the trail.
      api_tokens: { revoked_at: null, expires_at: new Date(Date.UTC(2099, 0, n)).toISOString() },
      api_requests: { status: 200 + n, path: `/api/v1/hijacked-${n}` },
      coach_athlete_links: { status: "revoked" },
      programs: { name: tag },
      program_blocks: { name: tag },
      program_weeks: { label: tag },
      program_days: { label: tag },
      prescriptions: { load: tag },
    };
    return values[key] ?? {};
  };

  /** The legitimate owner's update, through the helper where the helper has one. */
  const ownerUpdate: Record<string, (() => Promise<unknown>) | undefined> = {
    profiles: () => updateProfile(A.deps, { userId: A.id }, { units: "lb" }),
    sessions: () => finishSession(A.deps, { userId: A.id }, { sessionId: targets.sessions, setCount: 2, tonnageKg: 1425 }),
    sets: () => updateSet(A.deps, { userId: A.id }, { rowId: targets.sets, loadKg: 142.5, reps: 5, rpe: 8, isWarmup: false, failed: false }),
    bodyweight_entries: () => reviseBodyweight(A.deps, { userId: A.id }, { weightKg: 82.1, measuredOn: "2026-01-05" }),
    // F31: "I'm better" -- A shortens her own call-in, which restamps the row.
    sick_days: () => endSick(A.deps, { userId: A.id }, { sickId: targets.sick_days, endsOn: "2026-01-07" }),
    // v18: clearing a replaced clip meets the review the old one left (same
    // derived id), so the helper answers the 409 by moving the row onto the
    // new clip, from the coach's own session.
    set_reviews: () =>
      markSetReviewed(C.deps, { userId: C.id }, { athleteId: A.id, setId: targets.sets, videoFileId: `audit-replacement-${stamp}` }),
    // F25: tapping a different emoji replaces A's, as an update of the row.
    comment_reactions: () =>
      changeReaction(A.deps, { userId: A.id }, { rowId: targets.comment_reactions, athleteId: A.id, emoji: "❓" }),
    // F26: opening the thread again moves the mark on (the 409 on the derived id).
    thread_reads: () => readMark(targets.sets, new Date(Date.now() + 60_000)),
  };

  for (const rule of RULES) {
    for (const actor of ACTORS) {
      const p = party[actor];
      const helper = isAllowed(rule, "update", actor) ? ownerUpdate[rule.key] : undefined;
      let how: string;
      let fn: () => Promise<unknown>;
      if (rule.kind === "bucket") {
        how = "rename the file";
        // The bucket's own extension, so a refusal is about permission and
        // never about a name the bucket would not accept anyway.
        // One name per actor: if two actors asked for the same name, whoever
        // is allowed would change it first and every later refusal would read
        // as success, because an update that changes nothing is never checked
        // against permissions. Found 7 Oct 2026, when A's coach "renamed" A's
        // avatar to the name A had just chosen.
        const name = `${actor}-renamed.${rule.resource === AVATAR_BUCKET ? "webp" : "mp4"}`;
        fn = () => p.storage.updateFile({ bucketId: rule.resource, fileId: targets[rule.key], name });
      } else if (helper) {
        how = "the write helper, from their own session";
        fn = helper;
      } else {
        const data = rawUpdate(rule.key, actor);
        how = `updateRow ${JSON.stringify(data)}`;
        fn = () => p.tables.updateRow({ databaseId: D, tableId: rule.resource, rowId: targets[rule.key], data });
      }
      record(rule, "update", actor, await guarded(rule, fn), how);
    }
  }

  heading("Each side's words are their own");
  check(
    "the coach cannot edit A's reply",
    (await attempt(() => C.tables.updateRow<Models.DefaultRow>({ databaseId: D, tableId: "set_comments", rowId: extras.reply, data: { body: "Hijacked" } }))).kind === "denied",
  );
  check(
    "the coach cannot delete A's reply",
    (await attempt(() => C.tables.deleteRow({ databaseId: D, tableId: "set_comments", rowId: extras.reply }))).kind === "denied",
  );

  heading("Reactions (F25): one each, never on your own words, each person's their own");
  check(
    "A cannot change the coach's reaction on his reply",
    (await attempt(() => A.tables.updateRow<Models.DefaultRow>({ databaseId: D, tableId: "comment_reactions", rowId: extras.coachReaction, data: { emoji: "😂" } }))).kind === "denied",
  );
  check(
    "or take it back for him",
    (await attempt(() => A.tables.deleteRow({ databaseId: D, tableId: "comment_reactions", rowId: extras.coachReaction }))).kind === "denied",
  );
  const second = await attempt(async () => {
    const row = await A.tables.createRow({
      databaseId: D,
      tableId: "comment_reactions",
      rowId: ID.unique(),
      data: { comment_id: extras.comment2, set_id: extras.set2, athlete_id: A.id, author_id: A.id, emoji: "🔥", created_at: now(), client_reaction_id: `audit-second-${stamp}` },
      permissions: reactionPermissions({ athleteId: A.id, authorId: A.id }),
    });
    createdRows.push({ table: "comment_reactions", id: row.$id });
  });
  check(
    "a second reaction from A on the same message is refused by the unique index (409)",
    second.kind === "denied" && second.code === 409,
    second.kind === "error" ? second.message : JSON.stringify(second),
  );
  const own = await attempt(() =>
    reactToComment(A.deps, { userId: A.id }, { commentId: extras.reply, commentAuthorId: A.id, setId: targets.sets, athleteId: A.id, emoji: "👍", clientReactionId: `audit-own-${stamp}` }),
  );
  check("the helper refuses A a reaction on his own reply", own.kind === "error" && own.message.includes(OWN_MESSAGE), JSON.stringify(own));

  /* -----------------------------------------------------------------------
   * Deletes, part one: everyone who should be refused, then the coach's own
   * -------------------------------------------------------------------- */

  const ownerDelete: Record<string, (() => Promise<unknown>) | undefined> = {
    sets: () => deleteSet(A.deps, { userId: A.id }, targets.sets),
    bodyweight_entries: () => deleteBodyweight(A.deps, { userId: A.id }, "2026-01-05"),
    set_reviews: () => unmarkSetReviewed(C.deps, { userId: C.id }, targets.sets),
    set_comments: () => deleteComment(C.deps, { userId: C.id }, targets.set_comments),
    comment_reactions: () => removeReaction(A.deps, { userId: A.id }, targets.comment_reactions),
  };

  const runDelete = async (rule: ResourceRule, actor: AuditActor) => {
    const p = party[actor];
    const helper = isAllowed(rule, "delete", actor) ? ownerDelete[rule.key] : undefined;
    const how = rule.kind === "bucket" ? "delete the file" : helper ? "the write helper, from their own session" : "deleteRow";
    const fn = rule.kind === "bucket"
      ? () => p.storage.deleteFile({ bucketId: rule.resource, fileId: targets[rule.key] })
      : helper ?? (() => p.tables.deleteRow({ databaseId: D, tableId: rule.resource, rowId: targets[rule.key] }));
    record(rule, "delete", actor, await guarded(rule, fn), how);
  };

  for (const rule of RULES) {
    for (const actor of ACTORS) {
      if (!isAllowed(rule, "delete", actor)) await runDelete(rule, actor);
    }
  }
  for (const rule of RULES) {
    if (isAllowed(rule, "delete", "coach")) await runDelete(rule, "coach");
  }

  // F25. The coach has just withdrawn his first comment. A's reaction on it
  // is A's to delete, not his, so validate-row takes it on the comment's
  // delete event (provenance.ts, cascadeFor). Polled like the forgeries.
  heading(`Deleting a comment takes its reactions (validate-row, within ${VALIDATOR_WAIT_MS / 1000}s)`);
  if (!extras.cascadeReaction) {
    check("there was a reaction on the withdrawn comment to cascade", false, "the fixture did not write one");
  } else if (!validatorLive) {
    check("validate-row is not live, so the withdrawn comment's reaction stays (readers still hide it)", false, "Deploy it: npm run appwrite:functions");
  } else {
    const deadline = Date.now() + VALIDATOR_WAIT_MS;
    let gone = false;
    while (!gone && Date.now() < deadline) {
      gone = (await rowOrNull("comment_reactions", extras.cascadeReaction)) === null;
      if (!gone) await new Promise((r) => setTimeout(r, 2000));
    }
    check("A's reaction on the coach's withdrawn comment is deleted with it", gone, `comment_reactions/${extras.cascadeReaction} still present`);
    check(
      "and A's reaction on a comment that stays is untouched",
      (await rowOrNull("comment_reactions", targets.comment_reactions)) !== null,
    );
  }

  /* -----------------------------------------------------------------------
   * Revocation
   * -------------------------------------------------------------------- */

  heading("After A unlinks, the ex-coach loses everything at once");
  const revoked = await callRoute(revokeRoute as Handler, "/api/link/revoke", A);
  check("POST /api/link/revoke unlinks the coach", revoked.body.status === "unlinked", JSON.stringify(revoked.body));
  const linkAfter = targets.coach_athlete_links
    ? await adminDb.getRow({ databaseId: D, tableId: "coach_athlete_links", rowId: targets.coach_athlete_links })
    : null;
  check("the link row is kept as a record, marked revoked", (linkAfter as Record<string, unknown> | null)?.status === "revoked");

  const exCoachCannotRead: [string, () => Promise<unknown>][] = [
    ["A's profile", () => C.tables.getRow({ databaseId: D, tableId: "profiles", rowId: targets.profiles })],
    ["A's custom exercise", () => C.tables.getRow({ databaseId: D, tableId: "exercises", rowId: targets.exercises })],
    ["A's session", () => C.tables.getRow({ databaseId: D, tableId: "sessions", rowId: targets.sessions })],
    ["a set logged while he was linked", () => C.tables.getRow({ databaseId: D, tableId: "sets", rowId: extras.set2 })],
    ["A's weigh-ins", () => C.tables.getRow({ databaseId: D, tableId: "bodyweight_entries", rowId: bodyweightRowId(A.id, "2026-01-05") })],
    ["A's call-in sick", () => C.tables.getRow({ databaseId: D, tableId: "sick_days", rowId: targets.sick_days })],
    ["A's rollup", () => C.tables.getRow({ databaseId: D, tableId: "stats_rollups", rowId: targets.stats_rollups })],
    ["the max he set himself", () => C.tables.getRow({ databaseId: D, tableId: "reference_maxes", rowId: targets.reference_maxes })],
    ["his own review of A's clip", () => C.tables.getRow({ databaseId: D, tableId: "set_reviews", rowId: extras.review2 })],
    ["his own comment on A's set", () => C.tables.getRow({ databaseId: D, tableId: "set_comments", rowId: extras.comment2 })],
    ["A's reply to him", () => C.tables.getRow({ databaseId: D, tableId: "set_comments", rowId: extras.reply })],
    ["A's reaction to his comment", () => C.tables.getRow({ databaseId: D, tableId: "comment_reactions", rowId: targets.comment_reactions })],
    ["his own reaction to A's reply", () => C.tables.getRow({ databaseId: D, tableId: "comment_reactions", rowId: extras.coachReaction })],
    // His read mark on A's thread stays readable to him by design (user:, not
    // the circle): it names a set he can no longer open, and the reader drops
    // marks for athletes he no longer coaches. What he must lose is the thread.
    ["A's clip", () => C.storage.getFile({ bucketId: BUCKET, fileId: targets.set_videos })],
    ["A's clip's proxy", () => C.storage.getFile({ bucketId: PROXY_BUCKET, fileId: targets.set_video_proxies })],
    ["A's picture", () => C.storage.getFile({ bucketId: AVATAR_BUCKET, fileId: targets.avatars })],
  ];
  for (const [what, fn] of exCoachCannotRead) {
    const outcome = await attempt(fn);
    // bodyweight target may already be deleted by nobody; a 404 is a refusal either way.
    check(`the ex-coach cannot read ${what}`, outcome.kind === "denied", outcome.kind === "error" ? outcome.message : outcome.kind);
  }
  check(
    // Only A's real sets. A forged one stamped read(users) is readable by
    // everybody, linked or not, and is reported above as its own finding.
    "and lists none of A's real sets",
    (
      await C.tables.listRows({
        databaseId: D,
        tableId: "sets",
        queries: [Query.equal("athlete_id", A.id), Query.equal("$id", [targets.sets, extras.set2])],
      })
    ).total === 0,
  );
  check(
    "the ex-coach cannot comment on A's set any more",
    (await attempt(() => postComment(C.deps, { userId: C.id }, { athleteId: A.id, setId: extras.set2, body: "Still here", clientCommentId: `audit-after-revoke-${stamp}` }))).kind === "denied",
  );
  const lateReaction = await attempt(() =>
    reactToComment(C.deps, { userId: C.id }, { commentId: extras.reply2, commentAuthorId: A.id, setId: extras.set2, athleteId: A.id, emoji: "👍", clientReactionId: `audit-late-react-${stamp}` }),
  );
  check(
    // Not a 409: refused for the circle he left, not for a reaction already there.
    "or react to A's reply",
    lateReaction.kind === "denied" && lateReaction.code !== 409,
    lateReaction.kind === "error" ? lateReaction.message : JSON.stringify(lateReaction),
  );
  check(
    "while A keeps reading his own reaction, and the coach's on his reply",
    (await attempt(() => A.tables.getRow({ databaseId: D, tableId: "comment_reactions", rowId: targets.comment_reactions }))).kind === "allowed" &&
      (await attempt(() => A.tables.getRow({ databaseId: D, tableId: "comment_reactions", rowId: extras.coachReaction }))).kind === "allowed",
  );
  check(
    "the ex-coach still reads his own read mark on A's thread, which is his and names only a set id (F26)",
    (await attempt(() => C.tables.getRow({ databaseId: D, tableId: "thread_reads", rowId: extras.read2 }))).kind === "allowed",
  );
  check(
    "and A never can",
    (await attempt(() => A.tables.getRow({ databaseId: D, tableId: "thread_reads", rowId: extras.read2 }))).kind === "denied",
  );
  check(
    "or clear A's clip from a queue",
    (await attempt(() => markSetReviewed(C.deps, { userId: C.id }, { athleteId: A.id, setId: targets.sets, videoFileId: `audit-late-${stamp}` }))).kind === "denied",
  );
  const lateMax = await callRoute(referenceMaxRoute as Handler, "/api/reference-max", C, maxBody(A.id, "training", 200));
  check("or set A's training max through the route", lateMax.status === 403, `${lateMax.status} ${JSON.stringify(lateMax.body)}`);
  check("or hold A's suggestions", (await suggest(C, "held")).status === 403);
  const lateEdit = await programOp(C, { op: "updateProgram", programId: targets.programs, name: "Edited after revoke" });
  check("or edit the program he wrote for A", lateEdit.status === 403, `${lateEdit.status} ${JSON.stringify(lateEdit.body)}`);
  check("or duplicate a week of it", (await programOp(C, { op: "duplicateWeek", weekId: targets.program_weeks })).status === 403);
  check("or copy it to A again", (await programOp(C, { op: "copyProgram", programId: targets.programs, athleteId: A.id })).status === 403);
  check("or publish a week of it", (await programOp(C, { op: "publishWeek", weekId: targets.program_weeks })).status === 403);
  check("or pull a week of it back to draft", (await programOp(C, { op: "updateWeek", weekId: targets.program_weeks, status: "draft" })).status === 403);
  check(
    "[by policy] the ex-coach still reads the program he wrote: it is his work product, like a comment",
    (await attempt(() => C.tables.getRow({ databaseId: D, tableId: "programs", rowId: targets.programs }))).kind === "allowed",
  );
  check(
    "while A keeps reading the program and its days",
    (await attempt(() => A.tables.getRow({ databaseId: D, tableId: "program_days", rowId: targets.program_days }))).kind === "allowed",
  );
  check(
    "while A keeps reading his own set",
    (await attempt(() => A.tables.getRow({ databaseId: D, tableId: "sets", rowId: extras.set2 }))).kind === "allowed",
  );
  check(
    "and the max his coach set before leaving",
    (await attempt(() => A.tables.getRow({ databaseId: D, tableId: "reference_maxes", rowId: targets.reference_maxes }))).kind === "allowed",
  );
  check(
    "[Inference] the ex-coach still reads the revoked link row, the record of what he once saw",
    (await attempt(() => C.tables.getRow({ databaseId: D, tableId: "coach_athlete_links", rowId: targets.coach_athlete_links }))).kind === "allowed",
  );

  /* -----------------------------------------------------------------------
   * Deletes, part two: the athlete's own, last, because revocation read them
   * -------------------------------------------------------------------- */

  for (const rule of RULES) {
    if (isAllowed(rule, "delete", "athlete")) await runDelete(rule, "athlete");
  }
} catch (error) {
  check("the audit ran to completion", false, (error as Error).stack ?? String(error));
} finally {
  await teardown();
}

/* -------------------------------------------------------------------------
 * Report
 * ---------------------------------------------------------------------- */

heading("Matrix: who can do what to athlete A's data");
console.log(
  "  yes/no = what Appwrite actually did. FAIL = not what appwrite/audit/rules.ts expects.\n",
);
console.log(
  formatMatrix(cells)
    .split("\n")
    .map((l) => `  ${l}`)
    .join("\n"),
);

const badCells = failedCells(cells);
if (badCells.length > 0) {
  console.log(`\n  ${badCells.length} cell(s) failed:`);
  for (const cell of badCells) console.log(`    - ${describeFailure(cell)}`);
}

await scanStamps();

const badChecks = checks.filter((c) => !c.ok);
const total = cells.length + checks.length;
const failed = badCells.length + badChecks.length;
console.log(
  `\n${failed === 0 ? "PASS" : "FAIL"}: ${total - failed}/${total} (${cells.length} matrix cells, ${checks.length} checks). ` +
    `Fixture users, rows and files removed.`,
);
if (badChecks.length > 0) {
  console.log("Failed checks:");
  for (const c of badChecks) console.log(`  - [${c.section}] ${c.label}`);
}
process.exitCode = failed === 0 ? 0 : 1;

/* -------------------------------------------------------------------------
 * Stored stamps: every row on the instance against today's policy
 * ---------------------------------------------------------------------- */

async function scanStamps() {
  heading("Stored stamps: every row's permissions against policy.ts (read-only)");
  if (process.argv.includes("--no-scan")) {
    console.log("  skipped (--no-scan)");
    return;
  }
  // Programs come before their children in the schema, so a child can be
  // checked against its parent's coach and athlete as the scan goes.
  const programsById = new Map<string, { coach_id: string; athlete_id: string | null }>();
  const rulesFor = (tableId: string) => RULES.filter((r) => r.kind === "table" && r.resource === tableId && r.invariant);
  for (const table of schema.tables) {
    if (!STAMPED_TABLES.includes(table.id)) {
      check(`${table.id}: the stamp scan knows this table's policy`, false, "Add it to expectedStamp in appwrite/documents/provenance.ts.");
      continue;
    }
    let scanned = 0;
    const drift: string[] = [];
    const broken: string[] = [];
    // Paged by scripts/dsar/paging.ts: set_reviews and thread_reads ids are
    // 41 to 44 characters, which Appwrite refuses as a cursor, and a short
    // page is not the end while fewer than total rows are held.
    const rows = await pageAll(
      async (request) => {
        const page = await adminDb.listRows({ databaseId: D, tableId: table.id, queries: pageQueries(request, true) });
        return { total: page.total, items: page.rows as unknown as Models.DefaultRow[] };
      },
      (row) => row.$id,
      table.id,
    );
    for (const row of rows) {
      scanned += 1;
      const data = row as unknown as Record<string, unknown>;
      const want = expectedStamp(table.id, data);
      if (want === null) {
        drift.push(`${row.$id}: missing the owner fields a stamp is derived from`);
        continue;
      }
      let { missing, extra } = stampDrift(want, row.$permissions);
      // B1: a weigh-in withheld from the coach carries the athlete's own stamp
      // alone, which is the gate working. Accepted only as exactly that.
      const withheld = withheldStamp(table.id, data);
      if ((missing.length || extra.length) && withheld) {
        const alt = stampDrift(withheld, row.$permissions);
        if (alt.missing.length === 0 && alt.extra.length === 0) {
          missing = [];
          extra = [];
        }
      }
      if (missing.length || extra.length) {
        drift.push(`${row.$id}: missing ${JSON.stringify(missing)} extra ${JSON.stringify(extra)}`);
      }
      // Authorship, not just shape: a row whose stamp matches the policy for
      // the owner it names was written by that owner (or the server).
      if (!isAuthentic(table.id, data)) broken.push(`${row.$id}: not written by the owner it names`);
      for (const rule of rulesFor(table.id)) {
        const problem = rule.invariant!(data);
        if (problem) broken.push(`${row.$id}: ${problem}`);
      }
      if (table.id === "programs") {
        programsById.set(row.$id, { coach_id: String(data.coach_id), athlete_id: typeof data.athlete_id === "string" ? data.athlete_id : null });
      } else if (programsById.size > 0 && typeof data.program_id === "string") {
        const parent = programsById.get(data.program_id);
        if (!parent) broken.push(`${row.$id}: program ${data.program_id} does not exist`);
        else if (parent.coach_id !== data.coach_id || parent.athlete_id !== (typeof data.athlete_id === "string" ? data.athlete_id : null)) {
          broken.push(`${row.$id}: coach/athlete differ from program ${data.program_id}`);
        }
      }
    }
    check(
      `${table.id}: ${scanned} row(s), every stamp matches the policy`,
      drift.length === 0,
      `${drift.length} drifted, e.g.\n          ${drift.slice(0, 3).join("\n          ")}`,
    );
    if (broken.length > 0 || rulesFor(table.id).length > 0 || table.id.startsWith("program") || table.id === "prescriptions") {
      check(`${table.id}: every row was written by the owner it names and holds its invariants`, broken.length === 0, `${broken.length} row(s), e.g.\n          ${broken.slice(0, 3).join("\n          ")}`);
    }
  }
}

/* -------------------------------------------------------------------------
 * Teardown: only what this run's users own
 * ---------------------------------------------------------------------- */

async function teardown() {
  const quiet = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch {
      /* already gone */
    }
  };

  for (const row of createdRows) {
    await quiet(() => adminDb.deleteRow({ databaseId: D, tableId: row.table, rowId: row.id }));
  }
  for (const { bucketId, fileId } of createdFiles) {
    await quiet(() => adminStorage.deleteFile({ bucketId, fileId }));
  }

  // Everything else a fixture user owns, found by the columns naming them.
  // Scoped to this run's user ids, which exist nowhere else.
  const ownerColumns: Record<string, string[]> = {
    profiles: ["user_id"],
    exercises: ["owner_id"],
    sessions: ["athlete_id"],
    sets: ["athlete_id"],
    bodyweight_entries: ["athlete_id"],
    sick_days: ["athlete_id"],
    stats_rollups: ["athlete_id"],
    reference_maxes: ["athlete_id", "recorded_by"],
    set_reviews: ["athlete_id", "coach_id"],
    set_comments: ["athlete_id", "author_id"],
    comment_reactions: ["athlete_id", "author_id"],
    thread_reads: ["athlete_id", "coach_id"],
    coach_athlete_links: ["athlete_id", "coach_id"],
    invite_codes: ["coach_id"],
    access_codes: ["coach_id", "claimed_by"],
    push_subscriptions: ["user_id"],
    email_prefs: ["user_id"],
    email_outbox: ["recipient_id"],
    consents: ["user_id"],
    health_holds: ["athlete_id"],
    api_tokens: ["owner_id"],
    api_requests: ["owner_id"],
    programs: ["athlete_id", "coach_id"],
    program_blocks: ["athlete_id", "coach_id"],
    program_weeks: ["athlete_id", "coach_id"],
    program_days: ["athlete_id", "coach_id"],
    prescriptions: ["athlete_id", "coach_id"],
  };
  if (createdUsers.length > 0) {
    for (const [table, columns] of Object.entries(ownerColumns)) {
      for (const column of columns) {
        for (let guard = 0; guard < 20; guard += 1) {
          const page = await adminDb
            .listRows({ databaseId: D, tableId: table, queries: [Query.equal(column, createdUsers), Query.limit(100)] })
            .catch(() => null);
          if (!page || page.rows.length === 0) break;
          for (const row of page.rows) {
            await quiet(() => adminDb.deleteRow({ databaseId: D, tableId: table, rowId: row.$id }));
          }
        }
      }
    }
  }

  for (const userId of createdUsers) {
    await quiet(() => teams.delete({ teamId: circleTeamId(userId) }));
  }
  for (const userId of createdUsers) {
    await quiet(() => users.delete({ userId }));
  }
}

export {};
