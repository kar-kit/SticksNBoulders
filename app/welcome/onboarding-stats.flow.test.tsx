import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WelcomeScreen } from "@/app/welcome/welcome-screen";
import { POLICIES } from "@/appwrite/documents/policy";
import {
  fakeFetch,
  resetServer,
  seedHealth,
  seedMax,
  server,
  table,
} from "@/components/onboarding/test-kit";
import { forgetCircle } from "@/lib/auth/circle";
import { forgetUser } from "@/lib/auth/remembered-user";
import { SessionProvider } from "@/lib/auth/session-context";
import { resetHealthGateClient } from "@/lib/legal/health-gate-client";
import { forgetProfile } from "@/lib/profile/profile-store";

/**
 * The best-lifts, sex and bodyweight step of /welcome, end to end, with
 * Appwrite faked at the network boundary and nothing else
 * (components/onboarding/test-kit.ts).
 *
 * What is real: the session, the welcome form, the profile write, the stores,
 * the health gate's client, the Bodyweight write path, and the SERVER half of
 * a max (`setReferenceMax`, run against the same fake), so the rule that a lift
 * with a row is refused is the production rule, not a restatement of it.
 */

const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => "/welcome",
}));

vi.mock("@/appwrite/browser-client", async () => (await import("@/components/onboarding/test-kit")).fakeBrowserClient);

