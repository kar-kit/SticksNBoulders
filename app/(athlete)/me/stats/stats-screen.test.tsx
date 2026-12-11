import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { fakeFetch, resetServer, seedHealth, seedMax, server, table } from "@/components/onboarding/test-kit";
import { forgetCircle } from "@/lib/auth/circle";
import { forgetUser } from "@/lib/auth/remembered-user";
import { SessionProvider } from "@/lib/auth/session-context";
import { resetHealthGateClient } from "@/lib/legal/health-gate-client";
import { forgetProfile } from "@/lib/profile/profile-store";
import { StatsScreen } from "./stats-screen";

/** Me > Best lifts: the same step as /welcome, for an athlete who skipped it or predates it. */

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn() }),
  usePathname: () => "/me/stats",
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
  server.prefs = { snb_mode: "athlete" };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const mount = () =>
  render(
    <SessionProvider>
      <StatsScreen />
    </SessionProvider>,
  );

describe("Me > Best lifts", () => {
  it("asks the lifts, offers Save and Not now, and goes back to Home on Not now", async () => {
    mount();
    expect(await screen.findByLabelText("Squat, kg")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(push).toHaveBeenCalledWith("/today");
    expect(table("reference_maxes").size).toBe(0);
  });

  it("saves a lift as self-reported and says so, staying on the page with the number now shown as stored", async () => {
    mount();
    await userEvent.type(await screen.findByLabelText("Squat, kg"), "230");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Saved.");
    expect(server.posts).toEqual([expect.objectContaining({ exerciseId: "ex_squat", valueKg: 230, source: "self_reported" })]);
    const stored = await screen.findByLabelText("Squat, already set");
    expect(within(stored).getByText("self-reported")).toBeVisible();
    expect(push).not.toHaveBeenCalled();
  });

  it("shows a coach's number read-only, with no Remove, and does not ask that lift again", async () => {
    seedMax("m1", "ex_squat", "training", 180);
    mount();
    const stored = await screen.findByLabelText("Squat, already set");
    expect(within(stored).getByText("training max")).toBeVisible();
    expect(within(stored).queryByRole("button", { name: /Remove/ })).toBeNull();
    expect(screen.queryByLabelText("Squat, kg")).toBeNull();
    expect(screen.getByLabelText("Bench, kg")).toBeVisible();
  });

  it("lets the athlete remove their own reported number, and the lift is asked again", async () => {
    seedMax("m1", "ex_squat", "tested", 300, { source: "self_reported", recorded_by: "u1" });
    mount();
    const stored = await screen.findByLabelText("Squat, already set");
    await userEvent.click(within(stored).getByRole("button", { name: "Remove my reported Squat" }));

    expect(await screen.findByLabelText("Squat, kg")).toBeVisible();
    await waitFor(() => expect(table("reference_maxes").size).toBe(0));
  });
});

describe("Me > Best lifts, bodyweight", () => {
  it("with the consent flow off asks no bodyweight and says it is off for now, not that the athlete has not agreed", async () => {
    mount();
    await screen.findByLabelText("Squat, kg");
    expect(screen.queryByLabelText("Bodyweight, kg")).toBeNull();
    expect(screen.getByText("Bodyweight is off for now. You can add it in Me.")).toBeVisible();
    expect(screen.queryByText(/you have not agreed/)).toBeNull();
  });

  it("with the flag on and the consent held asks bodyweight", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    seedHealth(true);
    mount();
    expect(await screen.findByLabelText("Bodyweight, kg")).toBeVisible();
  });

  it("with the flag on and no consent says so and asks nothing", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    mount();
    await screen.findByLabelText("Squat, kg");
    expect(screen.queryByLabelText("Bodyweight, kg")).toBeNull();
    expect(screen.getByText(/you have not agreed/)).toBeVisible();
  });
});
