/** The list of screens, and what "rendered" means for each. */
import { buildDb, buildAthleteDb, coachUser, athleteUser, at } from "./fixtures.mjs";

const THU_EVENING = at(0, 3, "18:20");

const waitGone = (page, text) => page.getByText(text, { exact: true }).waitFor({ state: "detached", timeout: 15000 }).catch(() => {});

/** /api/clip: every file id plays the one neutral clip. */
const clipUrls = (BASE) => async (req) => {
  const body = req.postDataJSON?.() ?? {};
  return { json: { urls: Object.fromEntries((body.fileIds ?? []).map((id) => [id, `${BASE}/__fake/clip.webm`])) } };
};

export function buildShots({ BASE }) {
  return [
    {
      name: "coach-roster",
      route: "/coach/roster",
      viewport: { width: 1440, height: 900 },
      scale: 2,
      now: THU_EVENING,
      db: buildDb("roster"),
      user: coachUser(),
      ready: async (page) => {
        await page.getByRole("heading", { name: "Roster" }).waitFor({ timeout: 20000 });
        await page.locator('[role="row"]').nth(6).waitFor({ timeout: 20000 });
        await waitGone(page, "Loading…");
      },
    },
    {
      name: "coach-review",
      route: "/coach/review",
      viewport: { width: 1440, height: 900 },
      scale: 2,
      now: THU_EVENING,
      db: buildDb("review"),
      user: coachUser(),
      apiRoutes: { "/api/clip": clipUrls(BASE) },
      // Chromium's own "buffering" ring can sit on a paused clip; play it a beat and pause on a frame.
      after: async (page) => {
        await page.evaluate(async () => {
          const v = document.querySelector("video");
          if (!v) return;
          v.muted = true;
          await v.play().catch(() => {});
          await new Promise((r) => setTimeout(r, 500));
          v.pause();
          v.currentTime = 0.5;
          v.muted = false;
        });
        await page.waitForTimeout(600);
      },
      ready: async (page) => {
        await page.getByRole("heading").first().waitFor({ timeout: 20000 });
        await page.locator("video").first().waitFor({ timeout: 20000 });
        await page.waitForFunction(() => (document.querySelector("video")?.readyState ?? 0) >= 3, null, { timeout: 15000 }).catch(() => {});
        await page.getByText("Loading").waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
        if (process.env.SNB_DEBUG) console.log("video:", JSON.stringify(await page.evaluate(() => { const v = document.querySelector("video"); return v && { rs: v.readyState, ns: v.networkState, err: v.error && v.error.code, src: v.currentSrc, w: v.videoWidth, poster: v.poster, paused: v.paused, seeking: v.seeking, t: v.currentTime }; })));
      },
    },
    {
      name: "athlete-today",
      route: "/today",
      viewport: { width: 390, height: 844 },
      scale: 3,
      mobile: true,
      now: at(0, 3, "07:50"),
      db: buildAthleteDb("today", at(0, 3, "07:50")),
      user: athleteUser("aiden"),
      apiRoutes: { "/api/circle": async () => ({ json: { ok: true } }) },
      ready: async (page) => {
        await page.waitForTimeout(1500);
      },
    },
    {
      name: "athlete-log",
      route: "/log",
      viewport: { width: 390, height: 844 },
      scale: 3,
      mobile: true,
      now: at(0, 3, "18:08"),
      db: buildAthleteDb("log", at(0, 3, "18:08")),
      user: athleteUser("aiden"),
      apiRoutes: { "/api/circle": async () => ({ json: { ok: true } }) },
      // A rest 55 seconds in, of a three-minute rest: what the bar looks like between back-off sets.
      initScript: `try { if (!localStorage.getItem("snb.rest-timer")) localStorage.setItem("snb.rest-timer", JSON.stringify({ startedAt: new Date(Date.now() - 55000).toISOString(), restMs: 180000 })); } catch {}`,
      resetScroll: false,
      ready: async (page) => {
        await page.getByText("Add set").first().waitFor({ timeout: 20000 });
        await page.waitForTimeout(1500);
      },
      // The next back-off set, added and waiting for its confirm tap: the one active row.
      after: async (page) => {
        await page.getByText("Add set").first().click();
        await page.waitForTimeout(800);
        if (process.env.SNB_DEBUG) console.log("buttons:", JSON.stringify(await page.evaluate(() => [...document.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") || b.textContent?.trim()).slice(0, 40))));
        await page.getByRole("button", { name: "Log Set 4" }).scrollIntoViewIfNeeded();
        await page.evaluate(() => { const b = document.querySelector('[aria-label="Log Set 4"]'); b?.scrollIntoView({ block: "center" }); });
        await page.waitForTimeout(500);
      },
    },
    {
      name: "coach-program",
      route: "/coach/programs/prog_aiden",
      viewport: { width: 1440, height: 900 },
      scale: 2,
      now: THU_EVENING,
      db: buildAthleteDb("editor", THU_EVENING),
      user: coachUser(),
      ready: async (page) => {
        await page.getByRole("button", { name: "Week", exact: true }).or(page.getByRole("tab", { name: "Week", exact: true })).first().waitFor({ timeout: 20000 });
        await page.waitForTimeout(1500);
      },
      after: async (page) => {
        await page.getByRole("button", { name: "Week", exact: true }).or(page.getByRole("tab", { name: "Week", exact: true })).first().click();
        await page.waitForTimeout(1200);
        // The current week. (The weekday buttons RESCHEDULE a day, so none is clicked.)
        await page.getByText("Week 3", { exact: true }).first().click();
        await page.waitForTimeout(1800);
      },
    },
  ];
}
