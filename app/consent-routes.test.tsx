import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HEALTH_COPY, TERMS_COPY } from "@/components/consent/copy";
import { consentServer, fakeFetch, resetConsentServer, seedConsent } from "@/components/consent/test-kit";
import { AFTER_SIGN_IN, ATHLETE_HOME, COACH_HOME, WELCOME } from "@/lib/auth/destinations";
import { landingFor } from "@/lib/auth/mode";
import { resetConsentStore } from "@/lib/legal/consent-store";
import { PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal/versions";

/**
 * Who can reach the athlete and coach shells without current terms, privacy
 * and 18+ (docs/consent.md), with NEXT_PUBLIC_CONSENT_FLOW on.
 *
 * Three layers, each tested where it lives:
 *  1. Routing. Every way of signing in ends at "/", and "/" sends an account
 *     that has never chosen a side to /welcome, whose first step is the
 *     required one. No route reaches a shell without passing "/" or a URL.
 *  2. A URL, a deep link or a push-tap straight into a shell. Both shells mount
 *     the re-consent gate beside the page, so whatever the entry, an online
 *     account without current rows meets the modal dialog.
 *  3. The dialog itself: modal, Escape closes nothing, no skip on the terms step.
 *
 * What is not covered here is stated in docs/consent.md: the gate is the app's
 * own and the server does not check terms on a read; it fails open on a read
 * failure and steps aside offline, both by decision.
 */

vi.mock("@/appwrite/browser-client", async () => (await import("@/components/consent/test-kit")).fakeBrowserClient);

const replace = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, push }), usePathname: () => "/today/feedback" }));

type Session = {
  status: "signed-in";
  user: { id: string; name: string; email: string };
  coach: { isCoach: boolean; athleteIds: string[] };
  prefs: { mode: "coach" | "athlete" | null; choseCoach: boolean };
  offline: boolean;
};
let session: Session;
vi.mock("@/lib/auth/session-context", () => ({
  useSession: () => ({ state: session, refresh: async () => {}, recordMode: async () => {} }),
  useRequireSession: () => session,
  useRecordMode: () => {},
}));
vi.mock("@/lib/profile/profile-store", () => ({ fetchProfile: async () => null, claimMyProfile: async () => {} }));

// The shells' own data and chrome, which these tests are not about.
const passthrough = ({ children }: { children: React.ReactNode }) => children;
vi.mock("@/lib/profile/units-context", () => ({ UnitsProvider: passthrough }));
vi.mock("@/lib/exercises/library-context", () => ({ ExerciseLibraryProvider: passthrough }));
vi.mock("@/lib/logging/session-context", () => ({ TrainingSessionProvider: passthrough }));
vi.mock("@/components/shell/coach-shell", () => ({ CoachShell: passthrough }));
vi.mock("@/lib/auth/athletes", () => ({ fetchAthleteNames: async () => [] }));
vi.mock("@/lib/review/queue-store", () => ({ fetchClips: async () => [], fetchReviews: async () => [], subscribeToClips: () => () => {} }));
vi.mock("@/lib/review/coach-replies-context", () => ({ CoachRepliesProvider: passthrough, useCoachReplies: () => ({ unreadCount: 0 }) }));

let online = true;
let modalCalls = 0;

async function loadShells() {
  vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
  vi.resetModules();
  const [{ AthleteProviders }, { CoachLayoutShell }] = await Promise.all([
    import("@/app/(athlete)/providers"),
    import("@/app/(coach)/coach-layout-shell"),
  ]);
  return { AthleteProviders, CoachLayoutShell };
}

const signedIn = (overrides: Partial<Session> = {}): Session => ({
  status: "signed-in",
  user: { id: "u1", name: "Joey", email: "joey@example.com" },
  coach: { isCoach: false, athleteIds: [] },
  prefs: { mode: null, choseCoach: false },
  offline: false,
  ...overrides,
});

const accepted = () => {
  seedConsent({ user_id: "u1", kind: "age18", version: TERMS_VERSION });
  seedConsent({ user_id: "u1", kind: "terms", version: TERMS_VERSION });
  seedConsent({ user_id: "u1", kind: "privacy", version: PRIVACY_VERSION });
};

const popup = () => screen.queryByRole("heading", { name: TERMS_COPY.reconsentHeading });

beforeEach(() => {
  resetConsentServer();
  resetConsentStore();
  window.localStorage.clear();
  replace.mockReset();
  push.mockReset();
  session = signedIn();
  online = true;
  modalCalls = 0;
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
  // jsdom has no showModal. Recording the call is what shows the gate asks for
  // the modal dialog, which is what makes the page behind it inert in a browser.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    modalCalls += 1;
    this.setAttribute("open", "");
  };
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  // @ts-expect-error restoring jsdom's own state: it ships no showModal
  delete HTMLDialogElement.prototype.showModal;
});

