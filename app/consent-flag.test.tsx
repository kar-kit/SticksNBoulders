import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ALPHA_COPY, HEALTH_COPY, PRIVACY_COPY, TERMS_COPY } from "@/components/consent/copy";
import { consentServer, fakeFetch, resetConsentServer } from "@/components/consent/test-kit";

/**
 * NEXT_PUBLIC_CONSENT_FLOW, both halves, through the real screens that read
 * it: /welcome, the athlete layout's providers and Me, Privacy and data.
 *
 * Each of those reads the flag once, when its module loads (that is what lets
 * the bundler drop the lazy import with the flag unset), so every test sets
 * the env and then imports fresh. Off must be exactly dev: no consent step, no
 * gate, no Privacy row, and not one read of the consents table.
 */

vi.mock("@/appwrite/browser-client", async () => (await import("@/components/consent/test-kit")).fakeBrowserClient);

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, push: vi.fn() }), usePathname: () => "/today" }));

const session = {
  status: "signed-in" as const,
  user: { id: "u1", name: "Joey", email: "joey@example.com" },
  coach: { isCoach: false, athleteIds: [] as string[] },
  prefs: { mode: null, choseCoach: false },
  offline: false,
};
vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({ state: session, refresh: async () => {}, recordMode: async () => {} }),
  useRequireSession: () => session,
  useRecordMode: () => {},
}));
vi.mock("@/lib/profile/profile-store", () => ({ fetchProfile: async () => null, claimMyProfile: async () => {} }));
vi.mock("@/lib/auth/welcome-store", () => ({ completeWelcome: async () => {} }));

// The athlete providers' own data, which these tests are not about.
const passthrough = ({ children }: { children: React.ReactNode }) => children;
vi.mock("@/lib/profile/units-context", () => ({ UnitsProvider: passthrough }));
vi.mock("@/lib/exercises/library-context", () => ({ ExerciseLibraryProvider: passthrough }));
vi.mock("@/lib/logging/session-context", () => ({ TrainingSessionProvider: passthrough }));

// The other rows on that screen, likewise.
vi.mock("@/components/coach/coach-link", () => ({ CoachLink: () => null }));
vi.mock("@/components/profile/training-settings", () => ({ TrainingSettings: () => null }));
vi.mock("@/components/profile/photo-settings", () => ({ PhotoSettings: () => null }));
vi.mock("@/components/profile/suggestion-mode-note", () => ({ SuggestionModeNote: () => null }));
vi.mock("@/components/coach/invite-code", () => ({ InviteCodePanel: () => null }));
vi.mock("@/components/profile/notification-settings", () => ({ NotificationSettings: () => null }));
vi.mock("@/components/profile/connections-link", () => ({ ConnectionsLink: () => null }));
vi.mock("@/components/export/export-log", () => ({ ExportLog: () => null }));

async function load(flag: string | undefined) {
  if (flag === undefined) vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "");
  else vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", flag);
  vi.resetModules();
  const [{ WelcomeScreen }, { AthleteProviders }, { PrivacyScreen }] = await Promise.all([
    import("@/app/welcome/welcome-screen"),
    import("@/app/(athlete)/providers"),
    import("@/app/(athlete)/me/privacy/privacy-screen"),
  ]);
  return { WelcomeScreen, AthleteProviders, PrivacyScreen };
}

beforeEach(() => {
  resetConsentServer();
  replace.mockReset();
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const QUESTION = "How will you use Sticks N Boulders?";

describe("with NEXT_PUBLIC_CONSENT_FLOW unset (production)", () => {
  it("opens /welcome on the coach-or-athlete question, as on dev", async () => {
    const { WelcomeScreen } = await load(undefined);
    render(<WelcomeScreen />);
    expect(screen.getByRole("heading", { name: QUESTION })).toBeInTheDocument();
    expect(screen.queryByText(TERMS_COPY.age)).toBeNull();
  });

  it("puts no gate in the athlete app and reads no consent rows", async () => {
    const { AthleteProviders } = await load(undefined);
    render(<AthleteProviders><p>Today</p></AthleteProviders>);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText("Today")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(consentServer.reads).toBe(0);
  });

  it("shows no Privacy section on Privacy and data", async () => {
    const { PrivacyScreen } = await load(undefined);
    render(<PrivacyScreen />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("heading", { name: PRIVACY_COPY.heading })).toBeNull();
    expect(consentServer.reads).toBe(0);
  });

  it("treats any value but \"on\" as off", async () => {
    const { WelcomeScreen } = await load("true");
    render(<WelcomeScreen />);
    expect(screen.getByRole("heading", { name: QUESTION })).toBeInTheDocument();
  });
});

describe("with NEXT_PUBLIC_CONSENT_FLOW=on", () => {
  it("walks a new account through 18+ and Terms, the required health tick, the alpha notice, then the coach-or-athlete question", async () => {
    const user = userEvent.setup();
    const { WelcomeScreen } = await load("on");
    render(<WelcomeScreen />);

    expect(await screen.findByRole("heading", { name: TERMS_COPY.welcomeHeading })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: QUESTION })).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: TERMS_COPY.age }));
    await user.click(screen.getByRole("checkbox", { name: /I accept the Terms/ }));
    await user.click(screen.getByRole("button", { name: TERMS_COPY.submit }));

    // Health is a required tick for a new account: no skip, and Continue stays on the step until it is ticked.
    await screen.findByRole("heading", { name: HEALTH_COPY.heading });
    expect(screen.queryByRole("button", { name: HEALTH_COPY.skip })).toBeNull();
    await user.click(screen.getByRole("button", { name: HEALTH_COPY.submit }));
    expect(screen.getByRole("alert")).toHaveTextContent(HEALTH_COPY.missing);
    expect(screen.queryByRole("heading", { name: QUESTION })).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: HEALTH_COPY.agree }));
    await user.click(screen.getByRole("button", { name: HEALTH_COPY.submit }));
    await user.click(await screen.findByRole("button", { name: ALPHA_COPY.submit }));

    expect(await screen.findByRole("heading", { name: QUESTION })).toBeInTheDocument();
    expect(consentServer.posts.map((p) => p.source)).toEqual(["welcome", "welcome"]);
  });

  it("puts the re-consent gate over the athlete app for an account with no rows", async () => {
    const { AthleteProviders } = await load("on");
    render(<AthleteProviders><p>Today</p></AthleteProviders>);
    expect(await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading })).toBeInTheDocument();
    expect(screen.getByText("Today")).toBeInTheDocument();
  });

  it("shows the Privacy section on Privacy and data", async () => {
    const { PrivacyScreen } = await load("on");
    render(<PrivacyScreen />);
    expect(await screen.findByRole("heading", { name: PRIVACY_COPY.heading })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("switch", { name: new RegExp(PRIVACY_COPY.health) })).not.toBeChecked());
  });
});
