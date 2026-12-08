/**
 * Drives the health-consent gate (B1, docs/health-consent-gate.md) against a
 * live Appwrite. WRITTEN, NOT RUN: it needs everything in "Before running".
 *
 *   NEXT_PUBLIC_CONSENT_FLOW=on npm run build && npx next start -p 3130
 *   E2E_BASE_URL=http://localhost:3130 npm run e2e:health-gate
 *
 * Before running, all of these must be true, and the script checks the first
 * two and says so rather than reporting a page of confusing failures:
 *
 *   1. The server is built with NEXT_PUBLIC_CONSENT_FLOW=on (POST
 *      /api/consent/sync answers 401 without a token; with the flag off it
 *      answers 404).
 *   2. Schema v30 is applied (`health_holds` exists). It is NOT applied by
 *      this script or by the PR that adds it: `npm run appwrite:setup -- --dry-run`
 *      first, then `npm run appwrite:setup`, per docs/health-consent-gate.md.
 *   3. The validate-row Function is deployed from this branch with its
 *      variable HEALTH_CONSENT_GATE set to "on" (`npm run appwrite:functions`
 *      deploys it "off"; flip the variable in the console). Without it the
 *      "bypassing the UI" section fails, which is the point: the browser's
 *      check alone is not enforcement.
 *
 * What only a real Appwrite can show, and the unit tests cannot:
 *
 *   - re-stamping a row really does take it out of a coach's reach, asking
 *     Appwrite directly with the coach's own session;
 *   - re-stamping a file really does stop a coach reading a clip they know
 *     the id of;
 *   - the validate-row Function really does fire on a session's direct write
 *     and make it safe, and on a chunked upload's file event (which of the
 *     two events Appwrite sends for a chunked upload is [Unverified]; this is
 *     the check that settles it);
 *   - a withdrawal followed by a re-grant puts every value back;
 *   - the delete path (round-4 N8): a weigh-in and a clip created well after
 *     an athlete's withdrawal are REMOVED (`remove-row`, `remove-file`), not
 *     just withheld. The other sections write inside the 5-minute clock margin
 *     (CLOCK_SKEW_MS), where the Function only ever withholds, so without this
 *     one nothing live exercises deletion. It needs a withdrawal row dated
 *     before the margin, which only a server-side create with a chosen
 *     `$createdAt` can make. [Unverified] that Appwrite honours one: the
 *     section checks, and prints NOT RUN (never PASS) if it does not.
 *
 * Every assertion about what a coach sees uses the coach's own session and
 * the browser SDK, the way a client that skips the UI would.
 *
 * Creates throwaway users, a circle, rows and a file, and removes them. It
 * writes to the project it is pointed at, so it is run by hand against dev,
 * never by CI and never against production.
 */
import { ID, Query, Storage, TablesDB, Teams, Users } from "node-appwrite";
import { Client as WebClient, Storage as WebStorage, TablesDB as WebTablesDB } from "appwrite";
import { createServerClient } from "../appwrite/server-client";
import { serverAppwriteConfig } from "../appwrite/env";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
import { addCoachToCircle, ensureCircle } from "../appwrite/documents/circle-admin";
import { circleTeamId } from "../appwrite/documents/circle";
import { bodyweightPermissions, consentPermissions, sessionPermissions, setPermissions, videoPermissions } from "../appwrite/documents/policy";
import { HEALTH_CONSENT_VERSION, PRIVACY_VERSION, TERMS_VERSION } from "../lib/legal/versions";
import { HEALTH_SWITCH_COPY } from "../lib/legal/health-gate-copy";

dedupeSdkWarnings();

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3100";
const config = serverAppwriteConfig();
const admin = createServerClient(config);
const users = new Users(admin);
const teams = new Teams(admin);
const adminDb = new TablesDB(admin);
const adminStorage = new Storage(admin);
const D = config.databaseId;
const stamp = Date.now();

