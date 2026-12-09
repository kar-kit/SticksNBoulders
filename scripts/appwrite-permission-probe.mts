/**
 * Proves the permission model against the live instance.
 *
 *   npm run appwrite:probe
 *
 * Every permission below comes from appwrite/documents/policy.ts -- the real
 * policy the app uses, not a restatement of it. Unit tests prove the policy
 * emits the strings we intend; this proves Appwrite then honours them, which
 * is the half no amount of mocking can establish.
 *
 * Creates throwaway users, a circle team and a handful of rows, then removes
 * them all. Point it at dev, never at anything with real athletes on it.
 * Superseded as the pre-ship gate by `npm run appwrite:audit` (Order 38),
 * which also writes through user sessions. See docs/permission-audit.md.
 */
import { Client, ID, Query, Storage, TablesDB, Teams, Users, type Models } from "node-appwrite";
import { createServerClient } from "../appwrite/server-client";
import { serverAppwriteConfig } from "../appwrite/env";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
import { probeOutcome } from "./appwrite-permission-probe-outcome";
import { circleTeamId, CIRCLE_ROLES } from "../appwrite/documents/circle";
import {
  accessCodePermissions,
  bodyweightPermissions,
  consentPermissions,
  healthHoldPermissions,
  withheldBodyweightPermissions,
  exercisePermissions,
  invitePermissions,
  linkPermissions,
  referenceMaxPermissions,
  videoPermissions,
  rollupPermissions,
  setPermissions,
} from "../appwrite/documents/policy";

dedupeSdkWarnings();

const config = serverAppwriteConfig();
const admin = createServerClient(config);
const adminDb = new TablesDB(admin);
const adminStorage = new Storage(admin);
const users = new Users(admin);
const teams = new Teams(admin);
const db = config.databaseId;
const stamp = Date.now();