describe("every way in goes through the root, and the root sends a new account to /welcome", () => {
  it("email sign-in, account creation, password reset and the Google or Apple callback all land on the root", () => {
    expect(AFTER_SIGN_IN).toBe("/");
    const read = (file: string) => readFileSync(join(process.cwd(), file), "utf8");
    // The sign-in page and the reset page hand it to their forms; the OAuth callback navigates to it itself.
    expect(read("app/sign-in/page.tsx")).toContain("destination={AFTER_SIGN_IN}");
    expect(read("app/sign-in/reset/page.tsx")).toContain("destination={AFTER_SIGN_IN}");
    expect(read("app/sign-in/callback/oauth-callback.tsx")).toContain("router.replace(next.status === \"signed-in\" ? AFTER_SIGN_IN");
  });

  it("an account that has never chosen a side, with no athletes linked, goes to /welcome (the required step comes first there)", () => {
    expect(landingFor({ signedIn: true, mode: null, hasLinks: false, offline: false })).toEqual({ to: WELCOME, adopt: null });
  });

  it("only a remembered, offline session skips /welcome, and the offline gate rule covers that (never block the log)", () => {
    expect(landingFor({ signedIn: true, mode: null, hasLinks: false, offline: true })).toEqual({ to: ATHLETE_HOME, adopt: null });
    // An account with a side already chosen has been through /welcome, or predates it.
    expect(landingFor({ signedIn: true, mode: "athlete", hasLinks: false, offline: false }).to).toBe(ATHLETE_HOME);
    expect(landingFor({ signedIn: true, mode: "coach", hasLinks: true, offline: false }).to).toBe(COACH_HOME);
  });

  it("every page outside the two shells is on the reviewed list, so a new authenticated route cannot appear without one", () => {
    const appDir = join(process.cwd(), "app");
    const pages = (readdirSync(appDir, { recursive: true }) as string[])
      .filter((file) => file.split(sep).pop() === "page.tsx")
      .map((file) => relative("", file).split(sep));
    // Public or pre-consent by design (docs/consent.md): none sits in front of data of the user's.
    const reviewed = new Set(["about", "contact", "design", "offline", "pricing", "privacy", "public-home", "sign-in", "terms", "welcome"]);
    const outside = pages.filter((parts) => parts[0] !== "(athlete)" && parts[0] !== "(coach)" && parts.length > 1).map((parts) => parts[0]);
    expect(outside.filter((top) => !reviewed.has(top))).toEqual([]);
    // And the two shells exist as layouts that mount their providers, which is where the gate is.
    expect(readFileSync(join(appDir, "(athlete)", "layout.tsx"), "utf8")).toContain("<AthleteProviders>");
    expect(readFileSync(join(appDir, "(coach)", "layout.tsx"), "utf8")).toContain("<CoachLayoutShell>");
  });
});

describe("a URL, a deep link or a push-tap into a shell by an account without current terms", () => {
  it("meets the modal dialog over the athlete shell, with the page already mounted underneath", async () => {
    const { AthleteProviders } = await loadShells();
    render(<AthleteProviders><h1>Coach feedback</h1></AthleteProviders>);
    expect(await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading })).toBeInTheDocument();
    expect(modalCalls).toBe(1);
    expect(screen.getByRole("heading", { name: "Coach feedback", hidden: true })).toBeInTheDocument();
  });

  it("meets the modal dialog over the coach shell", async () => {
    session = signedIn({ prefs: { mode: "coach", choseCoach: true }, coach: { isCoach: true, athleteIds: [] } });
    const { CoachLayoutShell } = await loadShells();
    render(<CoachLayoutShell><h1>Roster</h1></CoachLayoutShell>);
    expect(await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading })).toBeInTheDocument();
    expect(modalCalls).toBe(1);
  });

  it.each([
    ["only the Terms version is old", () => {
      seedConsent({ user_id: "u1", kind: "age18", version: TERMS_VERSION });
      seedConsent({ user_id: "u1", kind: "terms", version: "2026-01-01" });
      seedConsent({ user_id: "u1", kind: "privacy", version: PRIVACY_VERSION });
    }],
    ["only the Privacy Policy version is old", () => {
      seedConsent({ user_id: "u1", kind: "age18", version: TERMS_VERSION });
      seedConsent({ user_id: "u1", kind: "terms", version: TERMS_VERSION });
      seedConsent({ user_id: "u1", kind: "privacy", version: "2026-01-01" });
    }],
    ["18+ is missing", () => {
      seedConsent({ user_id: "u1", kind: "terms", version: TERMS_VERSION });
      seedConsent({ user_id: "u1", kind: "privacy", version: PRIVACY_VERSION });
    }],
    ["a health grant is all they have", () => {
      seedConsent({ user_id: "u1", kind: "health", version: "2026-12-02" });
    }],
  ])("asks again when %s, in either shell", async (_label, seed) => {
    seed();
    const { AthleteProviders, CoachLayoutShell } = await loadShells();
    const athlete = render(<AthleteProviders><p>Today</p></AthleteProviders>);
    expect(await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading })).toBeInTheDocument();
    athlete.unmount();
    resetConsentStore();
    render(<CoachLayoutShell><p>Roster</p></CoachLayoutShell>);
    expect(await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading })).toBeInTheDocument();
  });

  it("never asks someone who holds all three, in either shell", async () => {
    accepted();
    const { AthleteProviders, CoachLayoutShell } = await loadShells();
    render(<AthleteProviders><p>Today</p></AthleteProviders>);
    await waitFor(() => expect(consentServer.reads).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(popup()).toBeNull();
    cleanup();
    render(<CoachLayoutShell><p>Roster</p></CoachLayoutShell>);
    await new Promise((r) => setTimeout(r, 20));
    expect(popup()).toBeNull();
  });
});

