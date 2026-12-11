import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { resetConsentStore } from "@/lib/legal/consent-store";
import { HEALTH_CONSENT_VERSION, PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal/versions";
import { PRIVACY_COPY } from "./copy";
import { HEALTH_DELETE_COPY, HEALTH_SWITCH_COPY } from "@/lib/legal/health-gate-copy";
import PrivacySettings from "./privacy-settings";
import { consentServer, fakeFetch, resetConsentServer, seedConsent } from "./test-kit";

/** Me, Privacy. Store and screen real; network faked. */

vi.mock("@/appwrite/browser-client", async () => (await import("./test-kit")).fakeBrowserClient);

beforeEach(() => {
  resetConsentServer();
  resetConsentStore();
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  seedConsent({ user_id: "u1", kind: "age18", version: TERMS_VERSION });
  seedConsent({ user_id: "u1", kind: "terms", version: TERMS_VERSION });
  seedConsent({ user_id: "u1", kind: "privacy", version: PRIVACY_VERSION });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const healthSwitch = () => screen.findByRole("switch", { name: new RegExp(PRIVACY_COPY.health) });

describe("Me, Privacy", () => {
  it("shows what has been agreed, and health off for someone who skipped it", async () => {
    render(<PrivacySettings userId="u1" />);
    expect(await healthSwitch()).not.toBeChecked();
    expect(screen.getByText(/^Accepted /)).toBeInTheDocument();
    expect(screen.getByText("Confirmed")).toBeInTheDocument();
  });

  it("withdraws health in one tap, as a new settings row, keeping the grant in the history", async () => {
    seedConsent({ user_id: "u1", kind: "health", version: HEALTH_CONSENT_VERSION });
    const user = userEvent.setup();
    render(<PrivacySettings userId="u1" />);
    const toggle = await healthSwitch();
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(consentServer.posts).toEqual([
      { source: "settings", consents: [{ kind: "health", version: HEALTH_CONSENT_VERSION, granted: false }] },
    ]);
    expect(consentServer.rows.filter((r) => r.kind === "health").map((r) => r.granted)).toEqual([true, false]);
  });

  it("still withdraws a health consent that was required at sign-up, in one tap with no confirmation", async () => {
    // Required at /welcome changes how it is given, not how it is taken back.
    seedConsent({ user_id: "u1", kind: "health", version: HEALTH_CONSENT_VERSION });
    const user = userEvent.setup();
    render(<PrivacySettings userId="u1" />);
    const toggle = await healthSwitch();
    await user.click(toggle);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(consentServer.posts).toHaveLength(1);
    expect(consentServer.posts[0].consents).toEqual([{ kind: "health", version: HEALTH_CONSENT_VERSION, granted: false }]);
  });

  it("grants health from settings when it was off", async () => {
    const user = userEvent.setup();
    render(<PrivacySettings userId="u1" />);
    await user.click(await healthSwitch());
    await waitFor(async () => expect(await healthSwitch()).toBeChecked());
    expect(consentServer.posts[0].consents[0]).toMatchObject({ kind: "health", granted: true });
  });

  it("says so when a grant was to older wording, and shows the switch off", async () => {
    seedConsent({ user_id: "u1", kind: "health", version: "2026-01-01" });
    render(<PrivacySettings userId="u1" />);
    expect(await healthSwitch()).not.toBeChecked();
    expect(screen.getByText(PRIVACY_COPY.outdated)).toBeInTheDocument();
  });

  it("keeps the switch where it was and says why when the save fails", async () => {
    const user = userEvent.setup();
    render(<PrivacySettings userId="u1" />);
    const toggle = await healthSwitch();
    consentServer.reachable = false;
    await user.click(toggle);
    expect(await screen.findByRole("alert")).toHaveTextContent(PRIVACY_COPY.failed);
    expect(toggle).not.toBeChecked();
  });

  it("says it could not load rather than showing a switch it cannot vouch for", async () => {
    consentServer.readFails = true;
    render(<PrivacySettings userId="u1" />);
    expect(await screen.findByText(PRIVACY_COPY.unavailable)).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});


describe("Me, Privacy: what the switch does to bodyweight, notes and video (B1)", () => {
  it("says what being off means, in plain words, before anything is tapped", async () => {
    render(<PrivacySettings userId="u1" />);
    await healthSwitch();
    // Never agreed: no withdrawal date, so nothing is said about deleting after 90 days.
    expect(screen.getByText(HEALTH_SWITCH_COPY.offEffectNever)).toBeInTheDocument();
    expect(HEALTH_SWITCH_COPY.offEffectNever).toMatch(/Nothing is deleted/);
    expect(HEALTH_SWITCH_COPY.offEffectNever).not.toMatch(/90 days/);
    expect(screen.queryByText(HEALTH_SWITCH_COPY.offEffect)).not.toBeInTheDocument();
  });

  it("after a withdrawal, says it is held 90 days then deleted", async () => {
    seedConsent({ user_id: "u1", kind: "health", version: HEALTH_CONSENT_VERSION, granted: false });
    render(<PrivacySettings userId="u1" />);
    await healthSwitch();
    expect(screen.getByText(HEALTH_SWITCH_COPY.offEffect)).toBeInTheDocument();
    expect(HEALTH_SWITCH_COPY.offEffect).toMatch(/90 days, then deleted/);
  });

  it("withdrawing: saves, waits for the server's sync, then says the coach can no longer see it", async () => {
    seedConsent({ user_id: "u1", kind: "health", version: HEALTH_CONSENT_VERSION });
    consentServer.syncScript = [{ direction: "withhold", complete: true }];
    const user = userEvent.setup();
    render(<PrivacySettings userId="u1" />);
    await user.click(await healthSwitch());
    expect(await screen.findByText(HEALTH_SWITCH_COPY.doneOff)).toBeInTheDocument();
    expect(consentServer.syncCalls).toBe(0);
  });

  it("keeps asking the server to finish while it says it is not complete", async () => {
    seedConsent({ user_id: "u1", kind: "health", version: HEALTH_CONSENT_VERSION });
    consentServer.syncScript = [
      { direction: "withhold", complete: false },
      { direction: "withhold", complete: false },
      { direction: "withhold", complete: true },
    ];
    const user = userEvent.setup();
    render(<PrivacySettings userId="u1" />);
    await user.click(await healthSwitch());
    expect(await screen.findByText(HEALTH_SWITCH_COPY.doneOff)).toBeInTheDocument();
    expect(consentServer.syncCalls).toBe(2);
  });

  it("says plainly when it could not finish, and the consent stays recorded", async () => {
    seedConsent({ user_id: "u1", kind: "health", version: HEALTH_CONSENT_VERSION });
    consentServer.syncScript = [{ direction: "withhold", complete: false }, "fail"];
    const user = userEvent.setup();
    render(<PrivacySettings userId="u1" />);
    const toggle = await healthSwitch();
    await user.click(toggle);
    expect(await screen.findByText(HEALTH_SWITCH_COPY.incomplete)).toBeInTheDocument();
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(consentServer.rows.filter((r) => r.kind === "health").map((r) => r.granted)).toEqual([true, false]);
  });

  it("granting again says the coach can see it again", async () => {
    consentServer.syncScript = [{ direction: "restore", complete: true }];
    const user = userEvent.setup();
    render(<PrivacySettings userId="u1" />);
    await user.click(await healthSwitch());
    expect(await screen.findByText(HEALTH_SWITCH_COPY.doneOn)).toBeInTheDocument();
    expect(screen.queryByText(HEALTH_SWITCH_COPY.offEffect)).not.toBeInTheDocument();
  });

  it("with a server that sends no sync (before B1) it says done and asks nothing more", async () => {
    consentServer.syncScript = null;
    const user = userEvent.setup();
    render(<PrivacySettings userId="u1" />);
    await user.click(await healthSwitch());
    expect(await screen.findByText(HEALTH_SWITCH_COPY.doneOn)).toBeInTheDocument();
    expect(consentServer.syncCalls).toBe(0);
  });
});

describe("Me, Privacy: delete what's held now (B1)", () => {
  const button = () => screen.findByRole("button", { name: HEALTH_DELETE_COPY.button });

  it("is there while health is off, and not while it is on", async () => {
    render(<PrivacySettings userId="u1" />);
    expect(await button()).toBeInTheDocument();
    cleanup();
    seedConsent({ user_id: "u1", kind: "health", version: HEALTH_CONSENT_VERSION });
    resetConsentStore();
    render(<PrivacySettings userId="u1" />);
    await healthSwitch();
    expect(screen.queryByRole("button", { name: HEALTH_DELETE_COPY.button })).not.toBeInTheDocument();
  });

  it("asks first, says it cannot be undone, and deletes nothing if they back out", async () => {
    const user = userEvent.setup();
    render(<PrivacySettings userId="u1" />);
    await user.click(await button());
    expect(screen.getByText(HEALTH_DELETE_COPY.confirmTitle)).toBeInTheDocument();
    expect(screen.getByText(HEALTH_DELETE_COPY.confirmBody)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: HEALTH_DELETE_COPY.cancel }));
    expect(consentServer.deleteCalls).toBe(0);
    expect(screen.queryByText(HEALTH_DELETE_COPY.confirmTitle)).not.toBeInTheDocument();
  });

  it("deletes on confirm and says so", async () => {
    consentServer.deleteScript = [{ complete: true, removed: true }];
    const user = userEvent.setup();
    render(<PrivacySettings userId="u1" />);
    await user.click(await button());
    await user.click(screen.getByRole("button", { name: HEALTH_DELETE_COPY.confirm }));
    expect(await screen.findByText(HEALTH_DELETE_COPY.done)).toBeInTheDocument();
    expect(consentServer.deleteCalls).toBe(1);
  });

  it("says when nothing was held", async () => {
    consentServer.deleteScript = [{ complete: true, removed: false }];
    const user = userEvent.setup();
    render(<PrivacySettings userId="u1" />);
    await user.click(await button());
    await user.click(screen.getByRole("button", { name: HEALTH_DELETE_COPY.confirm }));
    expect(await screen.findByText(HEALTH_DELETE_COPY.nothing)).toBeInTheDocument();
  });

  it("says plainly when it could not finish", async () => {
    consentServer.deleteScript = ["fail"];
    const user = userEvent.setup();
    render(<PrivacySettings userId="u1" />);
    await user.click(await button());
    await user.click(screen.getByRole("button", { name: HEALTH_DELETE_COPY.confirm }));
    expect(await screen.findByRole("alert")).toHaveTextContent(HEALTH_DELETE_COPY.failed);
  });
});