const results: { ok: boolean; label: string }[] = [];
const check = (label: string, ok: boolean) => {
  results.push({ ok, label });
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}`);
};

const cannotFile = async (label: string, fn: () => Promise<unknown>) => {
  try { await fn(); check(label, false); } catch { check(label, true); }
};

const canRead = async (client: TablesDB, tableId: string, rowId: string) => {
  try {
    await client.getRow({ databaseId: db, tableId, rowId });
    return true;
  } catch {
    return false;
  }
};

const clientFor = async (userId: string) => {
  const session = await users.createSession({ userId });
  return new Client()
    .setEndpoint(config.endpoint)
    .setProject(config.projectId)
    .setSession(session.secret);
};

const sessionFor = async (userId: string) => new TablesDB(await clientFor(userId));

const mkUser = async (tag: string, name: string) => {
  const user = await users.create({ userId: ID.unique(), email: `probe-${tag}-${stamp}@example.com`, password: "Probe-pass-123!", name });
  made.users.push(user.$id);
  return user;
};

/**
 * Everything the probe makes is written down as it is made, so the teardown
 * (a `finally`) removes it when a check throws part way as well as when the run
 * ends cleanly. Before this a throw skipped it and left throwaway users, a
 * circle team, rows and a clip on the instance.
 */
const made = {
  rows: [] as { tableId: string; rowId: string }[],
  files: [] as { bucketId: string; fileId: string }[],
  teams: [] as string[],
  users: [] as string[],
};
const createRow = adminDb.createRow.bind(adminDb);
adminDb.createRow = (async (params: { tableId: string }) => {
  const row = await createRow(params as never);
  made.rows.push({ tableId: params.tableId, rowId: row.$id });
  return row;
}) as unknown as typeof adminDb.createRow;
const createTeam = teams.create.bind(teams);
teams.create = (async (params: { teamId: string }) => {
  const team = await createTeam(params as never);
  made.teams.push(team.$id);
  return team;
}) as unknown as typeof teams.create;

const strays: string[] = [];
try {
  // --- cast -------------------------------------------------------------
  const joey = await mkUser("joey", "Joey Pang");
  const ruairi = await mkUser("ruairi", "Ruairi Deane");
  const sam = await mkUser("sam", "Sam Tierney");
  const louis = await mkUser("louis", "Louis Byrne");

  const joeyDb = await sessionFor(joey.$id);
  const ruairiDb = await sessionFor(ruairi.$id);
  const samDb = await sessionFor(sam.$id);
  const louisDb = await sessionFor(louis.$id);

  const joeyCircle = await teams.create({ teamId: circleTeamId(joey.$id), name: "Joey Pang — circle" });
  const samCircle = await teams.create({ teamId: circleTeamId(sam.$id), name: "Sam Tierney — circle" });
  await teams.createMembership({ teamId: joeyCircle.$id, userId: joey.$id, roles: [CIRCLE_ROLES.athlete] });
  await teams.createMembership({ teamId: samCircle.$id, userId: sam.$id, roles: [CIRCLE_ROLES.athlete] });

  const newSet = (athleteId: string, tag: string, loadKg: number) =>
    adminDb.createRow({
      databaseId: db, tableId: "sets", rowId: ID.unique(),
      data: {
        session_id: ID.unique(), athlete_id: athleteId, exercise_id: ID.unique(),
        set_index: 1, load_kg: loadKg, reps: 5,
        logged_at: new Date().toISOString(), client_set_id: `probe-${tag}-${stamp}`,
      },
      permissions: setPermissions({ athleteId }),
    });

  console.log("\nBefore any coach exists");
  // Logged during dogfooding, months before Ruairi is linked. The whole reason
  // for the circle team: this row must become visible retroactively.
  const oldSet = await newSet(joey.$id, "old", 142.5);
  check("Joey reads his own set", await canRead(joeyDb, "sets", oldSet.$id));
  check("Ruairi, unlinked, cannot read it", !(await canRead(ruairiDb, "sets", oldSet.$id)));
  check("Ruairi, unlinked, lists 0 sets", (await ruairiDb.listRows({ databaseId: db, tableId: "sets" })).total === 0);

  console.log("\nAfter linking Ruairi to Joey");
  await adminDb.createRow({
    databaseId: db, tableId: "coach_athlete_links", rowId: ID.unique(),
    data: { coach_id: ruairi.$id, athlete_id: joey.$id, status: "active", linked_at: new Date().toISOString() },
    permissions: linkPermissions({ coachId: ruairi.$id, athleteId: joey.$id }),
  });
  const ruairiMembership = await teams.createMembership({
    teamId: joeyCircle.$id, userId: ruairi.$id, roles: [CIRCLE_ROLES.coach],
  });
  check("Ruairi reads the set logged BEFORE he was linked", await canRead(ruairiDb, "sets", oldSet.$id));

  const newerSet = await newSet(joey.$id, "new", 150);
  check("Ruairi reads a set logged after linking", await canRead(ruairiDb, "sets", newerSet.$id));

  let coachCouldWrite = false;
  try {
    await ruairiDb.updateRow({ databaseId: db, tableId: "sets", rowId: oldSet.$id, data: { load_kg: 999 } });
    coachCouldWrite = true;
  } catch { /* expected */ }
  check("Ruairi CANNOT rewrite Joey's logged work", !coachCouldWrite);

  console.log("\nIsolation between athletes");
  const samSet = await newSet(sam.$id, "sam", 120);
  check("Ruairi cannot read Sam, whom he does not coach", !(await canRead(ruairiDb, "sets", samSet.$id)));
  check("Sam cannot read Joey", !(await canRead(samDb, "sets", oldSet.$id)));
  await teams.createMembership({ teamId: samCircle.$id, userId: louis.$id, roles: [CIRCLE_ROLES.coach] });
  check("Louis, coaching only Sam, reads Sam", await canRead(louisDb, "sets", samSet.$id));
  check("Louis cannot read Joey", !(await canRead(louisDb, "sets", oldSet.$id)));
  check(
    "Ruairi lists only Joey's sets",
    (await ruairiDb.listRows({ databaseId: db, tableId: "sets" })).total === 2,
  );

  console.log("\nExercises");
  const globalEx = await adminDb.createRow({
    databaseId: db, tableId: "exercises", rowId: ID.unique(),
    data: { name: `Probe Global ${stamp}`, normalised_name: `probe global ${stamp}`, is_global: true, created_at: new Date().toISOString() },
    permissions: exercisePermissions({ athleteId: joey.$id, isGlobal: true }),
  });
  const customEx = await adminDb.createRow({
    databaseId: db, tableId: "exercises", rowId: ID.unique(),
    data: { name: `Probe Custom ${stamp}`, normalised_name: `probe custom ${stamp}`, is_global: false, owner_id: joey.$id, created_at: new Date().toISOString() },
    permissions: exercisePermissions({ athleteId: joey.$id, isGlobal: false }),
  });
  check("anyone signed in reads a library exercise", await canRead(samDb, "exercises", globalEx.$id));
  check("Ruairi reads Joey's custom exercise, so the queue can name it", await canRead(ruairiDb, "exercises", customEx.$id));
  check("Sam cannot read Joey's custom exercise", !(await canRead(samDb, "exercises", customEx.$id)));

  console.log("\nInvite codes");
  // The code IS the row id, so this is also the proof that Appwrite accepts one.
  const inviteCode = `SNB-P${String(stamp).slice(-4)}`;
  const invite = await adminDb.createRow({
    databaseId: db, tableId: "invite_codes", rowId: inviteCode,
    data: { coach_id: ruairi.$id, created_at: new Date().toISOString() },
    permissions: invitePermissions({ coachId: ruairi.$id }),
  });
  check("the code is the row id", invite.$id === inviteCode);
  check("Ruairi reads his own code", await canRead(ruairiDb, "invite_codes", inviteCode));
  check("Joey cannot read it, even though Ruairi coaches him", !(await canRead(joeyDb, "invite_codes", inviteCode)));
  check("Sam cannot read it", !(await canRead(samDb, "invite_codes", inviteCode)));
  check(
    "nobody can list the table and link themselves to every coach",
    (await samDb.listRows({ databaseId: db, tableId: "invite_codes" })).total === 0,
  );

  console.log("\nAccess codes (v29)");
  // Server-only and read by nobody: stricter than invite_codes, whose coach
  // reads their own row. Written by the API key with the policy's empty stamp.
  const accessCode = `EA-P${String(stamp).slice(-7)}`;
  const accessRow = await adminDb.createRow({
    databaseId: db, tableId: "access_codes", rowId: accessCode,
    data: { coach_id: ruairi.$id, label: "probe", created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString(), status: "active", uses: 0 },
    permissions: accessCodePermissions(),
  });
  check("the code is the row id", accessRow.$id === accessCode);
  check("Ruairi, whom it names, cannot read it", !(await canRead(ruairiDb, "access_codes", accessCode)));
  check("Joey cannot read it", !(await canRead(joeyDb, "access_codes", accessCode)));
  check("Sam cannot read it", !(await canRead(samDb, "access_codes", accessCode)));
  check(
    "nobody can list the table and read every code",
    (await samDb.listRows({ databaseId: db, tableId: "access_codes" })).total === 0 &&
      (await ruairiDb.listRows({ databaseId: db, tableId: "access_codes" })).total === 0,
  );

  console.log("\nReference maxes");
  /**
   * The table where the coach is the author, and still may not write from a
   * browser. Appwrite polices who reads a row, not what the row says: with any
   * table-level create, a stranger could write a row carrying Joey's athlete_id,
   * stamp it read("users"), and that invented number would be what Joey's
   * percentages resolve against. So every client-side create below must fail --
   * the coach's and the athlete's included -- and the real writes go through the
   * API key behind app/api/reference-max.
   */
  const refMaxData = (athleteId: string, recordedBy: string, valueKg: number) => ({
    athlete_id: athleteId,
    exercise_id: globalEx.$id,
    kind: "training",
    value_kg: valueKg,
    effective_from: new Date().toISOString(),
    recorded_by: recordedBy,
    created_at: new Date().toISOString(),
  });

  const coachMax = await adminDb.createRow<Models.DefaultRow>({
    databaseId: db, tableId: "reference_maxes", rowId: ID.unique(),
    data: refMaxData(joey.$id, ruairi.$id, 180),
    permissions: referenceMaxPermissions({ athleteId: joey.$id }),
  });
  const athleteMax = await adminDb.createRow<Models.DefaultRow>({
    databaseId: db, tableId: "reference_maxes", rowId: ID.unique(),
    data: { ...refMaxData(joey.$id, joey.$id, 185), kind: "tested" },
    permissions: referenceMaxPermissions({ athleteId: joey.$id }),
  });

  check("Joey reads the max his coach set", await canRead(joeyDb, "reference_maxes", coachMax.$id));
  check("Ruairi reads it too", await canRead(ruairiDb, "reference_maxes", coachMax.$id));
  check("Sam reads neither", !(await canRead(samDb, "reference_maxes", coachMax.$id)));
  check(
    "and cannot list the table to find them",
    (await samDb.listRows({ databaseId: db, tableId: "reference_maxes" })).total === 0,
  );

  console.log("\nConsents (v28)");
  /**
   * Consent evidence: read by its owner alone, written by nobody from a session.
   * Ruairi coaches Joey at this point and still must not read whether Joey
   * agreed to health data. Written here with the key, as POST /api/consent does.
   */
  const consentData = (userId: string, kind: string, granted: boolean) => ({
    user_id: userId,
    kind,
    version: "2026-11-28",
    granted,
    source: "welcome",
    accepted_at: new Date().toISOString(),
  });
  const joeyConsent = await adminDb.createRow<Models.DefaultRow>({
    databaseId: db, tableId: "consents", rowId: ID.unique(),
    data: consentData(joey.$id, "health", true),
    permissions: consentPermissions({ userId: joey.$id }),
  });
  check("Joey reads his own consent row", await canRead(joeyDb, "consents", joeyConsent.$id));
  check("his coach cannot, though he is linked", !(await canRead(ruairiDb, "consents", joeyConsent.$id)));
  check("nor can Sam", !(await canRead(samDb, "consents", joeyConsent.$id)));
  check(
    "and nobody else can list the table to find it",
    (await ruairiDb.listRows({ databaseId: db, tableId: "consents" })).total === 0,
  );

  // v30 (B1, docs/health-consent-gate.md): a note held back from the coach, and
  // a weigh-in withheld from the circle. The second is the premise the whole
  // gate rests on: that re-stamping a row takes it out of a coach's reach even
  // when the coach asks Appwrite directly.
  console.log("\nHealth holds and withheld weigh-ins (v30)");
  const joeyHold = await adminDb.createRow<Models.DefaultRow>({
    databaseId: db, tableId: "health_holds", rowId: `probe${stamp}`.slice(0, 36),
    data: { athlete_id: joey.$id, source_table: "sets", source_id: `probe${stamp}`.slice(0, 36), notes: "Probe held note", held_at: new Date().toISOString() },
    permissions: healthHoldPermissions({ athleteId: joey.$id }),
  });
  check("Joey reads his own held note", await canRead(joeyDb, "health_holds", joeyHold.$id));
  check("his coach cannot, though he is linked", !(await canRead(ruairiDb, "health_holds", joeyHold.$id)));
  check("nor can Sam", !(await canRead(samDb, "health_holds", joeyHold.$id)));
  check("and nobody can list the table to find it", (await ruairiDb.listRows({ databaseId: db, tableId: "health_holds" })).total === 0);
  const weighIn = await adminDb.createRow<Models.DefaultRow>({
    databaseId: db, tableId: "bodyweight_entries", rowId: `${joey.$id}_20990101`.slice(0, 36),
    data: { athlete_id: joey.$id, weight_kg: 90, measured_on: "2099-01-01", recorded_at: new Date().toISOString() },
    permissions: bodyweightPermissions({ athleteId: joey.$id }),
  });
  check("before withholding, Ruairi reads Joey's weigh-in through the circle", await canRead(ruairiDb, "bodyweight_entries", weighIn.$id));
  await adminDb.updateRow<Models.DefaultRow>({
    databaseId: db, tableId: "bodyweight_entries", rowId: weighIn.$id,
    permissions: withheldBodyweightPermissions({ athleteId: joey.$id }),
  });
  check("after withholding, Ruairi cannot, asking Appwrite directly", !(await canRead(ruairiDb, "bodyweight_entries", weighIn.$id)));
  check("Joey still reads it", await canRead(joeyDb, "bodyweight_entries", weighIn.$id));
  check(
    "and Ruairi's list of Joey's weigh-ins no longer holds it",
    (await ruairiDb.listRows({ databaseId: db, tableId: "bodyweight_entries", queries: [Query.equal("athlete_id", joey.$id)] })).rows.every((r) => r.$id !== weighIn.$id),
  );
  await adminDb.updateRow<Models.DefaultRow>({
    databaseId: db, tableId: "bodyweight_entries", rowId: weighIn.$id,
    permissions: bodyweightPermissions({ athleteId: joey.$id }),
  });
  check("re-stamped with the full policy, Ruairi reads it again", await canRead(ruairiDb, "bodyweight_entries", weighIn.$id));

  console.log("\nSet videos");
  /**
   * Files, not rows. The rest of this probe checks table permissions; a clip is
   * stamped per FILE and the check is a different code path in Appwrite, so a
   * policy that is right for a set row proves nothing about the video on it.
   */
  const storageFor = async (userId: string) => new Storage(await clientFor(userId));

  const clip = await adminStorage.createFile({
    bucketId: "set_videos",
    fileId: ID.unique(),
    file: new File([Buffer.alloc(1024, 1)], "probe.mp4", { type: "video/mp4" }),
    permissions: videoPermissions({ athleteId: joey.$id }),
  });
  made.files.push({ bucketId: "set_videos", fileId: clip.$id });

  const canReadFile = async (storage: Storage, fileId: string) => {
    try {
      await storage.getFile({ bucketId: "set_videos", fileId });
      return true;
    } catch {
      return false;
    }
  };

  const joeyStorage = await storageFor(joey.$id);
  const ruairiStorage = await storageFor(ruairi.$id);
  const samStorage = await storageFor(sam.$id);

  check("Joey reads his own clip", await canReadFile(joeyStorage, clip.$id));
  check("Ruairi reads it, which is the whole review loop", await canReadFile(ruairiStorage, clip.$id));
  check("Sam cannot", !(await canReadFile(samStorage, clip.$id)));
  check(
    "and cannot list the bucket to find it",
    await (async () => {
      try {
        return (await samStorage.listFiles({ bucketId: "set_videos" })).total === 0;
      } catch {
        return true;
      }
    })(),
  );

  await cannotFile("Ruairi cannot delete the clip he is reviewing", () =>
    ruairiStorage.deleteFile({ bucketId: "set_videos", fileId: clip.$id }),
  );
  check(
    "Joey can delete his own",
    await joeyStorage
      .deleteFile({ bucketId: "set_videos", fileId: clip.$id })
      .then(() => true)
      .catch(() => false),
  );

  console.log("\nForgery");
  const cannot = async (label: string, fn: () => Promise<unknown>) => {
    try { await fn(); check(label, false); } catch { check(label, true); }
  };
  await cannot("Joey cannot forge a rollup", () =>
    joeyDb.createRow<Models.DefaultRow>({
      databaseId: db, tableId: "stats_rollups", rowId: ID.unique(),
      data: { athlete_id: joey.$id, exercise_id: ID.unique(), week_start: new Date().toISOString(), set_count: 1, volume_reps: 5, tonnage_kg: 700, rebuilt_at: new Date().toISOString() },
      permissions: rollupPermissions({ athleteId: joey.$id }),
    }),
  );
  await cannot("Joey cannot mint a code naming himself the coach", () =>
    joeyDb.createRow<Models.DefaultRow>({
      databaseId: db, tableId: "invite_codes", rowId: `SNB-F${String(stamp).slice(-4)}`,
      data: { coach_id: joey.$id, created_at: new Date().toISOString() },
      permissions: invitePermissions({ coachId: joey.$id }),
    }),
  );
  await cannot("Ruairi cannot rewrite his own code to point at somebody else", () =>
    ruairiDb.updateRow<Models.DefaultRow>({
      databaseId: db, tableId: "invite_codes", rowId: inviteCode, data: { coach_id: sam.$id },
    }),
  );
  await cannot("Joey cannot mint an access code", () =>
    joeyDb.createRow<Models.DefaultRow>({
      databaseId: db, tableId: "access_codes", rowId: `EA-F${String(stamp).slice(-7)}`,
      data: { created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString(), status: "active", uses: 0 },
      permissions: accessCodePermissions(),
    }),
  );
  await cannot("Ruairi cannot edit an access code that names him", () =>
    ruairiDb.updateRow<Models.DefaultRow>({
      databaseId: db, tableId: "access_codes", rowId: accessCode, data: { status: "revoked" },
    }),
  );
  // The atomic claim, against the real server. This is the one place the bound's
  // semantics are proven: the unit tests use a fake that behaves as the code
  // assumes Appwrite does. Unverified until this has been run.
  const claimOnce = () =>
    adminDb.incrementRowColumn({ databaseId: db, tableId: "access_codes", rowId: accessCode, column: "uses", value: 1, max: 1 });
  check("the first claim takes uses to 1", (await claimOnce()).uses === 1);
  await cannot("a second claim, past max 1, is refused by the database", claimOnce);
  check("and uses is still 1", (await adminDb.getRow({ databaseId: db, tableId: "access_codes", rowId: accessCode })).uses === 1);
  const releaseOnce = () =>
    adminDb.decrementRowColumn({ databaseId: db, tableId: "access_codes", rowId: accessCode, column: "uses", value: 1, min: 0 });
  check("a release takes it back to 0", (await releaseOnce()).uses === 0);
  await cannot("a second release, below min 0, is refused", releaseOnce);
  await cannot("uses cannot be written past the column's own max of 1", () =>
    adminDb.updateRow<Models.DefaultRow>({ databaseId: db, tableId: "access_codes", rowId: accessCode, data: { uses: 2 } }),
  );
  await cannot("Ruairi cannot set a max from the browser, though he is the author", () =>
    ruairiDb.createRow<Models.DefaultRow>({
      databaseId: db, tableId: "reference_maxes", rowId: ID.unique(),
      data: refMaxData(joey.$id, ruairi.$id, 200),
      permissions: referenceMaxPermissions({ athleteId: joey.$id }),
    }),
  );
  await cannot("nor can Joey, for his own", () =>
    joeyDb.createRow<Models.DefaultRow>({
      databaseId: db, tableId: "reference_maxes", rowId: ID.unique(),
      data: refMaxData(joey.$id, joey.$id, 200),
      permissions: referenceMaxPermissions({ athleteId: joey.$id }),
    }),
  );
  await cannot("so Louis cannot forge one carrying Joey's id and a role everyone holds", () =>
    louisDb.createRow<Models.DefaultRow>({
      databaseId: db, tableId: "reference_maxes", rowId: ID.unique(),
      data: refMaxData(joey.$id, louis.$id, 999),
      // read("users") -- everybody signed in -- taken from the one policy that
      // legitimately emits it rather than written as a literal here, which the
      // guard test forbids and rightly so. This is the forgery the table's
      // server-only write path exists to refuse: Joey's id on a row Louis wrote.
      permissions: exercisePermissions({ athleteId: louis.$id, isGlobal: true }),
    }),
  );
  await cannot("nobody can edit a max in place, because the table is append-only", () =>
    ruairiDb.updateRow<Models.DefaultRow>({
      databaseId: db, tableId: "reference_maxes", rowId: coachMax.$id, data: { value_kg: 999 },
    }),
  );
  await cannot("Joey cannot grant himself a coach link", () =>
    joeyDb.createRow<Models.DefaultRow>({
      databaseId: db, tableId: "coach_athlete_links", rowId: ID.unique(),
      data: { coach_id: joey.$id, athlete_id: sam.$id, status: "active", linked_at: new Date().toISOString() },
      permissions: linkPermissions({ coachId: joey.$id, athleteId: sam.$id }),
    }),
  );

  await cannot("Joey cannot record a consent from the browser, even his own", () =>
    joeyDb.createRow<Models.DefaultRow>({
      databaseId: db, tableId: "consents", rowId: ID.unique(),
      data: consentData(joey.$id, "terms", true),
      permissions: consentPermissions({ userId: joey.$id }),
    }),
  );
  await cannot("so Louis cannot plant a withdrawal in Joey's name", () =>
    louisDb.createRow<Models.DefaultRow>({
      databaseId: db, tableId: "consents", rowId: ID.unique(),
      data: consentData(joey.$id, "health", false),
      permissions: exercisePermissions({ athleteId: louis.$id, isGlobal: true }),
    }),
  );
  await cannot("Joey cannot create a hold from the browser, even his own", () =>
    joeyDb.createRow<Models.DefaultRow>({
      databaseId: db, tableId: "health_holds", rowId: ID.unique(),
      data: { athlete_id: joey.$id, source_table: "sets", source_id: ID.unique(), notes: "x", held_at: new Date().toISOString() },
      permissions: healthHoldPermissions({ athleteId: joey.$id }),
    }),
  );
  await cannot("nor edit or delete the one that exists", () =>
    joeyDb.updateRow<Models.DefaultRow>({ databaseId: db, tableId: "health_holds", rowId: joeyHold.$id, data: { notes: "rewritten" } }),
  );
  await cannot("nor can his coach delete Joey's weigh-in, which the circle may read but not write", () =>
    ruairiDb.deleteRow({ databaseId: db, tableId: "bodyweight_entries", rowId: weighIn.$id }),
  );
  await cannot("nobody can edit a consent in place, Joey included: the table is append-only", () =>
    joeyDb.updateRow<Models.DefaultRow>({
      databaseId: db, tableId: "consents", rowId: joeyConsent.$id, data: { granted: false },
    }),
  );
  await cannot("nor delete one", () =>
    joeyDb.deleteRow({ databaseId: db, tableId: "consents", rowId: joeyConsent.$id }),
  );

  console.log("\nRevocation");
  await teams.deleteMembership({ teamId: joeyCircle.$id, membershipId: ruairiMembership.$id });
  check("a revoked coach loses access to everything at once", !(await canRead(ruairiDb, "sets", oldSet.$id)));
  check("and to rows logged after linking too", !(await canRead(ruairiDb, "sets", newerSet.$id)));
  check("while Joey keeps his own data", await canRead(joeyDb, "sets", oldSet.$id));
  /**
   * The case the circle design makes free: nothing re-stamps these rows on
   * revocation, so if membership were not the only thing granting write access,
   * a sacked coach would still be setting the numbers an athlete trains to.
   */
  check("a revoked coach can no longer read a max", !(await canRead(ruairiDb, "reference_maxes", coachMax.$id)));
  check("while Joey keeps the max he recorded himself", await canRead(joeyDb, "reference_maxes", athleteMax.$id));

  } finally {
    // --- teardown -------------------------------------------------------
    // Each removal is its own try, so one that fails (or a row the probe
    // already deleted, which is a 404) does not strand the rest.
    const remove = async (what: string, fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code !== 404) strays.push(what);
      }
    };
    for (const { tableId, rowId } of made.rows) await remove(`${tableId}/${rowId}`, () => adminDb.deleteRow({ databaseId: db, tableId, rowId }));
    for (const { bucketId, fileId } of made.files) await remove(`${bucketId}/${fileId}`, () => adminStorage.deleteFile({ bucketId, fileId }));
    if (made.users.length > 0) {
      // Only the probe's own consent rows and links, by its own users' ids.
      // Unscoped, the links delete removed every coach link on the instance --
      // every real athlete's coach, on a shared dev instance.
      for (const [tableId, column] of [["consents", "user_id"], ["coach_athlete_links", "athlete_id"]] as const) {
        await remove(`${tableId} list`, async () => {
          const rows = await adminDb.listRows({ databaseId: db, tableId, queries: [Query.equal(column, made.users), Query.limit(100)] });
          for (const row of rows.rows) await remove(`${tableId}/${row.$id}`, () => adminDb.deleteRow({ databaseId: db, tableId, rowId: row.$id }));
        });
      }
    }
    for (const teamId of made.teams) await remove(`team ${teamId}`, () => teams.delete({ teamId }));
    for (const userId of made.users) await remove(`user ${userId}`, () => users.delete({ userId }));
    if (strays.length > 0) {
      console.error(`\nTeardown left behind: ${strays.join(", ")}. Remove them by hand.`);
      process.exitCode = 1;
    }
  }


// The teardown's leftovers count: this line used to overwrite the exit code the
// teardown set, so a run that left rows behind exited 0 (round-6 R6-2).
const outcome = probeOutcome(results, strays);
console.log(outcome.line);
process.exitCode = outcome.exitCode;
