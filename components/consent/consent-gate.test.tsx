import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { resetConsentStore } from "@/lib/legal/consent-store";
import { HEALTH_CONSENT_VERSION, PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal/versions";
import ConsentGate from "./consent-gate";
import { TERMS_COPY } from "./copy";
import { consentServer, fakeFetch, resetConsentServer, seedConsent } from "./test-kit";

/**
 * The re-consent screen for existing accounts. The store, the derivation and
 * the screen are real; Appwrite's read and POST /api/consent are the fakes in
 * test-kit.ts.
 */

vi.mock("@/appwrite/browser-client", async () => (await import("./test-kit")).fakeBrowserClient);

const replace = vi.fn();
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, push }), usePathname: () => "/today/feedback" }));

let online = true;
function setOnline(next: boolean) {
  online = next;
  act(() => {
    window.dispatchEvent(new Event(next ? "online" : "offline"));
  });
}

/** Stands in for whatever page the gate sits beside: a push-tap deep link, a half-typed set. */
function DeepLinkedPage() {
  const [typed, setTyped] = useState("");
  return (
    <main>
      <h1>Coach feedback</h1>
      <label>
        Load
        <input value={typed} onChange={(e) => setTyped(e.target.value)} />
      </label>
    </main>
  );
}

const renderGate = () =>
  render(
    <>
      <DeepLinkedPage />
      <ConsentGate userId="u1" />
    </>,
  );

const accepted = () => {
  seedConsent({ user_id: "u1", kind: "age18", version: TERMS_VERSION });
  seedConsent({ user_id: "u1", kind: "terms", version: TERMS_VERSION });
  seedConsent({ user_id: "u1", kind: "privacy", version: PRIVACY_VERSION });
};

const gate = () => screen.queryByRole("heading", { name: TERMS_COPY.reconsentHeading });

beforeEach(() => {
  resetConsentServer();
  resetConsentStore();
  window.localStorage.clear();
  online = true;
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  replace.mockReset();
  push.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the re-consent gate", () => {
  it("asks an existing account with no consent rows, over the page it opened on", async () => {
    renderGate();
    expect(await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: TERMS_COPY.age })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /I accept the Terms and have read the Privacy Policy/ })).not.toBeChecked();
    // The page underneath is the one that was asked for, still mounted.
    expect(screen.getByRole("heading", { name: "Coach feedback", hidden: true })).toBeInTheDocument();
  });

  it("shows nothing to someone who has accepted the current versions", async () => {
    accepted();
    renderGate();
    await waitFor(() => expect(consentServer.reads).toBe(1));
    expect(gate()).toBeNull();
  });

  it("asks again when a version is bumped past what they accepted", async () => {
    seedConsent({ user_id: "u1", kind: "age18", version: "2026-01-01" });
    seedConsent({ user_id: "u1", kind: "terms", version: "2026-01-01" });
    seedConsent({ user_id: "u1", kind: "privacy", version: PRIVACY_VERSION });
    renderGate();
    expect(await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading })).toBeInTheDocument();
  });

  it("refuses to carry on until both boxes are ticked", async () => {
    const user = userEvent.setup();
    renderGate();
    await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading });
    await user.click(screen.getByRole("checkbox", { name: TERMS_COPY.age }));
    await user.click(screen.getByRole("button", { name: TERMS_COPY.submit }));
    expect(screen.getByRole("alert")).toHaveTextContent(TERMS_COPY.missing);
    expect(consentServer.posts).toEqual([]);
  });

  it("records 18+, terms and privacy as reconsent and leaves them on the page they deep-linked to, state intact", async () => {
    const user = userEvent.setup();
    renderGate();
    await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading });
    // Something half-typed on the page underneath (as when signal returns
    // mid-set). jsdom's dialog is not modal, so the field is still reachable
    // here; in a browser showModal makes it inert until the gate closes.
    await user.type(screen.getByRole("textbox", { name: "Load" }), "142.5");
    await user.click(screen.getByRole("checkbox", { name: TERMS_COPY.age }));
    await user.click(screen.getByRole("checkbox", { name: /I accept the Terms/ }));
    await user.click(screen.getByRole("button", { name: TERMS_COPY.submit }));

    await waitFor(() => expect(gate()).toBeNull());
    expect(consentServer.posts).toHaveLength(1);
    expect(consentServer.posts[0].source).toBe("reconsent");
    expect(consentServer.posts[0].consents.map((c) => c.kind).sort()).toEqual(["age18", "privacy", "terms"]);
    // Nothing navigated: the push-tap route is still the route.
    expect(replace).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Load" })).toHaveValue("142.5");
  });

  it("never asks while offline, and does not even try to read", async () => {
    online = false;
    renderGate();
    await act(async () => {});
    expect(gate()).toBeNull();
    expect(consentServer.reads).toBe(0);
  });

  it("asks once the phone is back online", async () => {
    online = false;
    renderGate();
    await act(async () => {});
    expect(gate()).toBeNull();
    setOnline(true);
    expect(await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading })).toBeInTheDocument();
  });

  it("steps aside the moment the phone goes offline, so a set can still be logged", async () => {
    renderGate();
    await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading });
    setOnline(false);
    expect(gate()).toBeNull();
    expect(screen.getByRole("textbox", { name: "Load" })).toBeInTheDocument();
  });

  it("fails open when the rows cannot be read, as before v28 is applied", async () => {
    consentServer.readFails = true;
    renderGate();
    await waitFor(() => expect(consentServer.reads).toBe(1));
    expect(gate()).toBeNull();
  });

  it("keeps them on the screen with a plain message when the save fails", async () => {
    const user = userEvent.setup();
    renderGate();
    await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading });
    consentServer.reachable = false;
    await user.click(screen.getByRole("checkbox", { name: TERMS_COPY.age }));
    await user.click(screen.getByRole("checkbox", { name: /I accept the Terms/ }));
    await user.click(screen.getByRole("button", { name: TERMS_COPY.submit }));
    expect(await screen.findByRole("alert")).toHaveTextContent(TERMS_COPY.failed);
    expect(gate()).not.toBeNull();
  });

  it("links the Terms and the Privacy Policy without leaving the screen behind", async () => {
    renderGate();
    await screen.findByRole("heading", { name: TERMS_COPY.reconsentHeading });
    expect(screen.getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms");
    expect(screen.getByRole("link", { name: "Privacy Policy" })).toHaveAttribute("href", "/privacy");
    expect(screen.getByRole("link", { name: "Terms" })).toHaveAttribute("target", "_blank");
  });
});


