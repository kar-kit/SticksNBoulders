/**
 * Drives consent evidence (schema v28, docs/consent.md) against the live
 * instance. Needs v28 applied and a build with the flag on:
 *
 *   npm run appwrite:setup
 *   NEXT_PUBLIC_CONSENT_FLOW=on npx next build --webpack && npx next start -p 3120
 *   E2E_BASE_URL=http://localhost:3120 npm run e2e:consent
 *
 * The unit tests prove the rules and the screens against fakes, and the audit
 * proves Appwrite honours the stamps. What is left, and what only a browser
 * can show: a new account walks the three steps in /welcome and the rows land
 * with the server's time; an existing account meets the re-consent screen on
 * top of the page it opened, including a deep link, is then offered the
 * health question once (skippable, a tick written as reconsent) and stays on
 * its page after; going offline takes the screen away and coming back brings it
 * back; and the switch on Me withdraws health as a new row.
 *
 * Creates its own accounts (consent-*@example.com) and removes them, their
 * consent rows and their circle teams on the way out.
 */
import { chromium, type BrowserContext, type Page } from "playwright";
import { ID, Query, TablesDB, Teams, Users } from "node-appwrite";
import { createServerClient } from "../appwrite/server-client";
import { serverAppwriteConfig } from "../appwrite/env";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
import { circleTeamId } from "../appwrite/documents/circle";
import { presetMode } from "./e2e-mode";
import { ALPHA_COPY, HEALTH_COPY, PRIVACY_COPY, TERMS_COPY } from "../components/consent/copy";
import { HEALTH_CONSENT_VERSION, TERMS_VERSION } from "../lib/legal/versions";

dedupeSdkWarnings();

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3100";
const config = serverAppwriteConfig();
const db = new TablesDB(createServerClient(config));
const users = new Users(createServerClient(config));
const teams = new Teams(createServerClient(config));
const D = config.databaseId;
const stamp = Date.now();
const PASSWORD = "Probe-pass-123!";

