/**
 * Drives the early-access code gate against the live instance.
 *
 *   npm run build && npx next start -p 3120
 *   E2E_BASE_URL=http://localhost:3120 npm run e2e:access-code
 *
 * The gate is on by default, so build with NEXT_PUBLIC_ACCESS_CODE_GATE unset.
 * A build with it set to "off" (the emergency kill switch) has no popup, and
 * POST /api/signup and POST /api/signup/check answer 404. The script checks for
 * that first and stops with a message rather than reporting forty confusing
 * failures.
 *
 * It does not need the project's "Limit users" cap set. That cap is what
 * makes the gate real in production (it refuses the browser's account.create
 * and OAuth); this script only exercises our side of it, the route that
 * spends a code and creates the user with the API key, and that route never
 * depended on the cap.
 *
 * Unit tests prove the order of operations against fakes, and the admin
 * module's tests prove the claim is atomic against a fake that applies it.
 * What only a real Appwrite can show:
 *
 *   - `incrementRowColumn` with `max: 1` really does refuse the second of two
 *     simultaneous claims. Everything else in the gate rests on that.
 *   - a refused sign-up (taken email, weak password) really does hand the code
 *     back, so a typo does not cost Joey a code.
 *   - a code issued for a coach really does link the new athlete AND make
 *     them visible, the same as redeeming that coach's SNB- code.
 *   - expired, revoked, reused and unknown codes are indistinguishable.
 *
 * The route is rate limited to 20 attempts per caller address per ten minutes
 * and this script spends about a dozen, so a second run inside ten minutes
 * can meet a 429. Wait, or restart the server (the limiter is in memory).
 *
 * Creates throwaway users, codes and links and removes them. It writes to the
 * live project, so it is run by hand, never by CI, and never against production
 * with real codes in play.
 */
import { chromium } from "playwright";
import { ID, Query, TablesDB, Teams, Users } from "node-appwrite";
import { createServerClient } from "../appwrite/server-client";
import { serverAppwriteConfig } from "../appwrite/env";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
import { presetMode } from "./e2e-mode";
import { purgeFixtureUsers } from "./e2e-purge";
import { circleTeamId } from "../appwrite/documents/circle";
// By path, not through the barrel: server-only, like link-admin.
import { adminAccessTables, issueAccessCode, revokeAccessCode } from "../appwrite/documents/access-code-admin";

dedupeSdkWarnings();

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3100";
const config = serverAppwriteConfig();
const admin = createServerClient(config);
const db = new TablesDB(admin);
const users = new Users(admin);
const teams = new Teams(admin);
const D = config.databaseId;
const access = adminAccessTables(admin, users);
const stamp = Date.now();
const PASSWORD = "Probe-pass-123!";

const results: boolean[] = [];
const check = (label: string, ok: boolean) => {
  results.push(ok);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}`);
};

/** Fixture addresses: lowercase tag, 13-digit stamp, reserved domain (scripts/e2e-fixture-scope.ts). */
const email = (tag: string) => `acode-${tag}-${stamp}@example.com`;

const signup = async (body: Record<string, unknown>) => {
  const response = await fetch(`${BASE}/api/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "E2E Person", password: PASSWORD, ...body }),
  });
  return { status: response.status, body: (await response.json().catch(() => null)) as Record<string, unknown> | null };
};

const codeRow = async (code: string) =>
  (await db.getRow({ databaseId: D, tableId: "access_codes", rowId: code }).catch(() => null)) as unknown as Record<
    string,
    unknown
  > | null;

const userByEmail = async (address: string) => (await users.list({ queries: [Query.equal("email", address)] })).users[0];

const linkRows = async (athleteId: string) =>
  (
    await db.listRows({
      databaseId: D,
      tableId: "coach_athlete_links",
      queries: [Query.equal("athlete_id", athleteId), Query.limit(5)],
      ttl: 0,
    })
  ).rows as unknown as Array<Record<string, unknown>>;

const issue = (coachId: string | null, label = "e2e") => issueAccessCode(access, D, { coachId, label, expiresInDays: 1 });

const issued: string[] = [];
const mint = async (coachId: string | null = null) => {
  const { code } = await issue(coachId);
  issued.push(code);
  return code;
};

// --- preflight -----------------------------------------------------------
const probe = await signup({ code: "EA-ZZZZZZZZ", email: email("probe") });
if (probe.status === 404) {
  console.error(
    `POST ${BASE}/api/signup answered 404: the server is running with the gate off. ` +
      `Rebuild with NEXT_PUBLIC_ACCESS_CODE_GATE=on and try again.`,
  );
  process.exit(1);
}

