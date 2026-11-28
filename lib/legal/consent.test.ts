// @vitest-environment node
import {
  NO_CONSENT,
  changesState,
  healthStatus,
  holds,
  latestPerKind,
  missingRequired,
  needsRequired,
  recordFromRow,
  stateFromRows,
  type ConsentRecord,
} from "./consent";
import { readSubmission } from "@/appwrite/documents/consent-admin";
import { CURRENT_VERSIONS, HEALTH_CONSENT_VERSION, PRIVACY_VERSION, TERMS_VERSION } from "./versions";

let seq = 0;
const rec = (over: Partial<ConsentRecord>): ConsentRecord => ({
  id: `c${++seq}`,
  kind: "terms",
  version: TERMS_VERSION,
  granted: true,
  source: "welcome",
  acceptedAt: "2026-11-28T10:00:00.000Z",
  ...over,
});

const accepted = (at = "2026-11-28T10:00:00.000Z") => [
  rec({ kind: "age18", acceptedAt: at }),
  rec({ kind: "terms", acceptedAt: at }),
  rec({ kind: "privacy", version: PRIVACY_VERSION, acceptedAt: at }),
];

describe("versions", () => {
  it("are ISO dates, and 18+ follows the Terms", () => {
    for (const version of Object.values(CURRENT_VERSIONS)) expect(version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(CURRENT_VERSIONS.age18).toBe(TERMS_VERSION);
  });
});

describe("latest row per kind", () => {
  it("is nothing for an account with no rows, which needs the required screen", () => {
    expect(latestPerKind([])).toEqual(NO_CONSENT);
    expect(missingRequired(NO_CONSENT)).toEqual(["terms", "privacy", "age18"]);
    expect(healthStatus(NO_CONSENT)).toBe("never");
  });

  it("takes the later row whatever order the rows arrive in", () => {
    const grant = rec({ kind: "health", version: HEALTH_CONSENT_VERSION, acceptedAt: "2026-11-28T10:00:00.000Z" });
    const withdraw = rec({ kind: "health", version: HEALTH_CONSENT_VERSION, granted: false, acceptedAt: "2026-11-29T10:00:00.000Z" });
    expect(latestPerKind([grant, withdraw]).health).toBe(withdraw);
    expect(latestPerKind([withdraw, grant]).health).toBe(withdraw);
    expect(healthStatus(latestPerKind([grant, withdraw]))).toBe("withdrawn");
  });

  it("breaks an exact tie by input order, so a caller listing in write order gets the last write", () => {
    const first = rec({ kind: "health", version: HEALTH_CONSENT_VERSION });
    const second = rec({ kind: "health", version: HEALTH_CONSENT_VERSION, granted: false });
    expect(latestPerKind([first, second]).health).toBe(second);
  });

  it("opens the app once terms, privacy and 18+ are held at today's versions", () => {
    const state = latestPerKind(accepted());
    expect(needsRequired(state)).toBe(false);
    expect(holds(state, "terms")).toBe(true);
    expect(holds(state, "health")).toBe(false);
  });

  it("re-asks when the Terms are bumped: terms and 18+, not privacy", () => {
    const state = latestPerKind(accepted());
    const bumped = { ...CURRENT_VERSIONS, terms: "2027-03-01", age18: "2027-03-01" };
    expect(missingRequired(state, bumped)).toEqual(["terms", "age18"]);
  });

  it("re-asks for privacy alone when only the Privacy Policy is bumped", () => {
    const state = latestPerKind(accepted());
    expect(missingRequired(state, { ...CURRENT_VERSIONS, privacy: "2027-03-01" })).toEqual(["privacy"]);
  });

  it("treats a health grant to old wording as outdated, not held", () => {
    const state = latestPerKind([rec({ kind: "health", version: "2026-01-01" })]);
    expect(healthStatus(state)).toBe("outdated");
    expect(holds(state, "health")).toBe(false);
  });

  it("drops malformed rows rather than reading them as consent", () => {
    const rows = [
      { $id: "a", kind: "terms", version: TERMS_VERSION, granted: "yes", source: "welcome", accepted_at: "2026-11-28T10:00:00.000Z" },
      { $id: "b", kind: "marketing", version: TERMS_VERSION, granted: true, source: "welcome", accepted_at: "2026-11-28T10:00:00.000Z" },
      { $id: "c", kind: "terms", version: TERMS_VERSION, granted: true, source: "admin", accepted_at: "2026-11-28T10:00:00.000Z" },
      { $id: "d", kind: "terms", version: TERMS_VERSION, granted: true, source: "welcome", accepted_at: "not a date" },
    ];
    expect(rows.map(recordFromRow)).toEqual([null, null, null, null]);
    expect(stateFromRows(rows)).toEqual(NO_CONSENT);
  });
});

describe("whether a change says anything new", () => {
  const state = latestPerKind([rec({ kind: "health", version: HEALTH_CONSENT_VERSION })]);

  it("is false for a repeated identical grant", () => {
    expect(changesState(state, { kind: "health", version: HEALTH_CONSENT_VERSION, granted: true })).toBe(false);
  });

  it("is true for a withdrawal, a new version, or a kind never recorded", () => {
    expect(changesState(state, { kind: "health", version: HEALTH_CONSENT_VERSION, granted: false })).toBe(true);
    expect(changesState(state, { kind: "health", version: "2027-01-01", granted: true })).toBe(true);
    expect(changesState(state, { kind: "terms", version: TERMS_VERSION, granted: true })).toBe(true);
  });
});

describe("what the route accepts", () => {
  const terms = { kind: "terms", version: TERMS_VERSION, granted: true };
  const age = { kind: "age18", version: TERMS_VERSION, granted: true };

  it("accepts terms with 18+, in either order", () => {
    expect(readSubmission({ source: "welcome", consents: [terms, age] })).toMatchObject({ ok: true });
    expect(readSubmission({ source: "reconsent", consents: [age, terms] })).toMatchObject({ ok: true });
  });

  it("refuses terms with 18+ declined, as much as terms with 18+ missing", () => {
    expect(readSubmission({ source: "welcome", consents: [terms] })).toEqual({ ok: false, reason: "age-required" });
    expect(readSubmission({ source: "welcome", consents: [terms, { ...age, granted: false }] })).toEqual({
      ok: false,
      reason: "not-withdrawable",
    });
  });

  it("accepts health on its own, granted or withdrawn: it is never bundled with the Terms", () => {
    for (const granted of [true, false]) {
      expect(
        readSubmission({ source: "settings", consents: [{ kind: "health", version: HEALTH_CONSENT_VERSION, granted }] }),
      ).toMatchObject({ ok: true });
    }
  });
});