const results: boolean[] = [];
const check = (label: string, ok: boolean, detail = "") => {
  results.push(ok);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` (${detail})` : ""}`);
};
/** A check that could not be made. Never counted as a pass, and reported in the summary. */
const notRun: string[] = [];
const skipped = (label: string, why: string) => {
  notRun.push(label);
  console.log(`  NOT RUN  ${label} (${why})`);
};

/** A browser-shaped client carrying one person's session, like the app's. */
const sessionClient = (secret: string) => new WebClient().setEndpoint(config.endpoint).setProject(config.projectId).setSession(secret);
const dbOf = (secret: string) => new WebTablesDB(sessionClient(secret));
const filesOf = (secret: string) => new WebStorage(sessionClient(secret));

const mkUser = (tag: string, name: string) =>
  users.create({ userId: `e2ehg${tag}${stamp}`, email: `e2e-hgate-${tag}-${stamp}@sticksnboulders.test`, password: `Pw-${stamp}-${tag}A1!`, name });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Polls until `fn` is true or the Function has had long enough (events are asynchronous). */
async function eventually(fn: () => Promise<boolean>, seconds = 20): Promise<boolean> {
  for (let i = 0; i < seconds; i += 1) {
    if (await fn()) return true;
    await sleep(1000);
  }
  return fn();
}

// --- preflight -------------------------------------------------------------
console.log("Preflight");
const probe = await fetch(`${BASE}/api/consent/sync`, { method: "POST" }).catch(() => null);
if (!probe || probe.status !== 401) {
  console.error(
    `POST ${BASE}/api/consent/sync answered ${probe?.status ?? "nothing"}, not 401. Build and start the server with NEXT_PUBLIC_CONSENT_FLOW=on.`,
  );
  process.exit(2);
}
try {
  await adminDb.listRows({ databaseId: D, tableId: "health_holds", queries: [Query.limit(1)] });
} catch {
  console.error("The health_holds table does not exist. Schema v30 is not applied (npm run appwrite:setup, after a dry run).");
  process.exit(2);
}
check("the flag is on and v30 is applied", true);

const athlete = await mkUser("a", "Gate Athlete");
const coach = await mkUser("c", "Gate Coach");
const created: { table: string; id: string }[] = [];
const files: Array<{ bucketId: string; id: string }> = [];
let failure: unknown = null;
/** The third account, made only for the delete path. */
let withdrawnAthlete: Awaited<ReturnType<typeof mkUser>> | null = null;

const post = async (path: string, jwt: string, body?: unknown) => {
  const response = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${jwt}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, unknown> };
};

const upload = async (secretJwt: string, fileId: string, athleteId: string, bucketId = "set_videos") => {
  const bytes = Buffer.from("fixture clip");
  const form = new FormData();
  form.append("fileId", fileId);
  for (const p of videoPermissions({ athleteId })) form.append("permissions[]", p);
  form.append("file", new File([bytes], "clip.mp4", { type: "video/mp4" }), "clip.mp4");
  const response = await fetch(`${config.endpoint}/storage/buckets/${bucketId}/files`, {
    method: "POST",
    headers: {
      "x-appwrite-project": config.projectId,
      "x-appwrite-jwt": secretJwt,
      "content-range": `bytes 0-${bytes.length - 1}/${bytes.length}`,
      "x-appwrite-id": fileId,
    },
    body: form,
  });
  files.push({ bucketId, id: fileId });
  return response.status;
};

try {
  await ensureCircle(teams, athlete.$id);
  await ensureCircle(teams, coach.$id);
  await addCoachToCircle(teams, athlete.$id, coach.$id);
  const athleteSecret = (await users.createSession({ userId: athlete.$id })).secret;
  const coachSecret = (await users.createSession({ userId: coach.$id })).secret;
  const athleteDb = dbOf(athleteSecret);
  const coachDb = dbOf(coachSecret);
  const coachFiles = filesOf(coachSecret);
  const athleteJwt = (await users.createJWT({ userId: athlete.$id })).jwt;
  const A = athlete.$id;

  const coachSees = async (tableId: string) =>
    (await coachDb.listRows({ databaseId: D, tableId, queries: [Query.equal("athlete_id", A), Query.limit(100)] })).rows as unknown as Array<Record<string, unknown>>;
  const coachCanReadFile = (fileId: string) => coachFiles.getFile({ bucketId: "set_videos", fileId }).then(() => true, () => false);

  // --- the athlete agrees, then records health data the ordinary way ---------
  console.log("\nAn athlete who has agreed to health information");
  const agree = await post("/api/consent", athleteJwt, {
    source: "welcome",
    consents: [
      { kind: "age18", version: TERMS_VERSION, granted: true },
      { kind: "terms", version: TERMS_VERSION, granted: true },
      { kind: "privacy", version: PRIVACY_VERSION, granted: true },
      { kind: "health", version: HEALTH_CONSENT_VERSION, granted: true },
    ],
  });
  check("records the consent", agree.status === 200);

  const sessionId = ID.unique();
  await athleteDb.createRow({
    databaseId: D, tableId: "sessions", rowId: sessionId,
    data: { athlete_id: A, started_at: new Date().toISOString(), client_session_id: sessionId, set_count: 1, tonnage_kg: 500, notes: "Slept badly" },
    permissions: sessionPermissions({ athleteId: A }),
  });
  created.push({ table: "sessions", id: sessionId });
  const clipId = `e2ehgclip${stamp}`;
  check("uploads a clip", [200, 201].includes(await upload(athleteJwt, clipId, A)));
  const setId = ID.unique();
  await athleteDb.createRow({
    databaseId: D, tableId: "sets", rowId: setId,
    data: {
      session_id: sessionId, athlete_id: A, exercise_id: "e2e", set_index: 0, load_kg: 100, reps: 5, logged_at: new Date().toISOString(),
      client_set_id: setId, notes: "Left knee twinged", video_file_id: clipId,
    },
    permissions: setPermissions({ athleteId: A }),
  });
  created.push({ table: "sets", id: setId });
  const day = new Date().toISOString().slice(0, 10);
  const weighId = `${A}_${day.replace(/-/g, "")}`.slice(0, 36);
  await athleteDb.createRow({
    databaseId: D, tableId: "bodyweight_entries", rowId: weighId,
    data: { athlete_id: A, weight_kg: 90.2, measured_on: day, recorded_at: new Date().toISOString() },
    permissions: bodyweightPermissions({ athleteId: A }),
  });
  created.push({ table: "bodyweight_entries", id: weighId });
  await sleep(2000); // let the Function look at them: with consent held it must change nothing

  check("the coach reads the weigh-in", (await coachSees("bodyweight_entries")).length === 1);
  const seenSet = (await coachSees("sets"))[0];
  check("the coach reads the set's note and clip pointer", seenSet?.notes === "Left knee twinged" && seenSet?.video_file_id === clipId);
  check("the coach reads the session note", (await coachSees("sessions"))[0]?.notes === "Slept badly");
  check("the coach can read the clip itself", await coachCanReadFile(clipId));

  // --- withdrawal ------------------------------------------------------------
  console.log("\nThe athlete turns health information off on Me");
  const withdrawn = await post("/api/consent", athleteJwt, {
    source: "settings",
    consents: [{ kind: "health", version: HEALTH_CONSENT_VERSION, granted: false }],
  });
  const sync = withdrawn.body.sync as { direction?: string; complete?: boolean } | undefined;
  check("the route answers that the sync withheld and finished", withdrawn.status === 200 && sync?.direction === "withhold" && sync?.complete === true, JSON.stringify(withdrawn.body.sync));
  check("the coach, asking Appwrite directly, no longer reads the weigh-in", (await coachSees("bodyweight_entries")).length === 0);
  const afterSet = (await coachSees("sets"))[0];
  check("the coach still reads the set's load and reps", afterSet?.load_kg === 100 && afterSet?.reps === 5);
  check("but not its note", !afterSet?.notes);
  check("nor its clip pointer", !afterSet?.video_file_id);
  check("nor the session note", !(await coachSees("sessions"))[0]?.notes);
  check("and cannot read the clip even knowing its id", !(await coachCanReadFile(clipId)));
  check("nor list the held values", (await coachSees("health_holds")).length === 0);
  const mine = (await athleteDb.listRows({ databaseId: D, tableId: "health_holds", queries: [Query.equal("athlete_id", A), Query.limit(10)] })).rows;
  check("the athlete keeps what they wrote, in the hold", mine.length === 2);
  check("nothing was deleted: the weigh-in is still the athlete's", (await adminDb.getRow({ databaseId: D, tableId: "bodyweight_entries", rowId: weighId }).then(() => true, () => false)));

  // --- going round the browser ----------------------------------------------
  console.log("\nA client that skips the UI and writes health data anyway");
  const day2 = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const weigh2 = `${A}_${day2.replace(/-/g, "")}`.slice(0, 36);
  await athleteDb.createRow({
    databaseId: D, tableId: "bodyweight_entries", rowId: weigh2,
    data: { athlete_id: A, weight_kg: 91, measured_on: day2, recorded_at: new Date().toISOString() },
    permissions: bodyweightPermissions({ athleteId: A }),
  });
  created.push({ table: "bodyweight_entries", id: weigh2 });
  const set2 = ID.unique();
  await athleteDb.createRow({
    databaseId: D, tableId: "sets", rowId: set2,
    data: { session_id: sessionId, athlete_id: A, exercise_id: "e2e", set_index: 1, load_kg: 105, reps: 3, logged_at: new Date().toISOString(), client_set_id: set2, notes: "Written round the browser" },
    permissions: setPermissions({ athleteId: A }),
  });
  created.push({ table: "sets", id: set2 });
  const clip2 = `e2ehgclipb${stamp}`;
  await upload(athleteJwt, clip2, A);

  // Round 3: the Function deletes only what was created while the athlete's
  // withdrawal had been in force for more than the 5-minute clock margin
  // (CLOCK_SKEW_MS). This one is seconds after it, so it is withheld, not removed.
  check(
    "the new weigh-in is withheld from the coach by the validate-row Function and kept (HEALTH_CONSENT_GATE on?)",
    await eventually(async () => !(await coachSees("bodyweight_entries")).some((r) => r.$id === weigh2)) &&
      (await adminDb.getRow({ databaseId: D, tableId: "bodyweight_entries", rowId: weigh2 }).then(() => true, () => false)),
  );
  check(
    "the new set's note never reaches the coach",
    await eventually(async () => !(await coachSees("sets")).some((r) => r.$id === set2 && r.notes)),
  );
  check(
    "the set itself is kept: only its note moved into a hold",
    (await coachSees("sets")).some((r) => r.$id === set2 && r.load_kg === 105),
  );
  check(
    "the new clip is withheld from the coach and kept (or its upload event does not fire, which this line settles)",
    await eventually(async () => !(await coachCanReadFile(clip2))) &&
      (await adminStorage.getFile({ bucketId: "set_videos", fileId: clip2 }).then(() => true, () => false)),
  );

  // --- the sync route, as the app calls it -----------------------------------
  const again = await post("/api/consent/sync", athleteJwt);
  check("POST /api/consent/sync on an already withheld account changes nothing and finishes", again.status === 200 && (again.body.sync as { complete?: boolean })?.complete === true);

  // --- re-grant --------------------------------------------------------------
  console.log("\nThe athlete turns it back on");
  const granted = await post("/api/consent", athleteJwt, {
    source: "settings",
    consents: [{ kind: "health", version: HEALTH_CONSENT_VERSION, granted: true }],
  });
  const restore = granted.body.sync as { direction?: string; complete?: boolean } | undefined;
  check("the route answers that the sync restored and finished", granted.status === 200 && restore?.direction === "restore" && restore?.complete === true);
  check("the coach reads the first weigh-in again", (await coachSees("bodyweight_entries")).some((r) => r.$id === weighId));
  const restored = (await coachSees("sets")).find((r) => r.$id === setId);
  check("and the original note and clip pointer", restored?.notes === "Left knee twinged" && restored?.video_file_id === clipId);
  check("and the clip itself", await coachCanReadFile(clipId));
  check("and the hold is gone", (await adminDb.listRows({ databaseId: D, tableId: "health_holds", queries: [Query.equal("athlete_id", A)] })).total <= 1);

  // --- the screens (copy only; the layout is covered by the unit tests) -------
  console.log("\nThe words on Me");
  check("withdrawal copy says nothing is deleted", /Nothing is deleted/.test(HEALTH_SWITCH_COPY.offEffect));

  // --- the delete path (round-4 N8) ------------------------------------------
  // The sections above all write within seconds of the withdrawal, inside the
  // 5-minute margin, so the Function only ever withholds. Here the withdrawal
  // row is written by the admin client with a `$createdAt` and `accepted_at`
  // an hour and two hours in the past, so what the athlete then writes is
  // outside the margin and must be removed. The Function compares the judged
  // row with the consent row's own `$createdAt` (round-4 N5), which is why the
  // backdate has to be on `$createdAt`, not only on `accepted_at`.
  console.log("\nThe delete path: a write well after a withdrawal is removed, not just withheld");
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
  const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const lone = await mkUser("w", "Gate Withdrawn");
  withdrawnAthlete = lone;
  const W = lone.$id;
  const consentRow = (granted: boolean, at: string) =>
    adminDb.createRow({
      databaseId: D,
      tableId: "consents",
      rowId: ID.unique(),
      // `$createdAt` in `data` is how the restore sends it too; [Unverified] that 1.9.6 honours it.
      data: { user_id: W, kind: "health", version: HEALTH_CONSENT_VERSION, granted, source: "settings", accepted_at: at, $createdAt: at },
      permissions: consentPermissions({ userId: W }),
    });
  let backdated = false;
  let why = "";
  try {
    await consentRow(true, twoHoursAgo);
    const withdrawal = await consentRow(false, hourAgo);
    backdated = Date.parse(String(withdrawal.$createdAt)) <= Date.now() - 30 * 60_000;
    why = backdated ? "" : `the server stamped the withdrawal row ${String(withdrawal.$createdAt)}, not ${hourAgo}`;
  } catch (error) {
    why = `the server refused a consents row with a chosen $createdAt: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (!backdated) {
    skipped("a weigh-in created after a backdated withdrawal is removed (remove-row)", why);
    skipped("a clip uploaded after a backdated withdrawal is removed (remove-file)", why);
    console.log("        The delete path could not be tested here. The Function's unit tests cover it; nothing live does.");
  } else {
    await ensureCircle(teams, W);
    const lonerSecret = (await users.createSession({ userId: W })).secret;
    const lonerJwt = (await users.createJWT({ userId: W })).jwt;
    const lonerDb = dbOf(lonerSecret);
    const wDay = new Date().toISOString().slice(0, 10);
    const wWeigh = `${W}_${wDay.replace(/-/g, "")}`.slice(0, 36);
    await lonerDb.createRow({
      databaseId: D, tableId: "bodyweight_entries", rowId: wWeigh,
      data: { athlete_id: W, weight_kg: 77, measured_on: wDay, recorded_at: new Date().toISOString() },
      permissions: bodyweightPermissions({ athleteId: W }),
    });
    created.push({ table: "bodyweight_entries", id: wWeigh });
    const wClip = `e2ehgclipw${stamp}`;
    await upload(lonerJwt, wClip, W);
    check(
      "the weigh-in written an hour after the withdrawal is removed by the Function (remove-row), not just withheld",
      await eventually(async () => !(await adminDb.getRow({ databaseId: D, tableId: "bodyweight_entries", rowId: wWeigh }).then(() => true, () => false))),
    );
    check(
      "the clip uploaded an hour after the withdrawal is removed by the Function (remove-file), not just withheld",
      await eventually(async () => !(await adminStorage.getFile({ bucketId: "set_videos", fileId: wClip }).then(() => true, () => false))),
    );
  }
} catch (error) {
  failure = error;
  console.error("\nThe run stopped:", error);
} finally {
  // --- teardown: only what this run created -----------------------------------
  for (const { table, id } of created) await adminDb.deleteRow({ databaseId: D, tableId: table, rowId: id }).catch(() => {});
  for (const { bucketId, id } of files) await adminStorage.deleteFile({ bucketId, fileId: id }).catch(() => {});
  for (const clip of [`e2ehgclip${stamp}`, `e2ehgclipb${stamp}`, `e2ehgclipw${stamp}`]) {
    for (const bucketId of ["set_videos", "set_video_posters", "set_video_proxies"]) {
      await adminStorage.deleteFile({ bucketId, fileId: bucketId === "set_videos" ? clip : `${clip}_${bucketId === "set_video_posters" ? "poster" : "proxy"}` }).catch(() => {});
    }
  }
  for (const user of [athlete, coach, ...(withdrawnAthlete ? [withdrawnAthlete] : [])]) {
    for (const table of ["health_holds", "bodyweight_entries", "sets", "sessions", "consents"]) {
      const column = table === "consents" ? "user_id" : "athlete_id";
      for (let guard = 0; guard < 10; guard += 1) {
        const page = await adminDb.listRows({ databaseId: D, tableId: table, queries: [Query.equal(column, user.$id), Query.limit(100)] }).catch(() => null);
        if (!page || page.rows.length === 0) break;
        for (const row of page.rows) await adminDb.deleteRow({ databaseId: D, tableId: table, rowId: row.$id }).catch(() => {});
      }
    }
    await teams.delete({ teamId: circleTeamId(user.$id) }).catch(() => {});
    await users.delete({ userId: user.$id }).catch(() => {});
  }
}

const failed = results.filter((ok) => !ok).length;
console.log(
  failed === 0 && !failure
    ? `\n${results.length}/${results.length} passed. Throwaway accounts, rows and files removed.`
    : `\n${failed} of ${results.length} FAILED${failure ? " and the run stopped early" : ""}.`,
);
if (notRun.length > 0) {
  console.log(`${notRun.length} check(s) NOT RUN, so not passed: ${notRun.join("; ")}.`);
}
process.exitCode = failed === 0 && !failure ? 0 : 1;