const coach = await users
  .create({ userId: ID.unique(), email: email("coach"), password: PASSWORD, name: "Ruairi Deane" })
  .then((user) => presetMode(users, user, "athlete"));
const madeBy: Array<{ $id: string; email: string }> = [{ $id: coach.$id, email: coach.email }];
const track = async (address: string) => {
  const user = await userByEmail(address);
  if (user) madeBy.push({ $id: user.$id, email: user.email });
  return user;
};

const browser = await chromium.launch();

try {
  // --- the form, end to end ---------------------------------------------
  console.log("\nA valid code, through the form");
  const forCoach = await mint(coach.$id);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 852 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/sign-in`);
  await page.getByRole("button", { name: "Create account" }).click();
  const popup = page.getByRole("dialog", { name: "Enter your early-access code" });
  check("choosing Create account opens the early-access code popup", await popup.isVisible());
  check("the create fields are blocked behind it", await page.getByLabel("Email").isDisabled());
  check("and there is no Google button", (await page.getByRole("button", { name: /Continue with Google/ }).count()) === 0);

  // Escape does not get past it: it goes back to sign-in.
  await page.keyboard.press("Escape");
  check(
    "Escape returns to sign-in rather than opening the form",
    (await popup.count()) === 0 && (await page.getByLabel("Name").count()) === 0,
  );
  await page.getByRole("button", { name: "Create account" }).click();

  // A wrong code stays in the popup and spends nothing.
  await popup.getByLabel("Early access code").fill("EA-ZZZZZZZZ");
  await popup.getByRole("button", { name: "Continue" }).click();
  await popup.getByRole("alert").waitFor({ timeout: 10000 });
  check("a wrong code is refused in the popup", await popup.isVisible());

  // Typed the way somebody reads it out: lower case, a space, no hyphen.
  const typed = forCoach.replace("EA-", "ea ").toLowerCase();
  await popup.getByLabel("Early access code").fill(typed);
  await popup.getByRole("button", { name: "Continue" }).click();
  await popup.waitFor({ state: "detached", timeout: 10000 });
  check("the right code closes it and opens the fields", await page.getByLabel("Email").isEnabled());
  check("and the check alone did not spend the code", (await codeRow(forCoach))?.uses === 0);
  await page.getByLabel("Name").fill("E2E Athlete");
  await page.getByLabel("Email").fill(email("ok"));
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL("**/welcome", { timeout: 20000 }).catch(() => {});
  check("signs the new athlete straight in, to the first-run question", page.url().endsWith("/welcome"));

  const athlete = await track(email("ok"));
  check("the account exists, made by the server", Boolean(athlete));
  const row = await codeRow(forCoach);
  check("the code is spent, once", row?.uses === 1);
  check("and records who spent it", row?.claimed_by === athlete?.$id);
  const links = athlete ? await linkRows(athlete.$id) : [];
  check(
    "the athlete is linked to the coach the code was issued for",
    links.length === 1 && links[0].coach_id === coach.$id && links[0].status === "active",
  );
  const members = athlete ? await teams.listMemberships({ teamId: circleTeamId(athlete.$id) }).catch(() => null) : null;
  check(
    "and the coach can see them: the circle exists and holds the coach",
    Boolean(members?.memberships.some((m) => m.userId === coach.$id)),
  );

  // --- reuse ------------------------------------------------------------
  console.log("\nThe same code again");
  const reused = await signup({ code: forCoach, email: email("reuse") });
  check("is refused as an invalid code", reused.status === 200 && reused.body?.status === "invalid-code");
  check("and creates nobody", !(await userByEmail(email("reuse"))));

  // --- the check endpoint -----------------------------------------------
  console.log("\nThe code check behind the popup");
  const checkApi = async (code: string) => {
    const response = await fetch(`${BASE}/api/signup/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    return { status: response.status, body: (await response.json().catch(() => null)) as Record<string, unknown> | null };
  };
  const live = await mint();
  const liveAnswer = await checkApi(live);
  check("a live code is valid", liveAnswer.status === 200 && liveAnswer.body?.valid === true);
  check("and asking twice does not spend it", (await checkApi(live)).body?.valid === true && (await codeRow(live))?.uses === 0);
  const deadAnswer = await checkApi("EA-ZZZZZZZZ");
  check("an unknown code is not valid", deadAnswer.status === 200 && deadAnswer.body?.valid === false);

  // --- uniform refusals -------------------------------------------------
  console.log("\nExpired, revoked and unknown");
  const expired = await mint();
  await db.updateRow({
    databaseId: D,
    tableId: "access_codes",
    rowId: expired,
    data: { expires_at: new Date(Date.now() - 60_000).toISOString() },
  });
  const revoked = await mint();
  check("revoking an unclaimed code works", (await revokeAccessCode(access, D, revoked)) === "revoked");

  const answers = {
    expired: await signup({ code: expired, email: email("expired") }),
    revoked: await signup({ code: revoked, email: email("revoked") }),
    unknown: await signup({ code: "EA-ZZZZZZZZ", email: email("unknown") }),
    reused,
  };
  check("an expired code is refused", answers.expired.body?.status === "invalid-code");
  check("a revoked code is refused", answers.revoked.body?.status === "invalid-code");
  check("an unknown code is refused", answers.unknown.body?.status === "invalid-code");
  const checks = [await checkApi(expired), await checkApi(revoked), await checkApi(forCoach)];
  check(
    "the check answers expired, revoked and used codes exactly as it answers an unknown one",
    checks.every((c) => c.status === 200 && JSON.stringify(c.body) === JSON.stringify(deadAnswer.body)),
  );
  const nameless = await signup({ code: await mint(), email: email("nameless"), name: "" });
  check("a sign-up with no name is refused, and makes nobody", nameless.status === 400 && !(await userByEmail(email("nameless"))));
  check(
    "the four refusals are byte for byte the same answer, so none reveals why",
    new Set(Object.values(answers).map((a) => `${a.status} ${JSON.stringify(a.body)}`)).size === 1,
  );
  check(
    "and none of them created an account",
    !(await userByEmail(email("expired"))) && !(await userByEmail(email("revoked"))) && !(await userByEmail(email("unknown"))),
  );
  check("nor spent the expired or revoked code", (await codeRow(expired))?.uses === 0 && (await codeRow(revoked))?.uses === 0);

  // --- a refused sign-up gives the code back ----------------------------
  console.log("\nA sign-up that fails does not burn the code");
  const spare = await mint();
  const taken = await signup({ code: spare, email: coach.email });
  check("an email that already has an account is reported as taken", taken.body?.status === "email-taken");
  check("and the code is still unspent", (await codeRow(spare))?.uses === 0);

  const weak = await signup({ code: spare, email: email("weak"), password: "short" });
  check("a password that is too short is reported as weak", weak.body?.status === "weak-password");
  check("and the code is still unspent", (await codeRow(spare))?.uses === 0);

  const retried = await signup({ code: spare, email: email("retry") });
  check("so the same code then works for the next attempt", retried.body?.status === "created");
  const retryUser = await track(email("retry"));
  check("with no coach on the code, there is no link", retried.body?.linked === false && retryUser !== undefined && (await linkRows(retryUser.$id)).length === 0);
  check("and the code records the new account", (await codeRow(spare))?.claimed_by === retryUser?.$id);

  // --- the race ---------------------------------------------------------
  console.log("\nTwo people, one code, at the same moment");
  const contested = await mint(coach.$id);
  const [a, b] = await Promise.all([
    signup({ code: contested, email: email("race-a") }),
    signup({ code: contested, email: email("race-b") }),
  ]);
  const statuses = [a.body?.status, b.body?.status].sort();
  check("exactly one is created and the other refused", statuses[0] === "created" && statuses[1] === "invalid-code");
  const raceA = await track(email("race-a"));
  const raceB = await track(email("race-b"));
  check("so exactly one account exists", [raceA, raceB].filter(Boolean).length === 1);
  const winner = raceA ?? raceB;
  check("the code names the winner", (await codeRow(contested))?.claimed_by === winner?.$id);
  check("and only the winner was linked", winner !== undefined && (await linkRows(winner.$id)).length === 1);
} finally {
  // --- teardown -----------------------------------------------------------
  await browser.close();
  for (const code of issued) await db.deleteRow({ databaseId: D, tableId: "access_codes", rowId: code }).catch(() => {});
  // The same locked purge as e2e:prune: links, circles and every row the
  // accounts own, and only for fixture addresses.
  const reports = await purgeFixtureUsers(admin, D, madeBy, { apply: true });
  const stranded = reports.filter((r) => r.errors.length > 0 || !r.accountRemoved);
  if (stranded.length > 0) console.log(`  (${stranded.length} account(s) not fully removed; run npm run e2e:prune)`);
}

const failed = results.filter((ok) => !ok).length;
console.log(
  failed === 0
    ? `\n${results.length}/${results.length} passed. Accounts, links and codes removed.`
    : `\n${failed} of ${results.length} FAILED.`,
);
process.exitCode = failed === 0 ? 0 : 1;