beforeEach(() => {
  vi.clearAllMocks();
  forgetCircle();
  forgetProfile();
  forgetUser();
  resetHealthGateClient();
  resetServer();
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const maxes = () => [...table("reference_maxes").values()];
const weighIns = () => [...table("bodyweight_entries").values()];

/** Opens /welcome, picks a side, and lands on whatever comes next. */
async function chooseAthlete() {
  render(
    <SessionProvider>
      <WelcomeScreen />
    </SessionProvider>,
  );
  await userEvent.click(await screen.findByRole("radio", { name: /Athlete/ }));
  await userEvent.click(screen.getByRole("button", { name: "Continue" }));
}

const stepHeading = () => screen.findByRole("heading", { name: "Add your numbers" });

describe("the step", () => {
  it("comes after the choice and before the photo, for an athlete", async () => {
    await chooseAthlete();
    await stepHeading();
    expect(screen.queryByRole("heading", { name: "Add a photo?" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Skip this step" }));
    expect(await screen.findByRole("heading", { name: "Add a photo?" })).toBeVisible();
  });

  it("is never asked of a coach", async () => {
    render(
      <SessionProvider>
        <WelcomeScreen />
      </SessionProvider>,
    );
    await userEvent.click(await screen.findByRole("radio", { name: /Coach/ }));
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("heading", { name: "Add a photo?" })).toBeVisible();
    expect(screen.queryByText("Add your numbers")).toBeNull();
    expect(server.prefs).not.toHaveProperty("snb_stats_prompt");
  });

  it("skip everything writes nothing but the pref that keeps the card away", async () => {
    await chooseAthlete();
    await stepHeading();
    await userEvent.click(screen.getByRole("button", { name: "Skip this step" }));
    await screen.findByRole("heading", { name: "Add a photo?" });

    expect(maxes()).toEqual([]);
    expect(weighIns()).toEqual([]);
    expect(table("profiles").get("u1")?.sex).toBeUndefined();
    // Merged into the account's prefs, not written over them.
    expect(server.prefs).toMatchObject({ theme: "dark", snb_mode: "athlete", snb_stats_prompt: "done" });
  });

  it("saving with every field blank is the same as skipping, and says nothing is wrong", async () => {
    await chooseAthlete();
    await stepHeading();
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    await screen.findByRole("heading", { name: "Add a photo?" });
    expect(maxes()).toEqual([]);
    expect(server.posts).toEqual([]);
  });

  it("has no blocking validation: it asks for no field", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    seedHealth(true);
    await chooseAthlete();
    await stepHeading();
    expect(screen.getByLabelText("Squat, kg")).not.toBeRequired();
    expect(screen.getByLabelText("Bodyweight, kg")).not.toBeRequired();
    expect(screen.getByRole("button", { name: "Skip this step" })).toBeEnabled();
  });

  it("explains in one line why sex is asked", async () => {
    await chooseAthlete();
    await stepHeading();
    expect(screen.getByText("Used to work out your DOTS score. Your coach can see it.")).toBeVisible();
    expect(screen.getByText(/Reported by you, not yet proven in the app/)).toBeVisible();
  });
});

describe("saving part of it", () => {
  it("writes one lift as the athlete's own unproven word, and nothing else", async () => {
    await chooseAthlete();
    await stepHeading();
    await userEvent.type(screen.getByLabelText("Squat, kg"), "220");
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    await screen.findByRole("heading", { name: "Add a photo?" });

    expect(server.posts).toEqual([
      expect.objectContaining({ athleteId: "u1", exerciseId: "ex_squat", kind: "tested", valueKg: 220, source: "self_reported" }),
    ]);
    expect(maxes()).toHaveLength(1);
    expect(maxes()[0]).toMatchObject({
      exercise_id: "ex_squat",
      kind: "tested",
      value_kg: 220,
      source: "self_reported",
      recorded_by: "u1",
    });
    expect(weighIns()).toEqual([]);
    expect(table("profiles").get("u1")?.sex).toBeUndefined();
    expect(server.prefs).toMatchObject({ snb_stats_prompt: "done" });
  });

  it("writes sex alone, to the profile", async () => {
    await chooseAthlete();
    await stepHeading();
    await userEvent.click(screen.getByRole("button", { name: "Female" }));
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    await screen.findByRole("heading", { name: "Add a photo?" });
    expect(table("profiles").get("u1")?.sex).toBe("female");
    expect(maxes()).toEqual([]);
  });

  it("lets a chosen sex be taken back before saving", async () => {
    await chooseAthlete();
    await stepHeading();
    const male = screen.getByRole("button", { name: "Male" });
    await userEvent.click(male);
    expect(male).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(male);
    expect(male).toHaveAttribute("aria-pressed", "false");
  });
});

describe("with the health consent held", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    seedHealth(true);
  });

  it("asks bodyweight too, and the whole form saves through the existing paths", async () => {
    await chooseAthlete();
    await stepHeading();
    await userEvent.type(screen.getByLabelText("Squat, kg"), "220");
    await userEvent.type(screen.getByLabelText("Bench, kg"), "150");
    await userEvent.type(screen.getByLabelText("Deadlift, kg"), "260");
    await userEvent.click(screen.getByRole("button", { name: "Male" }));
    await userEvent.type(screen.getByLabelText("Bodyweight, kg"), "82.4");
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    await screen.findByRole("heading", { name: "Add a photo?" });

    expect(maxes().map((m) => [m.exercise_id, m.value_kg, m.source])).toEqual([
      ["ex_squat", 220, "self_reported"],
      ["ex_bench", 150, "self_reported"],
      ["ex_dead", 260, "self_reported"],
    ]);
    expect(table("profiles").get("u1")?.sex).toBe("male");
    expect(weighIns()).toHaveLength(1);
    expect(weighIns()[0]).toMatchObject({ athlete_id: "u1", weight_kg: 82.4 });
    // The weigh-in carries the stamp the Bodyweight screen's provenance check needs.
    expect(weighIns()[0].$permissions).toContain('update("user:u1")');
  });

  it("holds bodyweight to 20 to 400 kg, as the Bodyweight screen does, and writes nothing on a refusal", async () => {
    await chooseAthlete();
    await stepHeading();
    await userEvent.type(screen.getByLabelText("Squat, kg"), "220");
    await userEvent.type(screen.getByLabelText("Bodyweight, kg"), "18");
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/between 20 and 400 kg/);
    expect(weighIns()).toEqual([]);
    // Nothing partial: the valid lift was not written behind the refusal.
    expect(maxes()).toEqual([]);
    expect(screen.getByRole("heading", { name: "Add your numbers" })).toBeVisible();
  });

  it("shows an existing weigh-in instead of asking again", async () => {
    table("bodyweight_entries").set("w1", {
      $id: "w1",
      $permissions: POLICIES.bodyweight_entries({ athleteId: "u1" }),
      athlete_id: "u1",
      weight_kg: 90.5,
      measured_on: "2026-12-01",
      recorded_at: "2026-12-01T07:00:00.000Z",
    });
    await chooseAthlete();
    await stepHeading();
    expect(screen.queryByLabelText("Bodyweight, kg")).toBeNull();
    expect(screen.getByText("90.5 kg")).toBeVisible();
  });
});

