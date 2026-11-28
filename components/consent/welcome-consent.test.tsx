import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { resetConsentStore } from "@/lib/legal/consent-store";
import { HEALTH_CONSENT_VERSION, PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal/versions";
import { ALPHA_COPY, HEALTH_COPY, TERMS_COPY } from "./copy";
import { consentServer, fakeFetch, resetConsentServer, seedConsent } from "./test-kit";
import WelcomeConsent from "./welcome-consent";

/** The three consent steps at the front of /welcome. Store and screens real; network faked. */

vi.mock("@/appwrite/browser-client", async () => (await import("./test-kit")).fakeBrowserClient);

const onDone = vi.fn();

beforeEach(() => {
  resetConsentServer();
  resetConsentStore();
  onDone.mockReset();
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const start = async () => {
  render(<WelcomeConsent userId="u1" onDone={onDone} />);
  return screen.findByRole("heading", { level: 1 });
};

async function acceptTerms(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("checkbox", { name: TERMS_COPY.age }));
  await user.click(screen.getByRole("checkbox", { name: /I accept the Terms and have read the Privacy Policy/ }));
  await user.click(screen.getByRole("button", { name: TERMS_COPY.submit }));
}

describe("the consent steps in /welcome", () => {
  it("opens on the required screen with both boxes unticked", async () => {
    expect(await start()).toHaveTextContent(TERMS_COPY.welcomeHeading);
    for (const box of screen.getAllByRole("checkbox")) expect(box).not.toBeChecked();
    expect(screen.getByText(TERMS_COPY.ageHint)).toBeInTheDocument();
  });

  it("will not go on with only one box ticked, and records nothing", async () => {
    const user = userEvent.setup();
    await start();
    await user.click(screen.getByRole("checkbox", { name: /I accept the Terms/ }));
    await user.click(screen.getByRole("button", { name: TERMS_COPY.submit }));
    expect(screen.getByRole("alert")).toHaveTextContent(TERMS_COPY.missing);
    expect(consentServer.posts).toEqual([]);
  });

  it("records 18+, terms and privacy together from welcome, then asks about health on its own screen", async () => {
    const user = userEvent.setup();
    await start();
    await acceptTerms(user);
    expect(await screen.findByRole("heading", { name: HEALTH_COPY.heading })).toBeInTheDocument();
    expect(consentServer.posts).toEqual([
      {
        source: "welcome",
        consents: [
          { kind: "age18", version: TERMS_VERSION, granted: true },
          { kind: "terms", version: TERMS_VERSION, granted: true },
          { kind: "privacy", version: PRIVACY_VERSION, granted: true },
        ],
      },
    ]);
    // Never bundled: the health box is a separate, unticked choice.
    expect(screen.getByRole("checkbox", { name: HEALTH_COPY.agree })).not.toBeChecked();
    expect(screen.getByText(HEALTH_COPY.body)).toBeInTheDocument();
  });

  it("lets health be skipped, recording nothing for it", async () => {
    const user = userEvent.setup();
    await start();
    await acceptTerms(user);
    await screen.findByRole("heading", { name: HEALTH_COPY.heading });
    await user.click(screen.getByRole("button", { name: HEALTH_COPY.skip }));
    expect(await screen.findByRole("heading", { name: ALPHA_COPY.heading })).toBeInTheDocument();
    expect(consentServer.posts).toHaveLength(1);
  });

  it("treats Continue with the box empty as a skip", async () => {
    const user = userEvent.setup();
    await start();
    await acceptTerms(user);
    await screen.findByRole("heading", { name: HEALTH_COPY.heading });
    await user.click(screen.getByRole("button", { name: HEALTH_COPY.submit }));
    await screen.findByRole("heading", { name: ALPHA_COPY.heading });
    expect(consentServer.posts).toHaveLength(1);
  });

  it("records health only when ticked, then shows the alpha notice and finishes", async () => {
    const user = userEvent.setup();
    await start();
    await acceptTerms(user);
    await screen.findByRole("heading", { name: HEALTH_COPY.heading });
    await user.click(screen.getByRole("checkbox", { name: HEALTH_COPY.agree }));
    await user.click(screen.getByRole("button", { name: HEALTH_COPY.submit }));
    await screen.findByRole("heading", { name: ALPHA_COPY.heading });
    expect(consentServer.posts[1]).toEqual({
      source: "welcome",
      consents: [{ kind: "health", version: HEALTH_CONSENT_VERSION, granted: true }],
    });
    expect(screen.getByText(ALPHA_COPY.body)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: ALPHA_COPY.submit }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("does not ask again for what a reload already recorded", async () => {
    seedConsent({ user_id: "u1", kind: "age18", version: TERMS_VERSION });
    seedConsent({ user_id: "u1", kind: "terms", version: TERMS_VERSION });
    seedConsent({ user_id: "u1", kind: "privacy", version: PRIVACY_VERSION });
    expect(await start()).toHaveTextContent(HEALTH_COPY.heading);
  });

  it("stays on the required screen with a plain message when the save fails", async () => {
    const user = userEvent.setup();
    await start();
    consentServer.reachable = false;
    await acceptTerms(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(TERMS_COPY.failed);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(TERMS_COPY.welcomeHeading);
  });

  it("tells a stale tab to reload when the server has moved on to a new version", async () => {
    const user = userEvent.setup();
    await start();
    consentServer.refuse = { status: 400, reason: "stale-version" };
    await acceptTerms(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(TERMS_COPY.stale);
  });

  it("starts at the required screen when the read fails", async () => {
    consentServer.readFails = true;
    expect(await start()).toHaveTextContent(TERMS_COPY.welcomeHeading);
    await waitFor(() => expect(consentServer.reads).toBe(1));
  });
});
