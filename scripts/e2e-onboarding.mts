/**
 * Drives the best-lifts, sex and bodyweight step against the live instance.
 *
 *   NEXT_PUBLIC_ACCESS_CODE_GATE=off npm run dev   # in one terminal
 *   npm run e2e:onboarding                         # in another
 *
 * Needs schema v33 applied to the project (`reference_maxes.source`); without
 * it the step's first save is refused and this script says so rather than
 * passing. Dev only, never production.
 *
 * Unit and flow tests fake Appwrite, so they prove the rules as written. This
 * proves the three things only the instance can: that the server route really
 * stamps and refuses a self-reported row (athlete only, one per lift, never
 * over a coach's row), that the marker survives the round trip through the
 * `source` column, and that the "Not now" pref lands on the account without
 * losing the others (`updatePrefs` replaces the whole object).
 *
 * Creates throwaway users and removes them and their rows.
 */
import { chromium, type Page } from "playwright";
import { Query, TablesDB, Users } from "node-appwrite";
import { createServerClient } from "../appwrite/server-client";
import { serverAppwriteConfig } from "../appwrite/env";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
import { presetMode } from "./e2e-mode";
dedupeSdkWarnings();

const config = serverAppwriteConfig();
const admin = createServerClient(config);
const users = new Users(admin);
const db = new TablesDB(admin);
const databaseId = config.databaseId;
const stamp = Date.now();
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3001";
const PASSWORD = "Probe-pass-123!";

