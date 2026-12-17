import { SESSION_HOLD_MS, popupHeld, type PopupGateInput } from "./popup-gate";

const NOW = Date.UTC(2026, 11, 16, 9, 0, 0);
const open: PopupGateInput = {
  consentOpen: true,
  noticePending: false,
  trainingStatus: "ready",
  activeStartedAt: null,
  pathname: "/today",
  now: NOW,
};

describe("when the waiting popup holds back", () => {
  it("shows on a quiet screen", () => {
    expect(popupHeld(open)).toBe(false);
  });

  it("holds while video is off: a held clip cannot be sent", () => {
    expect(popupHeld({ ...open, consentOpen: false })).toBe(true);
  });

  it("gives the removal notice its turn first", () => {
    expect(popupHeld({ ...open, noticePending: true })).toBe(true);
  });

  it("holds while the re-consent screen is up or about to be: it goes before everything", () => {
    expect(popupHeld({ ...open, reconsentUp: true })).toBe(true);
    expect(popupHeld({ ...open, reconsentUp: false })).toBe(false);
  });

  it("holds until the training state has loaded, and goes on what it has once it failed", () => {
    expect(popupHeld({ ...open, trainingStatus: "loading" })).toBe(true);
    expect(popupHeld({ ...open, trainingStatus: "failed" })).toBe(false);
  });

  it("holds on the Log screen, including its finished summary", () => {
    expect(popupHeld({ ...open, pathname: "/log" })).toBe(true);
    expect(popupHeld({ ...open, pathname: "/log/anything" })).toBe(true);
    expect(popupHeld({ ...open, pathname: "/logbook" })).toBe(false);
  });

  it("holds while a session is in progress, and not for one forgotten for twelve hours", () => {
    expect(popupHeld({ ...open, activeStartedAt: NOW - 60_000 })).toBe(true);
    expect(popupHeld({ ...open, activeStartedAt: NOW - SESSION_HOLD_MS + 1 })).toBe(true);
    expect(popupHeld({ ...open, activeStartedAt: NOW - SESSION_HOLD_MS })).toBe(false);
  });

  it("holds on the session alone where the route cannot be read", () => {
    expect(popupHeld({ ...open, pathname: null, activeStartedAt: NOW - 1000 })).toBe(true);
    expect(popupHeld({ ...open, pathname: null })).toBe(false);
  });
});