const results: boolean[] = [];
const check = (label: string, ok: boolean) => {
  results.push(ok);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}`);
};

type ConsentRow = Record<string, unknown> & { $id: string };
const consentsOf = async (userId: string) =>
  (
    await db.listRows({
      databaseId: D, tableId: "consents",
      queries: [Query.equal("user_id", userId), Query.orderAsc("accepted_at"), Query.limit(100)], ttl: 0,
    })
  ).rows as unknown as ConsentRow[];

const mkUser = (tag: string, name: string) =>
  users.create({ userId: ID.unique(), email: `consent-${tag}-${stamp}@example.com`, password: PASSWORD, name });

// A brand-new account (no mode, so /welcome) and three that predate the flag.
const fresh = await mkUser("new", "Nina New");
const existing = await presetMode(users, await mkUser("existing", "Ellis Existing"), "athlete");
const deepLinker = await presetMode(users, await mkUser("deeplink", "Dana Deeplink"), "athlete");
const offliner = await presetMode(users, await mkUser("offline", "Owen Offline"), "athlete");
const everyone = [fresh, existing, deepLinker, offliner];

const browser = await chromium.launch();
const contexts: BrowserContext[] = [];
const pageFor = async () => {
  // One context per account: a shared one would share the session cookie.
  const ctx = await browser.newContext({ viewport: { width: 390, height: 852 }, colorScheme: "dark" });
  contexts.push(ctx);
  return { ctx, page: await ctx.newPage() };
};

const signIn = async (page: Page, email: string) => {
  await page.goto(`${BASE}/sign-in`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
};

const visible = (page: Page, name: string | RegExp) =>
  page.getByRole("heading", { name }).waitFor({ timeout: 15000 }).then(() => true, () => false);

const tickTerms = async (page: Page) => {
  await page.getByRole("checkbox", { name: TERMS_COPY.age }).check();
  await page.getByRole("checkbox", { name: /I accept the Terms and have read the Privacy Policy/ }).check();
  await page.getByRole("button", { name: TERMS_COPY.submit }).click();
};

try {
  // --- a new account ---------------------------------------------------
  console.log("\nA new account, through /welcome");
  {
    const { page } = await pageFor();
    const before = Date.now();
    await signIn(page, fresh.email);
    await page.waitForURL("**/welcome", { timeout: 20000 }).catch(() => {});
    check("lands on /welcome", page.url().endsWith("/welcome"));
    check("which opens on 18+ and the Terms, before coach or athlete", await visible(page, TERMS_COPY.welcomeHeading));
    check("with the 18+ box unticked", !(await page.getByRole("checkbox", { name: TERMS_COPY.age }).isChecked()));
    check("and the Terms box unticked", !(await page.getByRole("checkbox", { name: /I accept the Terms/ }).isChecked()));
    check("linking the Terms", (await page.getByRole("link", { name: "Terms" }).getAttribute("href")) === "/terms");
    check("and the Privacy Policy", (await page.getByRole("link", { name: "Privacy Policy" }).getAttribute("href")) === "/privacy");

    await page.getByRole("button", { name: TERMS_COPY.submit }).click();
    check("refuses to go on with nothing ticked", (await page.getByRole("alert").innerText()).includes(TERMS_COPY.missing));
    check("and records nothing", (await consentsOf(fresh.$id)).length === 0);

    await tickTerms(page);
    check("then asks about health on a screen of its own", await visible(page, HEALTH_COPY.heading));
    check("with that box unticked too", !(await page.getByRole("checkbox", { name: HEALTH_COPY.agree }).isChecked()));
    const afterTerms = await consentsOf(fresh.$id);
    check("having recorded exactly 18+, terms and privacy", afterTerms.map((r) => r.kind).sort().join() === "age18,privacy,terms");
    check("all from welcome", afterTerms.every((r) => r.source === "welcome" && r.granted === true));
    check(
      "at the server's time",
      afterTerms.every((r) => Date.parse(String(r.accepted_at)) >= before - 5000 && Date.parse(String(r.accepted_at)) <= Date.now() + 5000),
    );

    await page.getByRole("button", { name: HEALTH_COPY.skip }).click();
    check("skipping health shows the alpha notice", await visible(page, ALPHA_COPY.heading));
    check("and records nothing for health", !(await consentsOf(fresh.$id)).some((r) => r.kind === "health"));
    await page.getByRole("button", { name: ALPHA_COPY.submit }).click();
    check("then the coach-or-athlete question, as before", await visible(page, "How will you use Sticks N Boulders?"));
  }

  // --- an existing account ---------------------------------------------
  console.log("\nAn existing account with no consent rows");
  {
    const { page } = await pageFor();
    await signIn(page, existing.email);
    await page.waitForURL("**/today", { timeout: 20000 }).catch(() => {});
    check("still lands on Today", page.url().endsWith("/today"));
    check("with the re-consent screen over it", await visible(page, TERMS_COPY.reconsentHeading));
    await tickTerms(page);
    await page.getByRole("heading", { name: TERMS_COPY.reconsentHeading }).waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    check("the required step goes once accepted", !(await page.getByRole("heading", { name: TERMS_COPY.reconsentHeading }).isVisible()));
    check("and the health question follows on the same screen, unticked", (await visible(page, HEALTH_COPY.heading)) && !(await page.getByRole("checkbox", { name: HEALTH_COPY.agree }).isChecked()));
    check("nothing about health is recorded yet", !(await consentsOf(existing.$id)).some((r) => r.kind === "health"));
    await page.getByRole("button", { name: HEALTH_COPY.skip }).click();
    await page.getByRole("heading", { name: HEALTH_COPY.heading }).waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    check("skipping closes it", !(await page.getByRole("heading", { name: HEALTH_COPY.heading }).isVisible()));
    check("leaving them on Today", page.url().endsWith("/today"));
    const rows = await consentsOf(existing.$id);
    check("recorded as reconsent, and nothing for health", rows.length === 3 && rows.every((r) => r.source === "reconsent"));
    await page.reload();
    await page.waitForTimeout(2000);
    check("and is not asked again on the next open", !(await page.getByRole("heading", { name: TERMS_COPY.reconsentHeading }).isVisible()));
    check("health included", !(await page.getByRole("heading", { name: HEALTH_COPY.heading }).isVisible()));

    console.log("\nMe, Privacy");
    await page.goto(`${BASE}/me`);
    const toggle = page.getByRole("switch", { name: new RegExp(PRIVACY_COPY.health) });
    await toggle.waitFor({ timeout: 15000 }).catch(() => {});
    check("shows health off for someone who was never asked", !(await toggle.isChecked()));
    await toggle.click();
    await page.waitForFunction(
      (name) => [...document.querySelectorAll('[role="switch"]')].some((el) => (el as HTMLInputElement).checked && el.closest("label")?.textContent?.includes(name)),
      PRIVACY_COPY.health,
      { timeout: 15000 },
    ).catch(() => {});
    check("turns it on", await toggle.isChecked());
    await toggle.click();
    await page.waitForTimeout(2000);
    check("and off again", !(await toggle.isChecked()));
    const health = (await consentsOf(existing.$id)).filter((r) => r.kind === "health");
    check(
      "as two settings rows, the grant kept in the history",
      health.length === 2 && health[0].granted === true && health[1].granted === false && health.every((r) => r.source === "settings"),
    );
    check("both against today's wording", health.every((r) => r.version === HEALTH_CONSENT_VERSION));
  }

  // --- a deep link -----------------------------------------------------
  console.log("\nA deep link, as a push tap opens");
  {
    const { page } = await pageFor();
    await signIn(page, deepLinker.email);
    await page.waitForURL("**/today", { timeout: 20000 }).catch(() => {});
    await page.goto(`${BASE}/today/feedback`);
    check("the re-consent screen shows over the linked page", await visible(page, TERMS_COPY.reconsentHeading));
    await tickTerms(page);
    await page.getByRole("heading", { name: TERMS_COPY.reconsentHeading }).waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    check("and the health question follows", await visible(page, HEALTH_COPY.heading));
    await page.getByRole("checkbox", { name: HEALTH_COPY.agree }).check();
    await page.getByRole("button", { name: HEALTH_COPY.submit }).click();
    await page.getByRole("heading", { name: HEALTH_COPY.heading }).waitFor({ state: "detached", timeout: 15000 }).catch(() => {});
    check("and accepting leaves them on that page", page.url().endsWith("/today/feedback"));
    const linkerHealth = (await consentsOf(deepLinker.$id)).filter((r) => r.kind === "health");
    check("a ticked health consent is one reconsent row", linkerHealth.length === 1 && linkerHealth[0].granted === true && linkerHealth[0].source === "reconsent");
  }

  // --- offline -----------------------------------------------------------
  console.log("\nOffline");
  {
    const { ctx, page } = await pageFor();
    await signIn(page, offliner.email);
    await page.waitForURL("**/today", { timeout: 20000 }).catch(() => {});
    check("online, the screen shows", await visible(page, TERMS_COPY.reconsentHeading));
    await ctx.setOffline(true);
    await page.waitForTimeout(500);
    check("offline, it steps aside so a set can be logged", !(await page.getByRole("heading", { name: TERMS_COPY.reconsentHeading }).isVisible()));
    await ctx.setOffline(false);
    check("back online, it asks again", await visible(page, TERMS_COPY.reconsentHeading));
    check("having recorded nothing meanwhile", (await consentsOf(offliner.$id)).length === 0);
  }

  // --- the route on its own ------------------------------------------------
  console.log("\nPOST /api/consent");
  {
    const post = (body: unknown, jwt?: string) =>
      fetch(`${BASE}/api/consent`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(jwt ? { authorization: `Bearer ${jwt}` } : {}) },
        body: JSON.stringify(body),
      });
    const terms = { source: "welcome", consents: [{ kind: "terms", version: TERMS_VERSION, granted: true }] };
    check("refuses a caller with no token", (await post(terms)).status === 401);
    const { jwt } = await users.createJWT({ userId: offliner.$id });
    check("refuses the Terms without 18+", (await post(terms, jwt)).status === 400);
    check("refuses wording that is not today's", (await post({ ...terms, consents: [{ kind: "health", version: "2020-01-01", granted: true }] }, jwt)).status === 400);
    const health = { source: "settings", consents: [{ kind: "health", version: HEALTH_CONSENT_VERSION, granted: true }] };
    const first = (await (await post(health, jwt)).json()) as { written?: number };
    const second = (await (await post(health, jwt)).json()) as { written?: number };
    check("records a grant once", first.written === 1);
    check("and writes nothing for the same grant again", second.written === 0);
  }
} finally {
  // --- teardown ---------------------------------------------------------
  for (const ctx of contexts) await ctx.close().catch(() => {});
  await browser.close();
  for (const user of everyone) {
    for (const row of await consentsOf(user.$id).catch(() => [])) {
      await db.deleteRow({ databaseId: D, tableId: "consents", rowId: row.$id }).catch(() => {});
    }
    await teams.delete({ teamId: circleTeamId(user.$id) }).catch(() => {});
    await users.delete({ userId: user.$id }).catch(() => {});
  }
}

const failed = results.filter((ok) => !ok).length;
console.log(
  failed === 0
    ? `\n${results.length}/${results.length} passed. Accounts and consent rows removed.`
    : `\n${failed} of ${results.length} FAILED.`,
);
process.exitCode = failed === 0 ? 0 : 1;