describe("with the consent flow off", () => {
  // No consent step exists, so "you have not agreed" would be false and a
  // bodyweight asked here would be health data collected with no stated basis.
  it("asks no bodyweight, says it is off for now, and still asks sex and maxes", async () => {
    await chooseAthlete();
    await stepHeading();
    expect(screen.queryByLabelText("Bodyweight, kg")).toBeNull();
    expect(screen.getByText("Bodyweight is off for now. You can add it in Me.")).toBeVisible();
    expect(screen.queryByText(/you have not agreed/)).toBeNull();
    expect(screen.getByLabelText("Squat, kg")).toBeVisible();
    expect(screen.getByRole("button", { name: "Female" })).toBeVisible();

    await userEvent.type(screen.getByLabelText("Squat, kg"), "220");
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    await screen.findByRole("heading", { name: "Add a photo?" });
    expect(maxes()).toHaveLength(1);
    expect(weighIns()).toEqual([]);
  });

  it("asks no bodyweight even when a consent row is already granted", async () => {
    seedHealth(true);
    await chooseAthlete();
    await stepHeading();
    expect(screen.queryByLabelText("Bodyweight, kg")).toBeNull();
  });
});

describe("without the health consent", () => {
  const OFF = "Bodyweight stays off because you have not agreed to share health data. You can change this in Me.";

  it("omits bodyweight with one calm line when it was never agreed, and still asks sex and maxes", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    await chooseAthlete();
    await stepHeading();
    expect(screen.getByText(OFF)).toBeVisible();
    expect(screen.queryByLabelText("Bodyweight, kg")).toBeNull();
    expect(screen.getByLabelText("Squat, kg")).toBeVisible();
    expect(screen.getByRole("button", { name: "Female" })).toBeVisible();

    await userEvent.type(screen.getByLabelText("Squat, kg"), "220");
    await userEvent.click(screen.getByRole("button", { name: "Male" }));
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    await screen.findByRole("heading", { name: "Add a photo?" });

    expect(maxes()).toHaveLength(1);
    expect(table("profiles").get("u1")?.sex).toBe("male");
    // Never a weigh-in without consent.
    expect(weighIns()).toEqual([]);
  });

  it("does the same for a consent that was withdrawn", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    seedHealth(false);
    await chooseAthlete();
    await stepHeading();
    expect(screen.getByText(OFF)).toBeVisible();
    expect(screen.queryByLabelText("Bodyweight, kg")).toBeNull();
  });

  it("does the same for a grant to older wording", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    table("consents").set("c1", {
      $id: "c1", $permissions: [], user_id: "u1", kind: "health", version: "2025-01-01",
      granted: true, source: "welcome", accepted_at: "2026-12-10T10:00:00.000Z",
    });
    await chooseAthlete();
    await stepHeading();
    expect(screen.getByText(OFF)).toBeVisible();
  });

  it("says something neutral, and asks nothing, when the consent cannot be read", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    server.failReads.add("consents");
    await chooseAthlete();
    await stepHeading();
    expect(screen.queryByLabelText("Bodyweight, kg")).toBeNull();
    expect(screen.getByText("Bodyweight is off for now. You can add it in Me.")).toBeVisible();
  });
});