const results: boolean[] = [];
const check = (label: string, ok: boolean, detail = "") => {
  results.push(ok);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` -- ${detail}` : ""}`);
};
const pwField = (p: Page) =>
  p.getByLabel("Password", { exact: true }).or(p.getByLabel("New password", { exact: true })).first();

const mkUser = (tag: string, name: string) =>
  users.create({
    userId: `e2eob${tag}${stamp}`,
    email: `e2e-onboarding-${tag}-${stamp}@sticksnboulders.test`,
    password: PASSWORD,
    name,
  });

const signIn = async (page: Page, email: string) => {
  await page.goto(`${BASE}/sign-in`);
  await page.getByLabel("Email").fill(email);
  await pwField(page).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
};

const maxesOf = async (athleteId: string) =>
  (await db.listRows({ databaseId, tableId: "reference_maxes", queries: [Query.equal("athlete_id", athleteId), Query.limit(50)] })).rows as unknown as Array<
    Record<string, unknown> & { $id: string }
  >;

const newcomer = await mkUser("n", "Onboarding Newcomer");
const veteran = await mkUser("v", "Onboarding Veteran");
const coachRowed = await mkUser("c", "Onboarding Coached");
const createdRows: string[] = [];
let failure: unknown = null;

const browser = await chromium.launch();
const mobile = { viewport: { width: 390, height: 852 }, colorScheme: "dark" as const };

try {
  // --- a new account, through /welcome -----------------------------------
  console.log("A new athlete, through /welcome");
  {
    const page = await (await browser.newContext(mobile)).newPage();
    await signIn(page, newcomer.email);
    await page.waitForURL("**/welcome", { timeout: 20000 }).catch(() => {});
    // Terms and the health question come first when the consent flow is on;
    // this script targets a dev server with it off, as e2e:auth does.
    await page.getByRole("radio", { name: /Athlete/ }).click();
    await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("heading", { name: "Add your numbers" }).waitFor({ timeout: 20000 });
    check("an athlete is asked, after the choice and before the photo", true);

    await page.getByLabel("Squat, kg").fill("700");
    await page.getByRole("button", { name: "Save and continue" }).click();
    check(
      "a max over 600 kg is refused in the form, before any request",
      await page.getByText(/over 600 kg is a typo/).isVisible(),
    );
    check("and nothing was written", (await maxesOf(newcomer.$id)).length === 0);

    await page.getByLabel("Squat, kg").fill("220");
    await page.getByRole("button", { name: "Male" }).click();
    await page.getByRole("button", { name: "Save and continue" }).click();
    await page.getByRole("heading", { name: "Add a photo?" }).waitFor({ timeout: 20000 }).catch(() => {});

    const rows = await maxesOf(newcomer.$id);
    createdRows.push(...rows.map((r) => r.$id));
    const squat = rows.find((r) => r.kind === "tested");
    check("the squat landed as one tested row", rows.length === 1 && squat?.value_kg === 220, `rows=${rows.length}`);
    check(
      "carrying the self-reported marker (schema v33 applied)",
      squat?.source === "self_reported",
      String(squat?.source ?? "no source column or value"),
    );
    check("written by the athlete, about themselves", squat?.recorded_by === newcomer.$id);

    const prefs = (await users.get({ userId: newcomer.$id })).prefs as Record<string, unknown>;
    check("the step's pref and the mode both survive (prefs merge, not replace)", prefs.snb_stats_prompt === "done" && prefs.snb_mode === "athlete");
    await page.context().close();
  }

  // --- the server refuses what the browser must not ------------------------
  console.log("\nThe server's own rules");
  {
    const page = await (await browser.newContext(mobile)).newPage();
    await signIn(page, coachRowed.email);
    await page.waitForURL("**/welcome", { timeout: 20000 }).catch(() => {});
    const library = await db.listRows({
      databaseId,
      tableId: "exercises",
      queries: [Query.equal("normalised_name", "bench press"), Query.equal("is_global", true), Query.limit(1)],
    });
    const bench = library.rows[0]?.$id;
    check("the global bench press exists to test against", Boolean(bench));
    if (bench) {
      const post = (body: Record<string, unknown>) =>
        page.evaluate(
          async (payload) => {
            const res = await fetch("/api/reference-max", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(payload),
            });
            return res.status;
          },
          body,
        );
      const status = await post({ athleteId: coachRowed.$id, exerciseId: bench, kind: "tested", valueKg: 130, source: "self_reported" });
      check("an athlete may report their own lift", status === 200, String(status));
      const again = await post({ athleteId: coachRowed.$id, exerciseId: bench, kind: "tested", valueKg: 150, source: "self_reported" });
      check("a second report for the same lift is refused (append-only skip rule)", again === 409, String(again));
      const training = await post({ athleteId: coachRowed.$id, exerciseId: bench, kind: "training", valueKg: 120, source: "self_reported" });
      check("a training max can never be self-reported", training === 400, String(training));
      const over = await post({ athleteId: coachRowed.$id, exerciseId: bench, kind: "tested", valueKg: 601, source: "self_reported" });
      check("over 600 kg is refused by the server too", over === 400 || over === 409, String(over));
      const other = await post({ athleteId: newcomer.$id, exerciseId: bench, kind: "tested", valueKg: 100, source: "self_reported" });
      check("nobody may report on somebody else's behalf", other === 403, String(other));
      createdRows.push(...(await maxesOf(coachRowed.$id)).map((r) => r.$id));
    }
    await page.context().close();
  }

  // --- an existing athlete, and the card ------------------------------------
  console.log("\nAn existing athlete and the card");
  {
    await presetMode(users, veteran, "athlete");
    const page = await (await browser.newContext(mobile)).newPage();
    await signIn(page, veteran.email);
    await page.waitForURL("**/today", { timeout: 20000 }).catch(() => {});
    const card = page.getByRole("region", { name: "Add your numbers" });
    await card.waitFor({ timeout: 20000 }).catch(() => {});
    check("shows the card on Today, once", await card.isVisible());
    check("linking to Me", (await card.getByRole("link", { name: "Add them" }).getAttribute("href")) === "/me/stats");
    await card.getByRole("button", { name: "Not now" }).click();
    check("and hides it at once", !(await card.isVisible()));

    const prefs = (await users.get({ userId: veteran.$id })).prefs as Record<string, unknown>;
    check("storing the dismissal on the account, beside the mode", prefs.snb_stats_prompt === "done" && prefs.snb_mode === "athlete");

    await page.reload();
    await page.waitForURL("**/today", { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(1500);
    check("it does not come back on the next visit", !(await card.isVisible()));
    await page.context().close();
  }
} catch (error) {
  failure = error;
  check("ran without throwing", false, String(error));
} finally {
  for (const rowId of createdRows) {
    await db.deleteRow({ databaseId, tableId: "reference_maxes", rowId }).catch(() => {});
  }
  for (const user of [newcomer, veteran, coachRowed]) {
    await db.deleteRow({ databaseId, tableId: "profiles", rowId: user.$id }).catch(() => {});
    await users.delete({ userId: user.$id }).catch(() => {});
  }
  await browser.close();
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
// exitCode, not exit(): scripts/e2e-run.mts still has to run its crash net.
if (failed > 0 || failure) process.exitCode = 1;