describe("the popup cannot be dismissed or skipped on the required step", () => {
  async function openPopup() {
    const { AthleteProviders } = await loadShells();
    render(<AthleteProviders><input aria-label="Load" /></AthleteProviders>);
    await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading });
    return screen.getByRole("dialog", { hidden: true });
  }

  it("Escape closes nothing: the cancel event is prevented and the key does not remove it", async () => {
    const dialog = await openPopup();
    const cancel = new Event("cancel", { cancelable: true });
    act(() => {
      dialog.dispatchEvent(cancel);
    });
    expect(cancel.defaultPrevented).toBe(true);
    await userEvent.setup().keyboard("{Escape}");
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(popup()).not.toBeNull();
    expect(dialog).toHaveAttribute("open");
  });

  it("has one button, Continue, and no skip, close or dismiss on the terms step", async () => {
    const dialog = await openPopup();
    const buttons = Array.from(dialog.querySelectorAll("button")).map((b) => b.textContent);
    expect(buttons).toEqual([TERMS_COPY.submit]);
    expect(screen.queryByRole("button", { name: HEALTH_COPY.skip, hidden: true })).toBeNull();
    expect(screen.queryByRole("button", { name: /close|dismiss|later|not now/i, hidden: true })).toBeNull();
  });

  it("Continue with a box empty records nothing and leaves the popup up", async () => {
    const user = userEvent.setup();
    await openPopup();
    await user.click(screen.getByRole("checkbox", { name: TERMS_COPY.age }));
    await user.click(screen.getByRole("button", { name: TERMS_COPY.submit }));
    expect(screen.getByRole("alert")).toHaveTextContent(TERMS_COPY.missing);
    expect(consentServer.posts).toEqual([]);
    expect(popup()).not.toBeNull();
  });

  it("a refused save (the server says the versions moved) keeps the popup up", async () => {
    const user = userEvent.setup();
    await openPopup();
    consentServer.refuse = { status: 400, reason: "stale-version" };
    await user.click(screen.getByRole("checkbox", { name: TERMS_COPY.age }));
    await user.click(screen.getByRole("checkbox", { name: /I accept the Terms/ }));
    await user.click(screen.getByRole("button", { name: TERMS_COPY.submit }));
    expect(await screen.findByRole("alert")).toHaveTextContent(TERMS_COPY.stale);
    expect(popup()).not.toBeNull();
  });
});

describe("the two documented exceptions, as a user would see them", () => {
  it("a failed read of their own rows shows nothing: the app opens as it did, and the next open, or the next time signal returns, asks again", async () => {
    consentServer.readFails = true;
    const { AthleteProviders } = await loadShells();
    render(<AthleteProviders><p>Today</p></AthleteProviders>);
    await waitFor(() => expect(consentServer.reads).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(popup()).toBeNull();
    expect(screen.getByText("Today")).toBeInTheDocument();
    // Recovery: the read works the next time the phone loses and regains signal.
    consentServer.readFails = false;
    online = false;
    await act(async () => {
      window.dispatchEvent(new Event("offline"));
    });
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading })).toBeInTheDocument();
  });

  it("offline, nothing is shown and nothing is read; the popup appears when signal returns", async () => {
    online = false;
    const { AthleteProviders } = await loadShells();
    render(<AthleteProviders><p>Today</p></AthleteProviders>);
    await act(async () => {});
    expect(popup()).toBeNull();
    expect(consentServer.reads).toBe(0);
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading })).toBeInTheDocument();
  });
});