describe("the gate and health data stored before the consent existed (B1)", () => {
  it("asks the server once to take it out of the coach's view when the account does not hold the health consent", async () => {
    accepted();
    consentServer.syncScript = [{ direction: "withhold", complete: true }];
    const { rerender } = renderGate();
    await waitFor(() => expect(consentServer.syncCalls).toBe(1));
    rerender(
      <>
        <DeepLinkedPage />
        <ConsentGate userId="u1" />
      </>,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(consentServer.syncCalls).toBe(1);
  });

  it("does not ask for an account that holds it", async () => {
    accepted();
    seedConsent({ user_id: "u1", kind: "health", version: HEALTH_CONSENT_VERSION });
    renderGate();
    await waitFor(() => expect(consentServer.reads).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(consentServer.syncCalls).toBe(0);
  });

  it("does not ask while offline", async () => {
    accepted();
    online = false;
    renderGate();
    await new Promise((r) => setTimeout(r, 20));
    expect(consentServer.syncCalls).toBe(0);
  });
});

describe("the gate finishes what a withdrawal or a re-grant left undone (B1)", () => {
  const holdsHealth = () => seedConsent({ user_id: "u1", kind: "health", version: HEALTH_CONSENT_VERSION });

  it("asks the server to finish a restore that did not complete, when the consent is held and the device remembers it", async () => {
    accepted();
    holdsHealth();
    window.localStorage.setItem("snb-health-sync-pending:u1", "1");
    consentServer.syncScript = [{ direction: "restore", complete: true }];
    renderGate();
    await waitFor(() => expect(consentServer.syncCalls).toBe(1));
    await waitFor(() => expect(window.localStorage.getItem("snb-health-sync-pending:u1")).toBeNull());
  });

  it("asks when the consent is held and something is still held back, though the device remembers nothing", async () => {
    accepted();
    holdsHealth();
    consentServer.holds = 1;
    consentServer.syncScript = [{ direction: "restore", complete: true }];
    renderGate();
    await waitFor(() => expect(consentServer.syncCalls).toBe(1));
  });

  it("asks nothing for an account that holds the consent and has nothing held back", async () => {
    accepted();
    holdsHealth();
    renderGate();
    await waitFor(() => expect(consentServer.reads).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 30));
    expect(consentServer.syncCalls).toBe(0);
  });

  it("writes the notes parked on this device, once, when the consent is held", async () => {
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    accepted();
    holdsHealth();
    const { parkNote } = await import("@/lib/legal/health-parking");
    parkNote("u1", { tableId: "sets", rowId: "s1", notes: "Typed offline" });
    consentServer.rowStore["sets/s1"] = { notes: null };
    renderGate();
    await waitFor(() => expect(consentServer.rowWrites).toEqual([{ op: "update", tableId: "sets", data: { notes: "Typed offline" } }]));
    vi.unstubAllEnvs();
  });

  it("keeps trying on the next load when the sync did not finish this time", async () => {
    accepted();
    consentServer.syncScript = [{ direction: "withhold", complete: false }];
    renderGate();
    await waitFor(() => expect(window.localStorage.getItem("snb-health-sync-pending:u1")).toBe("1"));
  });
});
