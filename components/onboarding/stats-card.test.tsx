import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { POLICIES } from "@/appwrite/documents/policy";
import { StatsCard } from "@/components/onboarding/stats-card";
import { fakeFetch, resetServer, seedHealth, seedMax, server, table } from "@/components/onboarding/test-kit";
import { forgetCircle } from "@/lib/auth/circle";
import { forgetUser } from "@/lib/auth/remembered-user";
import { SessionProvider } from "@/lib/auth/session-context";
import type { Exercise } from "@/lib/exercises/match";
import { resetHealthGateClient } from "@/lib/legal/health-gate-client";
import { forgetProfile } from "@/lib/profile/profile-store";

/**
 * The card on Today for an athlete who predates the onboarding step, with
 * Appwrite faked at the network boundary (components/onboarding/test-kit.ts).
 * The session, the stores, the health gate's client and the pref write are real.
 */

vi.mock("@/appwrite/browser-client", async () => (await import("@/components/onboarding/test-kit")).fakeBrowserClient);

const LIBRARY: Exercise[] = [
  { id: "ex_squat", name: "Squat", normalisedName: "squat", isGlobal: true },
  { id: "ex_bench", name: "Bench Press", normalisedName: "bench press", isGlobal: true },
  { id: "ex_dead", name: "Deadlift", normalisedName: "deadlift", isGlobal: true },
];

