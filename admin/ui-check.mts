/**
 * Drives the real page in headless Chromium against the real handler, with an
 * in-memory fake behind it. No Appwrite client is ever constructed, so this
 * cannot touch the live project, and it needs no environment.
 *
 *   npx tsx admin/ui-check.mts [screenshot-dir]     (default /tmp/snb-admin-shots)
 *
 * Not part of `npm test`: it needs a browser, and the handler tests already
 * cover the server side. Run it after any change to admin/index.html.
 */
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright";
import { createAdminHandler, createAdminServer, listenLoopback } from "./handler";
import { createFakeCore, TRAP_EMAIL, TRAP_PHONE } from "./fake-core";

const shots = process.argv[2] ?? "/tmp/snb-admin-shots";
mkdirSync(shots, { recursive: true });

const normaliseCode = (typed: string) => {
  const s = typed.toUpperCase().replace(/[\s-]/g, "");
  const body = s.startsWith("EA") ? s.slice(2) : s;
  return /^[A-Z0-9]{8}$/.test(body) ? `EA-${body}` : null;
};

// The login check is mandatory, so the browser plays the part of the one
// tailnet user `tailscale serve` would identify.
const LOGIN = "you@example.test";

const { core, calls, codes } = createFakeCore();
const server = createAdminServer(
  createAdminHandler({
    core,
    html: readFileSync(new URL("./index.html", import.meta.url), "utf8"),
    normaliseCode,
    requiredLogin: LOGIN,
  }),
);
const port = await listenLoopback(server, 0);
const url = `http://127.0.0.1:${port}/`;

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`);
}

const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    extraHTTPHeaders: { "Tailscale-User-Login": LOGIN },
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: `http://127.0.0.1:${port}` });
  const page = await context.newPage();

  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  // The 400 and 409 below are the refusals this script provokes on purpose; Chromium logs every non-2xx fetch.
  page.on("console", (m) => {
    if (m.type() !== "error" && m.type() !== "warning") return;
    if (/Failed to load resource: the server responded with a status of (400|409)\b/.test(m.text())) return;
    problems.push(`console ${m.type()}: ${m.text()}`);
  });
  const apiBodies: string[] = [];
  page.on("response", async (r) => { if (r.url().includes("/api/")) apiBodies.push(await r.text()); });
  let injectedDialog = false;
  const dialogs: string[] = [];
  page.on("dialog", async (d) => {
    if (d.type() === "alert") injectedDialog = true; // the XSS probe in a display name would trigger this
    dialogs.push(`${d.type()}: ${d.message()}`);
    await d.dismiss();
  });

  await page.goto(url);
  await page.waitForSelector("#codes-body tr");

  // --- Read side ---------------------------------------------------------
  const codeRows = await page.locator("#codes-body tr").count();
  const peopleRows = await page.locator("#people-body tr").count();
  check("codes table lists all 5 seeded codes", codeRows === 5, `got ${codeRows}`);
  check("people table lists all 3 seeded people", peopleRows === 3, `got ${peopleRows}`);

  const badges = await page.locator("#codes-body tr .badge").allTextContents();
  check("status badges are active, claimed, expired and revoked", ["active", "claimed", "expired", "revoked"].every((s) => badges.includes(s)), badges.join(","));

  const claimedRow = page.locator('#codes-body tr[data-code="EA-7K2M9XQD"]');
  check("a claimed code shows its claimant by name", (await claimedRow.textContent())?.includes("Maya T") === true);
  check("a claimed code shows its coach", (await claimedRow.textContent())?.includes("Ruairi") === true);
  check("expiry shows relative and absolute", /in \d+ days?/.test((await claimedRow.locator("td").nth(5).textContent()) ?? "") && /20\d\d/.test((await claimedRow.locator("td").nth(5).textContent()) ?? ""));

  const revokeButtons = await page.locator("#codes-body button", { hasText: "Revoke" }).count();
  check("only the one active code has a Revoke button", revokeButtons === 1, `got ${revokeButtons}`);

  const peopleText = (await page.locator("#people-body").textContent()) ?? "";
  check("people table has registered, last accessed and via-code columns filled", peopleText.includes("EA-7K2M9XQD") && peopleText.includes("never"));
  check("a hostile display name renders as text, not markup", peopleText.includes("<img src=x onerror=alert(1)>") && (await page.locator("img").count()) === 0 && !injectedDialog);
  check("a blocked account is labelled blocked", (await page.locator("#people-body .badge.blocked").count()) === 1);

  const everything = (await page.content()) + apiBodies.join("\n");
  check("no email or phone anywhere in the DOM or any API response", !everything.includes(TRAP_EMAIL) && !everything.includes(TRAP_PHONE) && !/user_id|userId|"email"|"phone"/.test(apiBodies.join("")));

  const select = await page.locator("#coach option").allTextContents();
  check("coach dropdown is No coach plus the coaches", select.join("|") === "No coach|Ruairi|Sam", select.join("|"));
  check("expiry defaults to 14 days", (await page.inputValue("#days")) === "14");

  await page.screenshot({ path: `${shots}/desktop.png`, fullPage: true });

  // --- Issue -------------------------------------------------------------
  await page.selectOption("#coach", { label: "Sam" });
  await page.fill("#label", "Test lifter");
  await page.click("#issue-btn");
  await page.waitForSelector("#issued:not([hidden])");
  const issued = ((await page.textContent("#issued-code")) ?? "").trim();
  check("issuing shows the new code large", /^EA-[A-Z0-9]{8}$/.test(issued), issued);
  check("the issue call carried the coach, label and 14 days", JSON.stringify(calls.issue.at(-1)) === JSON.stringify({ coachId: "coach-sam", label: "Test lifter", expiresInDays: 14 }), JSON.stringify(calls.issue.at(-1)));
  const fontSize = await page.locator("#issued-code").evaluate((n) => parseFloat(getComputedStyle(n).fontSize));
  check("the code is displayed at 26px or larger", fontSize >= 26, String(fontSize));
  check("the form clears its label after issuing", (await page.inputValue("#label")) === "");
  await page.waitForSelector(`#codes-body tr[data-code="${issued}"]`);
  const newFirst = await page.locator("#codes-body tr").first().getAttribute("data-code");
  check("the new code appears first in the table as active, for Sam", newFirst === issued && ((await page.locator("#codes-body tr").first().textContent()) ?? "").includes("Sam") && (await page.locator("#codes-body tr").first().locator(".badge.active").count()) === 1);

  await page.click("#copy");
  await page.waitForFunction(() => document.getElementById("copy")?.textContent === "Copied");
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  check("Copy puts the code on the clipboard", clip === issued, clip);
  await page.screenshot({ path: `${shots}/after-issue.png`, fullPage: true });

  // --- Issue refused -----------------------------------------------------
  const before = calls.issue.length;
  await page.fill("#days", "91");
  await page.click("#issue-btn");
  check("91 days is blocked by the form before any request", calls.issue.length === before && (await page.locator("#days:invalid").count()) === 1);
  await page.fill("#days", "14");
  await page.fill("#label", "someone@example.test");
  await page.click("#issue-btn");
  await page.waitForFunction(() => (document.getElementById("flash")?.textContent ?? "").includes("email"));
  check("the server's refusal of an email label is shown, and nothing is minted", calls.issue.length === before && (await page.locator("#issued").isHidden()));
  await page.fill("#label", "");

  // --- Revoke ------------------------------------------------------------
  const target = page.locator('#codes-body tr[data-code="EA-9PQRW4TS"]');
  await target.locator("button").click();
  check("revoke asks for confirmation naming the code", dialogs.at(-1)?.startsWith("confirm: Revoke EA-9PQRW4TS") === true, dialogs.at(-1));
  check("dismissing the confirm revokes nothing", calls.revoke.length === 0 && (await target.locator(".badge.active").count()) === 1);

  page.removeAllListeners("dialog");
  page.on("dialog", (d) => d.accept());
  await target.locator("button").click();
  await page.waitForSelector('#codes-body tr[data-code="EA-9PQRW4TS"] .badge.revoked');
  check("accepting the confirm revokes the code and drops its button", calls.revoke.join() === "EA-9PQRW4TS" && (await target.locator("button").count()) === 0);

  // A code claimed after the page loaded: the page still shows it active.
  const racing = page.locator(`#codes-body tr[data-code="${issued}"]`);
  codes.find((c) => c.code === issued)!.status = "claimed";
  await racing.locator("button").click();
  await page.waitForFunction(() => (document.getElementById("flash")?.textContent ?? "").includes("was claimed"));
  check("revoking a code claimed in the meantime says so and refreshes to claimed", (await racing.locator(".badge.claimed").count()) === 1);

  check("no console errors, page errors or CSP violations", problems.length === 0, problems.join(" | "));

  // --- Phone -------------------------------------------------------------
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, extraHTTPHeaders: { "Tailscale-User-Login": LOGIN } });
  const small = await phone.newPage();
  await small.goto(url);
  await small.waitForSelector("#codes-body tr");
  const overflow = await small.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("at 390px wide there is no horizontal scroll", overflow <= 0, `overflow ${overflow}px`);
  check("at 390px each cell carries its label", (await small.locator("#codes-body tr").first().locator("td").first().evaluate((n) => getComputedStyle(n, "::before").content)).includes("Code"));
  await small.screenshot({ path: `${shots}/phone.png`, fullPage: true });
  await phone.close();
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}

console.log(failures === 0 ? `\nAll checks passed. Screenshots in ${shots}` : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