describe("units", () => {
  it("takes pounds, converts them to kilograms to the gram, and stores kilograms", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    seedHealth(true);
    await chooseAthlete();
    await stepHeading();
    await userEvent.click(screen.getByRole("button", { name: "Pounds" }));
    await userEvent.type(screen.getByLabelText("Squat, lb"), "225");
    await userEvent.type(screen.getByLabelText("Bodyweight, lb"), "180");
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    await screen.findByRole("heading", { name: "Add a photo?" });

    expect(maxes()[0].value_kg).toBe(102.058);
    expect(weighIns()[0].weight_kg).toBe(81.647);
  });

  it("starts in the unit the athlete's profile already holds", async () => {
    server.circles.add("circle_u1");
    table("profiles").set("u1", {
      $id: "u1",
      $permissions: POLICIES.profiles({ athleteId: "u1" }),
      user_id: "u1",
      display_name: "Joey",
      units: "lb",
    });
    await chooseAthlete();
    await stepHeading();
    expect(screen.getByLabelText("Squat, lb")).toBeVisible();
    expect(screen.getByRole("button", { name: "Pounds" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("what is already stored", () => {
  it("shows a lift a coach has already set, read-only, and never asks for it or writes over it", async () => {
    seedMax("coach_row", "ex_squat", "tested", 200);
    await chooseAthlete();
    await stepHeading();

    expect(screen.queryByLabelText("Squat, kg")).toBeNull();
    const squat = screen.getByLabelText("Squat, already set");
    expect(within(squat).getByText("200 kg")).toBeVisible();
    expect(within(squat).getByText("tested")).toBeVisible();
    // The other two are still asked.
    expect(screen.getByLabelText("Deadlift, kg")).toBeVisible();

    await userEvent.type(screen.getByLabelText("Deadlift, kg"), "260");
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    await screen.findByRole("heading", { name: "Add a photo?" });

    expect(server.posts.map((p) => p.exerciseId)).toEqual(["ex_dead"]);
    expect(table("reference_maxes").get("coach_row")).toMatchObject({ value_kg: 200, recorded_by: "coach_ruairi" });
    expect(maxes()).toHaveLength(2);
  });

  it("treats a coach's training max as a row too", async () => {
    seedMax("coach_row", "ex_bench", "training", 140);
    await chooseAthlete();
    await stepHeading();
    expect(screen.queryByLabelText("Bench, kg")).toBeNull();
    const bench = screen.getByLabelText("Bench, already set");
    expect(within(bench).getByText("140 kg")).toBeVisible();
    expect(within(bench).getByText("training max")).toBeVisible();
  });

  it("shows an earlier self-reported max with its marker, never as a tested one", async () => {
    seedMax("old_word", "ex_squat", "tested", 220, { source: "self_reported", recorded_by: "u1" });
    await chooseAthlete();
    await stepHeading();
    const squat = screen.getByLabelText("Squat, already set");
    expect(within(squat).getByText("220 kg")).toBeVisible();
    expect(within(squat).getByText("self-reported")).toBeVisible();
    expect(within(squat).getByText("Reported by you, not yet proven in the app")).toBeVisible();
    expect(within(squat).queryByText("tested")).toBeNull();
    // Remove is offered here too, so a typo does not wait until Me.
    expect(within(squat).getByRole("button", { name: "Remove my reported Squat" })).toBeVisible();
  });

  it("removes an earlier self-reported max from /welcome and asks that lift again", async () => {
    seedMax("old_word", "ex_squat", "tested", 220, { source: "self_reported", recorded_by: "u1" });
    await chooseAthlete();
    await stepHeading();
    await userEvent.click(screen.getByRole("button", { name: "Remove my reported Squat" }));
    expect(await screen.findByLabelText("Squat, kg")).toBeVisible();
    expect(maxes()).toHaveLength(0);
  });

  it("holds when a row lands between reading and saving: the server refuses it and nothing is shadowed", async () => {
    await chooseAthlete();
    await stepHeading();
    // The coach writes the squat after the screen read the table.
    seedMax("late_coach_row", "ex_squat", "tested", 200);
    await userEvent.type(screen.getByLabelText("Squat, kg"), "260");
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    // Not an error to the athlete: it is simply already set.
    await screen.findByRole("heading", { name: "Add a photo?" });
    expect(server.posts).toHaveLength(1);
    expect(maxes()).toHaveLength(1);
    expect(maxes()[0]).toMatchObject({ $id: "late_coach_row", value_kg: 200 });
  });

  it("skips sex when it is already set", async () => {
    server.circles.add("circle_u1");
    table("profiles").set("u1", {
      $id: "u1",
      $permissions: POLICIES.profiles({ athleteId: "u1" }),
      user_id: "u1",
      display_name: "Joey",
      sex: "male",
    });
    await chooseAthlete();
    await stepHeading();
    expect(screen.queryByRole("button", { name: "Female" })).toBeNull();
    expect(screen.queryByText("Used for your DOTS score only.")).toBeNull();
  });
});

describe("refusals and failures", () => {
  it("rejects over 600 kg in the form, in the athlete's unit, and writes nothing", async () => {
    await chooseAthlete();
    await stepHeading();
    await userEvent.type(screen.getByLabelText("Squat, kg"), "700");
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A max over 600 kg is a typo");
    expect(server.posts).toEqual([]);
    expect(screen.getByRole("heading", { name: "Add your numbers" })).toBeVisible();
    // The way out is still there.
    expect(screen.getByRole("button", { name: "Skip this step" })).toBeEnabled();
  });

  it("rejects over 600 kg typed in pounds", async () => {
    await chooseAthlete();
    await stepHeading();
    await userEvent.click(screen.getByRole("button", { name: "Pounds" }));
    await userEvent.type(screen.getByLabelText("Deadlift, lb"), "1400");
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/over 1322.8 lb/);
    expect(server.posts).toEqual([]);
  });

  it("does not trust the browser: the server refuses an over-600 max too", async () => {
    server.maxRoute = { status: 400, body: { error: "invalid", reason: "A max over 600kg is a typo." } };
    await chooseAthlete();
    await stepHeading();
    await userEvent.type(screen.getByLabelText("Squat, kg"), "220");
    await userEvent.type(screen.getByLabelText("Deadlift, kg"), "260");
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t save your squat and deadlift. You can add them later on Me.");
    expect(maxes()).toEqual([]);
  });

  it("says calmly what did not save, keeps what did, and lets the athlete carry on", async () => {
    server.maxRoute = { status: 500, body: { error: "failed" } };
    await chooseAthlete();
    await stepHeading();
    await userEvent.type(screen.getByLabelText("Squat, kg"), "220");
    await userEvent.click(screen.getByRole("button", { name: "Male" }));
    await userEvent.click(screen.getByRole("button", { name: "Save and continue" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t save your squat. You can add it later on Me.");
    // The part that could save, saved.
    expect(table("profiles").get("u1")?.sex).toBe("male");
    // The primary button now leaves; there is no second attempt to be forced through.
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("heading", { name: "Add a photo?" })).toBeVisible();
    expect(server.prefs).toMatchObject({ snb_stats_prompt: "done" });
  });

  it("skips a step it cannot read, says so, and leaves the card to try again later", async () => {
    server.failReads.add("reference_maxes");
    await chooseAthlete();
    expect(await screen.findByText("Couldn’t load this just now. You can add these any time on Me.")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("heading", { name: "Add a photo?" })).toBeVisible();
    // Not answered, so the card on Today is still the second chance.
    expect(server.prefs).not.toHaveProperty("snb_stats_prompt");
  });
});