beforeEach(() => {
  vi.clearAllMocks();
  forgetCircle();
  forgetProfile();
  forgetUser();
  resetHealthGateClient();
  resetServer();
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  // An existing athlete: they chose a side long ago.
  server.prefs = { snb_mode: "athlete" };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const mount = (exercises: readonly Exercise[] = LIBRARY) =>
  render(
    <SessionProvider>
      <StatsCard userId="u1" exercises={exercises} />
    </SessionProvider>,
  );

const card = () => screen.queryByRole("region", { name: "Add your numbers" });
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

const seedProfile = (sex: string) =>
  table("profiles").set("u1", {
    $id: "u1",
    $permissions: POLICIES.profiles({ athleteId: "u1" }),
    user_id: "u1",
    display_name: "Joey",
    sex,
  });

const completeAll = () => {
  seedMax("m1", "ex_squat", "tested", 200);
  seedMax("m2", "ex_bench", "tested", 130);
  seedMax("m3", "ex_dead", "tested", 240);
  seedProfile("male");
};

describe("who sees it", () => {
  it("shows once to an athlete with something to add, linking to Me", async () => {
    mount();
    expect(await screen.findByRole("region", { name: "Add your numbers" })).toBeVisible();
    expect(screen.getByText("Add your best lifts, sex and bodyweight")).toBeVisible();
    expect(screen.getByRole("link", { name: "Add them" })).toHaveAttribute("href", "/me/stats");
    expect(screen.getByRole("button", { name: "Not now" })).toBeVisible();
  });

  it("never shows to a coach with athletes linked, and reads nothing for them", async () => {
    table("coach_athlete_links").set("l1", {
      $id: "l1",
      $permissions: [],
      coach_id: "u1",
      athlete_id: "a9",
      status: "active",
    });
    mount();
    await settle();
    expect(card()).toBeNull();
    expect(table("reference_maxes").size).toBe(0);
  });

  it("never shows to someone who has ever chosen coach mode", async () => {
    server.prefs = { snb_mode: "athlete", snb_chose_coach: true };
    mount();
    await settle();
    expect(card()).toBeNull();
  });

  it("never shows once dismissed", async () => {
    server.prefs = { snb_mode: "athlete", snb_stats_prompt: "done" };
    mount();
    await settle();
    expect(card()).toBeNull();
  });

  it("renders nothing while the library has not loaded", async () => {
    mount([]);
    await settle();
    expect(card()).toBeNull();
  });

  it("renders nothing, and does not guess, when a read fails", async () => {
    server.failReads.add("reference_maxes");
    mount();
    await settle();
    expect(card()).toBeNull();
    expect(server.prefs).not.toHaveProperty("snb_stats_prompt");
  });
});

describe("showing once (Joey, 11 Dec 2026)", () => {
  it("records the pref as soon as it is shown, and stays on screen for that visit", async () => {
    mount();
    expect(await screen.findByRole("region", { name: "Add your numbers" })).toBeVisible();
    await waitFor(() => expect(server.prefs).toMatchObject({ snb_mode: "athlete", snb_stats_prompt: "done" }));
    await settle();
    // The pref flipping must not take the card away mid-visit.
    expect(card()).not.toBeNull();
    expect(screen.getByRole("link", { name: "Add them" })).toHaveAttribute("href", "/me/stats");
  });

  it("does not come back on the next visit, whether or not it was dismissed", async () => {
    const first = mount();
    expect(await screen.findByRole("region", { name: "Add your numbers" })).toBeVisible();
    await waitFor(() => expect(server.prefs).toHaveProperty("snb_stats_prompt", "done"));
    first.unmount();
    mount();
    await settle();
    expect(card()).toBeNull();
  });

  it("is not recorded for a coach, who is never shown it", async () => {
    server.prefs = { snb_mode: "athlete", snb_chose_coach: true };
    mount();
    await settle();
    expect(server.prefs).not.toHaveProperty("snb_stats_prompt");
  });

  it("is not recorded when a read fails, because nothing was shown", async () => {
    server.failReads.add("reference_maxes");
    mount();
    await settle();
    expect(card()).toBeNull();
    expect(server.prefs).not.toHaveProperty("snb_stats_prompt");
  });
});

describe("dismissing", () => {
  it("Not now hides it and stores the pref, merged into the others", async () => {
    mount();
    await userEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(card()).toBeNull();
    await waitFor(() => expect(server.prefs).toMatchObject({ snb_mode: "athlete", snb_stats_prompt: "done" }));
  });

  it("stays gone on the next visit", async () => {
    const first = mount();
    await userEvent.click(await screen.findByRole("button", { name: "Not now" }));
    await waitFor(() => expect(server.prefs).toHaveProperty("snb_stats_prompt", "done"));
    first.unmount();
    mount();
    await settle();
    expect(card()).toBeNull();
  });
});

describe("when there is nothing left to give", () => {
  it("hides, and records it, once all three maxes, a sex and (with consent) a bodyweight exist", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    completeAll();
    seedHealth(true);
    table("bodyweight_entries").set("b1", {
      $id: "b1",
      $permissions: POLICIES.bodyweight_entries({ athleteId: "u1" }),
      athlete_id: "u1",
      weight_kg: 90,
      measured_on: "2026-12-01",
      recorded_at: "2026-12-01T08:00:00.000Z",
    });
    mount();
    await waitFor(() => expect(server.prefs).toHaveProperty("snb_stats_prompt", "done"));
    expect(card()).toBeNull();
  });

  it("does not ask for a bodyweight it could not save: complete but for that, consent withheld", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    completeAll();
    seedHealth(false);
    mount();
    await waitFor(() => expect(server.prefs).toHaveProperty("snb_stats_prompt", "done"));
    expect(card()).toBeNull();
  });

  it("still shows when only the bodyweight is missing and consent is given", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    completeAll();
    seedHealth(true);
    mount();
    expect(await screen.findByRole("region", { name: "Add your numbers" })).toBeVisible();
  });

  it("counts a coach's row as a lift already done, and a self-reported one too", async () => {
    seedMax("m1", "ex_squat", "tested", 200);
    seedMax("m2", "ex_bench", "tested", 130, { source: "self_reported", recorded_by: "u1" });
    seedProfile("female");
    mount();
    // The deadlift is still open, so the card stays.
    expect(await screen.findByRole("region", { name: "Add your numbers" })).toBeVisible();
  });

  it("with the consent flow off, never counts a missing bodyweight as something to give: complete but for that, it records done", async () => {
    completeAll();
    seedHealth(true);
    mount();
    await waitFor(() => expect(server.prefs).toHaveProperty("snb_stats_prompt", "done"));
    expect(card()).toBeNull();
  });

  it("does not record done when the library lacks a lift, because it cannot be sure", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    seedHealth(false);
    seedMax("m1", "ex_squat", "tested", 200);
    seedProfile("male");
    mount(LIBRARY.slice(0, 1));
    await settle();
    expect(card()).toBeNull();
    expect(server.prefs).not.toHaveProperty("snb_stats_prompt");
  });
});
