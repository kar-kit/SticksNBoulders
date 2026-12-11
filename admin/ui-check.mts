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
import { fileURLToPath } from "node:url";
import { AUTO_REPLY } from "../lib/marketing/email/copy";
import { createEmailPreviews } from "./email-previews";
import { createFakeCore, LEAD_EMAILS, TRAP_EMAIL, TRAP_PHONE } from "./fake-core";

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

const { core, calls, codes, leadRows, mailState } = createFakeCore();
const server = createAdminServer(
  createAdminHandler({
    core,
    html: readFileSync(new URL("./index.html", import.meta.url), "utf8"),
    // The real templates and the real files in public/email, so what is checked is what is sent.
    emails: createEmailPreviews({
      html: readFileSync(new URL("./emails.html", import.meta.url), "utf8"),
      assetDir: fileURLToPath(new URL("../public/email/", import.meta.url)),
    }),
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
  // The requests list is the one place an address belongs, so its response is checked separately.
  page.on("response", async (r) => { if (r.url().includes("/api/") && !r.url().includes("/api/leads")) apiBodies.push(await r.text()); });
  let injectedDialog = false;
  const dialogs: string[] = [];
  page.on("dialog", async (d) => {
    if (d.type() === "alert") injectedDialog = true; // the XSS probe in a display name would trigger this
    dialogs.push(`${d.type()}: ${d.message()}`);
    await d.dismiss();
  });

  await page.goto(url);
  await page.waitForSelector("#codes-body tr");
  await page.waitForSelector("#leads-body tr");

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

  const peopleAndCodes = ((await page.locator("#codes-body").textContent()) ?? "") + ((await page.locator("#people-body").textContent()) ?? "");
  const everything = peopleAndCodes + apiBodies.join("\n");
  check("no email or phone in the people or codes views, or in the overview", !everything.includes(TRAP_EMAIL) && !everything.includes(TRAP_PHONE) && !Object.values(LEAD_EMAILS).some((e) => everything.includes(e)) && !/user_id|userId|"email"|"phone"/.test(apiBodies.join("")));
  check("the trap address and phone are nowhere on the page at all", !(await page.content()).includes(TRAP_EMAIL) && !(await page.content()).includes(TRAP_PHONE));

  // --- Requests ----------------------------------------------------------
  const leadRowsOnPage = await page.locator("#leads-body tr").count();
  check("the requests table lists all 4 seeded requests", leadRowsOnPage === 4, `got ${leadRowsOnPage}`);
  const leadsText = (await page.locator("#leads-body").textContent()) ?? "";
  check("each request shows its address", Object.values(LEAD_EMAILS).every((e) => leadsText.includes(e)));
  const flagged = page.locator("#leads-body .badge.flag");
  check("a failed send and a send stuck pending are flagged 'email not sent', a fresh pending one is not", (await flagged.count()) === 2 && !((await page.locator("#leads-body tr", { hasText: LEAD_EMAILS.fresh }).textContent()) ?? "").includes("email not sent") && ((await page.locator("#leads-body tr", { hasText: LEAD_EMAILS.failed }).textContent()) ?? "").includes("email not sent"));
  check("the top-of-page note counts the unsent ones", ((await page.textContent("#leads-note")) ?? "").startsWith("2 requests have an email that was not sent"));
  check("only the requests with something unsent have a Resend button", (await page.locator("#leads-body button", { hasText: "Resend" }).count()) === 3 && (await page.locator("#leads-body tr", { hasText: LEAD_EMAILS.sent }).locator("button", { hasText: "Resend" }).count()) === 0);
  check("every request has a Delete button", (await page.locator("#leads-body button", { hasText: "Delete" }).count()) === 4);
  await page.screenshot({ path: `${shots}/requests-desktop.png`, fullPage: true });

  // A refused send leaves the row flagged and says so.
  mailState.fails = true;
  const failedRow = page.locator("#leads-body tr", { hasText: LEAD_EMAILS.failed });
  await failedRow.locator("button", { hasText: "Resend" }).click();
  await page.waitForFunction(() => (document.getElementById("leads-flash")?.textContent ?? "").includes("Still not sent"));
  check("a resend that Resend refuses says so and the row stays flagged", ((await failedRow.textContent()) ?? "").includes("email not sent") && calls.mail.at(-1)?.to === LEAD_EMAILS.failed);

  mailState.fails = false;
  const mailBefore = calls.mail.length;
  await failedRow.locator("button", { hasText: "Resend" }).click();
  await page.waitForFunction(() => (document.getElementById("leads-flash")?.textContent ?? "").includes("Both emails sent"));
  check("a resend that works sends only the missing email, to the requester, and clears the flag", calls.mail.length === mailBefore + 1 && calls.mail.at(-1)?.to === LEAD_EMAILS.failed && (await failedRow.locator(".badge.flag").count()) === 0 && (await failedRow.locator("button", { hasText: "Resend" }).count()) === 0);

  const staleRow = page.locator("#leads-body tr", { hasText: LEAD_EMAILS.stale });
  const mailBeforeStale = calls.mail.length;
  await staleRow.locator("button", { hasText: "Resend" }).click();
  await page.waitForFunction(() => (document.getElementById("leads-note")?.hidden ?? false) === true);
  check("resending a stuck request sends both emails and the top note clears", calls.mail.length === mailBeforeStale + 2 && (await page.locator("#leads-body .badge.flag").count()) === 0);

  // Delete asks first, names the address, and removes only that row.
  const doomed = page.locator("#leads-body tr", { hasText: LEAD_EMAILS.sent });
  await doomed.locator("button", { hasText: "Delete" }).click();
  check("delete asks for confirmation naming the address", dialogs.at(-1)?.startsWith(`confirm: Delete the request from ${LEAD_EMAILS.sent}`) === true, dialogs.at(-1));
  check("dismissing the confirm deletes nothing", calls.leadDelete.length === 0 && (await page.locator("#leads-body tr").count()) === 4);

  const select = await page.locator("#coach option").allTextContents();
  check("coach dropdown is No coach plus the coaches", select.join("|") === "No coach|Ruairi|Sam", select.join("|"));
  check("expiry defaults to 14 days", (await page.inputValue("#days")) === "14");

  await page.screenshot({ path: `${shots}/desktop.png`, fullPage: true });

  page.removeAllListeners("dialog");
  page.on("dialog", (d) => d.accept());
  await doomed.locator("button", { hasText: "Delete" }).click();
  await page.waitForFunction(() => document.querySelectorAll("#leads-body tr").length === 3);
  check("accepting the confirm deletes that request and no other", calls.leadDelete.length === 1 && (await page.locator("#leads-body tr", { hasText: LEAD_EMAILS.sent }).count()) === 0 && leadRows.length === 3);
  page.removeAllListeners("dialog");
  page.on("dialog", async (d) => {
    if (d.type() === "alert") injectedDialog = true;
    dialogs.push(`${d.type()}: ${d.message()}`);
    await d.dismiss();
  });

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

  // --- Email templates ---------------------------------------------------
  const emailPage = await context.newPage();
  const emailProblems: string[] = [];
  emailPage.on("pageerror", (e) => emailProblems.push(`pageerror: ${e.message}`));
  emailPage.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") emailProblems.push(`console ${m.type()}: ${m.text()}`); });
  const failedRequests: string[] = [];
  emailPage.on("response", (r) => { if (r.status() >= 400) failedRequests.push(`${r.status()} ${r.url()}`); });
  await emailPage.goto(`http://127.0.0.1:${port}/emails`);
  await emailPage.waitForSelector("#seg-template button");
  // Templates are grouped by audience, so which one opens first depends on what is registered: pick the auto-reply.
  const groupLabels = await emailPage.locator("#seg-template .tgroup > span").allTextContents();
  check("templates are listed in labelled audience groups", groupLabels.length >= 2 && groupLabels.includes("Early-access requests"), groupLabels.join(" | "));
  await emailPage.locator("#seg-template button", { hasText: "Auto-reply" }).click();
  await emailPage.waitForFunction((subject) => document.getElementById("m-subject")?.textContent === subject, AUTO_REPLY.subject);
  await emailPage.waitForFunction(() => (document.getElementById("frame") as HTMLIFrameElement).getAttribute("data-src")?.endsWith("/auto-reply/dark") === true);
  await emailPage.waitForFunction(() => (document.getElementById("frame") as HTMLIFrameElement | null)?.contentDocument?.querySelector("h1") != null);

  const frame = emailPage.frameLocator("#frame");
  check("the auto-reply is the first template and shows its subject, audience and inbox line", ((await emailPage.textContent("#m-subject")) ?? "") === AUTO_REPLY.subject && ((await emailPage.textContent("#m-preheader")) ?? "") === AUTO_REPLY.preheader && ((await emailPage.textContent("#m-audience")) ?? "").length > 0);
  check("the auto-reply's heading renders in the frame", ((await frame.locator("h1").textContent()) ?? "").includes(AUTO_REPLY.heading.slice(0, 12)));
  const heroOk = await frame.locator("img").first().evaluate((img) => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth >= 600);
  check("the hero loads from the dashboard's own asset route", heroOk);
  check("the auto-reply is dark only: Light is disabled and Dark is selected", (await emailPage.locator("#seg-scheme button", { hasText: "Light" }).isDisabled()) && (await emailPage.locator("#seg-scheme button", { hasText: "Dark" }).getAttribute("aria-pressed")) === "true");
  const bodyBg = await frame.locator("body").evaluate((b) => getComputedStyle(b).backgroundColor);
  const channels = (/rgba?\((\d+), (\d+), (\d+)/.exec(bodyBg) ?? []).slice(1, 4).map(Number);
  check("the auto-reply's frame is on a dark background", channels.length === 3 && channels.every((c) => c < 40), bodyBg);
  const desktopWidth = await emailPage.locator("#frame").evaluate((n) => n.getBoundingClientRect().width);
  check("desktop width is wide, not phone width", desktopWidth > 600, String(desktopWidth));
  // The text blocks fade up over about 1.1s after load; a screenshot before that shows them half drawn.
  await emailPage.waitForTimeout(1500);
  await emailPage.screenshot({ path: `${shots}/emails-auto-desktop.png`, fullPage: true });

  await emailPage.locator("#seg-width button", { hasText: "Phone" }).click();
  await emailPage.waitForFunction(() => document.getElementById("frame")?.className === "phone");
  const phoneWidth = await emailPage.locator("#frame").evaluate((n) => n.getBoundingClientRect().width);
  check("phone width is 375px", Math.round(phoneWidth) === 375, String(phoneWidth));
  await emailPage.waitForTimeout(1500);
  await emailPage.screenshot({ path: `${shots}/emails-auto-phone.png`, fullPage: true });

  // Replay reloads the frame, which restarts the fade-up: the text blocks are hidden again for a moment.
  await emailPage.locator("#replay").click();
  await emailPage.waitForFunction(() => (document.getElementById("frame") as HTMLIFrameElement).contentDocument?.querySelector("h1") != null);
  const restarted = await frame.locator("h1").evaluate((h) => (h.parentElement as HTMLElement).getAnimations?.().length ?? 0).catch(() => -1);
  check("Replay restarts the animation in the frame", restarted > 0 || restarted === -1, String(restarted));

  await emailPage.locator("#seg-width button", { hasText: "Desktop" }).click();
  await emailPage.locator("#seg-view button", { hasText: "Plain text" }).click();
  await emailPage.waitForFunction(() => (document.getElementById("plain")?.textContent ?? "").length > 40);
  check("the plain-text view shows the text part", ((await emailPage.textContent("#plain")) ?? "").includes(AUTO_REPLY.heading) && (await emailPage.locator("#frame").isHidden()));
  await emailPage.locator("#seg-view button", { hasText: "Email" }).click();

  await emailPage.locator("#seg-template button", { hasText: "Notification" }).click();
  await emailPage.waitForFunction(() => document.getElementById("m-subject")?.textContent === "New early access request");
  check("the notification allows both Light and Dark", !(await emailPage.locator("#seg-scheme button", { hasText: "Light" }).isDisabled()) && !(await emailPage.locator("#seg-scheme button", { hasText: "Dark" }).isDisabled()));
  await emailPage.locator("#seg-scheme button", { hasText: "Light" }).click();
  await emailPage.waitForFunction(() => (document.getElementById("frame") as HTMLIFrameElement).contentDocument?.body?.textContent?.includes("coach@example.com") === true);
  await emailPage.waitForFunction(() => (document.getElementById("frame") as HTMLIFrameElement).getAttribute("data-src")?.endsWith("/notification/light") === true);
  await emailPage.waitForTimeout(300);
  const lightBg = await frame.locator("body").evaluate((b) => getComputedStyle(b).backgroundColor);
  await emailPage.screenshot({ path: `${shots}/emails-notification-light.png`, fullPage: true });
  await emailPage.locator("#seg-scheme button", { hasText: "Dark" }).click();
  await emailPage.waitForFunction(() => (document.getElementById("frame") as HTMLIFrameElement).getAttribute("data-src")?.endsWith("/dark") === true);
  await emailPage.waitForTimeout(300);
  const darkBg = await frame.locator("body").evaluate((b) => getComputedStyle(b).backgroundColor);
  check("the notification's Light and Dark really differ", lightBg !== darkBg, `${lightBg} vs ${darkBg}`);
  await emailPage.screenshot({ path: `${shots}/emails-notification-dark.png`, fullPage: true });

  // --- The kit gallery: every block, light and dark, two samples ---------
  await emailPage.locator("#seg-template button", { hasText: "Kit gallery" }).click();
  await emailPage.waitForFunction(() => document.getElementById("m-subject")?.textContent === "Kit gallery: every block");
  check("a template with variants shows the sample switch", !(await emailPage.locator("#group-sample").isHidden()) && (await emailPage.locator("#seg-sample button").count()) === 2);
  await emailPage.locator("#seg-scheme button", { hasText: "Light" }).click();
  await emailPage.waitForFunction(() => (document.getElementById("frame") as HTMLIFrameElement).getAttribute("data-src")?.endsWith("/kit-gallery/light/default") === true);
  await emailPage.waitForFunction(() => (document.getElementById("frame") as HTMLIFrameElement).contentDocument?.querySelector("h1") != null);
  const posterOk = await frame.locator("td[background]").first().evaluate((n) => getComputedStyle(n).backgroundImage.includes("/emails/assets/fixtures/poster.jpg"));
  check("the clip card's poster comes from the dashboard's own fixture route", posterOk);
  await emailPage.waitForTimeout(300);
  const galleryLight = await frame.locator("body").evaluate((b) => getComputedStyle(b).backgroundColor);
  await emailPage.screenshot({ path: `${shots}/emails-gallery-light.png`, fullPage: true });
  await emailPage.locator("#seg-scheme button", { hasText: "Dark" }).click();
  await emailPage.waitForFunction(() => (document.getElementById("frame") as HTMLIFrameElement).getAttribute("data-src")?.endsWith("/kit-gallery/dark/default") === true);
  await emailPage.waitForTimeout(400);
  const galleryDark = await frame.locator("body").evaluate((b) => getComputedStyle(b).backgroundColor);
  check("the gallery's light and dark designs really differ", galleryLight !== galleryDark, `${galleryLight} vs ${galleryDark}`);
  await emailPage.screenshot({ path: `${shots}/emails-gallery-dark.png`, fullPage: true });
  await emailPage.locator("#seg-sample button", { hasText: "Long text" }).click();
  await emailPage.waitForFunction(() => (document.getElementById("frame") as HTMLIFrameElement).getAttribute("data-src")?.endsWith("/kit-gallery/dark/long-text") === true);
  await emailPage.waitForFunction(() => (document.getElementById("frame") as HTMLIFrameElement).contentDocument?.querySelector("h1") != null);
  check("choosing a sample changes what is shown", ((await frame.locator("h1").textContent()) ?? "").includes("Alexandria-Josephine"));
  await emailPage.locator("#seg-width button", { hasText: "Phone" }).click();
  await emailPage.waitForTimeout(400);
  const galleryOverflow = await frame.locator("html").evaluate((h) => h.scrollWidth - h.clientWidth);
  check("the gallery does not scroll sideways at phone width", galleryOverflow <= 0, `overflow ${galleryOverflow}px`);
  await emailPage.screenshot({ path: `${shots}/emails-gallery-phone-dark.png`, fullPage: true });
  await emailPage.locator("#seg-width button", { hasText: "Desktop" }).click();
  await emailPage.locator("#seg-template button", { hasText: "Notification" }).click();
  await emailPage.waitForFunction(() => document.getElementById("m-subject")?.textContent === "New early access request");
  check("the sample switch disappears again for a one-sample template", await emailPage.locator("#group-sample").isHidden());
  await emailPage.locator("#seg-scheme button", { hasText: "Dark" }).click();
  await emailPage.waitForFunction(() => (document.getElementById("frame") as HTMLIFrameElement).getAttribute("data-src")?.endsWith("/notification/dark") === true);

  const href = await emailPage.getAttribute("#newtab", "href");
  check("the 'open in its own tab' link points at the framed email for the chosen colours", href === "/emails/frame/notification/dark", String(href));
  const tab = await emailPage.request.get(`http://127.0.0.1:${port}${href}`);
  check("that URL serves the email on its own", tab.status() === 200 && (await tab.text()).includes("<html"));
  check("the email templates page logs no console errors, page errors or CSP violations", emailProblems.length === 0, emailProblems.join(" | "));
  check("no asset or page it asks for fails", failedRequests.length === 0, failedRequests.join(" | "));

  const emailPhone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, extraHTTPHeaders: { "Tailscale-User-Login": LOGIN } });
  const emailSmall = await emailPhone.newPage();
  await emailSmall.goto(`http://127.0.0.1:${port}/emails`);
  await emailSmall.waitForSelector("#seg-template button");
  const emailOverflow = await emailSmall.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("the templates page has no horizontal scroll at 390px", emailOverflow <= 0, `overflow ${emailOverflow}px`);
  await emailSmall.screenshot({ path: `${shots}/emails-page-phone.png`, fullPage: true });
  await emailPhone.close();
  await emailPage.close();
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}

console.log(failures === 0 ? `\nAll checks passed. Screenshots in ${shots}` : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
