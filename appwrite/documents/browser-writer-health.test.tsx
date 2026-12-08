import { cleanup } from "@testing-library/react";
import { consentServer, fakeFetch, resetConsentServer, seedConsent } from "@/components/consent/test-kit";
import { HEALTH_CONSENT_VERSION, PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal/versions";

/**
 * The browser's row writer behind the health-consent gate, through the real
 * `browserWriteDeps`. In appwrite/documents because it calls the row mutators,
 * which the guard allows only here (guard.test.ts).
 */

vi.mock("@/appwrite/browser-client", async () => (await import("@/components/consent/test-kit")).fakeBrowserClient);

beforeEach(() => {
  resetConsentServer();
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  for (const kind of ["age18", "terms", "privacy"] as const) {
    seedConsent({ user_id: "u1", kind, version: kind === "privacy" ? PRIVACY_VERSION : TERMS_VERSION });
  }
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("flag off (production)", () => {
  it("hands the write helper the plain writer: a note and a weigh-in go to Appwrite untouched, and consent is never read", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "");
    const { browserWriteDeps } = await import("@/appwrite/documents/browser-writer");
    const { writer } = browserWriteDeps(() => "id", undefined, "u1");
    await writer.updateRow({ databaseId: "db", tableId: "sets", rowId: "s1", data: { reps: 5, notes: "Knee", video_file_id: "clip1" } });
    await writer.createRow({ databaseId: "db", tableId: "bodyweight_entries", rowId: "u1_20261202", data: { weight_kg: 90 } });
    expect(consentServer.rowWrites).toEqual([
      { op: "update", tableId: "sets", data: { reps: 5, notes: "Knee", video_file_id: "clip1" } },
      { op: "create", tableId: "bodyweight_entries", data: { weight_kg: 90 } },
    ]);
    expect(consentServer.reads).toBe(0);
  });
});

describe("flag on", () => {
  it("puts the write helper's writer behind the same consent: trimmed and refused while it is not held, untouched once it is", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    const { browserWriteDeps } = await import("@/appwrite/documents/browser-writer");
    const { writer } = browserWriteDeps(() => "id", undefined, "u1");
    await writer.updateRow({ databaseId: "db", tableId: "sets", rowId: "s1", data: { reps: 5, notes: "Knee" } });
    expect(consentServer.rowWrites).toEqual([{ op: "update", tableId: "sets", data: { reps: 5 } }]);
    await expect(writer.createRow({ databaseId: "db", tableId: "bodyweight_entries", rowId: "r", data: { weight_kg: 90 } })).rejects.toMatchObject({ code: 400 });
    // Without a user id nothing is gated: the call sites that carry no health data pass none.
    const plain = browserWriteDeps(() => "id").writer;
    await plain.updateRow({ databaseId: "db", tableId: "sets", rowId: "s2", data: { notes: "kept" } });
    expect(consentServer.rowWrites.at(-1)).toEqual({ op: "update", tableId: "sets", data: { notes: "kept" } });
  });
});

describe("a note that arrives after the consent went (B1)", () => {
  // The client caches the consent for a minute; the real flows (`saveConsents`) refresh it, so a grant here does too.
  let forgetConsent = () => {};
  async function load() {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "on");
    window.localStorage.clear();
    const writerModule = await import("@/appwrite/documents/browser-writer");
    const parking = await import("@/lib/legal/health-parking");
    forgetConsent = (await import("@/lib/legal/consent-store")).resetConsentStore;
    return { ...writerModule, ...parking };
  }
  const grant = () => {
    seedConsent({ user_id: "u1", kind: "health", version: HEALTH_CONSENT_VERSION, granted: true });
    forgetConsent();
  };

  it("is kept on the device, not dropped, and the rest of the row is written", async () => {
    const { browserWriteDeps, parkedFor } = await load();
    const { writer } = browserWriteDeps(() => "id", undefined, "u1");
    await writer.updateRow({ databaseId: "db", tableId: "sets", rowId: "s1", data: { reps: 5, notes: "Knee" } });
    expect(consentServer.rowWrites).toEqual([{ op: "update", tableId: "sets", data: { reps: 5 } }]);
    expect(parkedFor("u1")).toMatchObject([{ tableId: "sets", rowId: "s1", notes: "Knee" }]);
  });

  it("is written once the consent is back, and forgotten on the device", async () => {
    const { browserWriteDeps, replayParkedHealth, parkedFor } = await load();
    const { writer } = browserWriteDeps(() => "id", undefined, "u1");
    await writer.updateRow({ databaseId: "db", tableId: "sets", rowId: "s1", data: { notes: "Knee" } });
    consentServer.rowStore["sets/s1"] = { notes: null };
    grant();
    consentServer.rowWrites = [];
    expect(await replayParkedHealth("u1")).toBe(1);
    expect(consentServer.rowWrites).toEqual([{ op: "update", tableId: "sets", data: { notes: "Knee" } }]);
    expect(parkedFor("u1")).toEqual([]);
  });

  it("a sick day's note is parked too (its column is `note`), the call-in is written, and the note replays into `note` (round-2 L1)", async () => {
    const { browserWriteDeps, replayParkedHealth, parkedFor } = await load();
    const { writer } = browserWriteDeps(() => "id", undefined, "u1");
    await writer.updateRow({ databaseId: "db", tableId: "sick_days", rowId: "sd1", data: { ends_on: "2026-12-03", note: "Flu, back Thursday" } });
    expect(consentServer.rowWrites).toEqual([{ op: "update", tableId: "sick_days", data: { ends_on: "2026-12-03" } }]);
    expect(parkedFor("u1")).toMatchObject([{ tableId: "sick_days", rowId: "sd1", notes: "Flu, back Thursday" }]);
    consentServer.rowStore["sick_days/sd1"] = { note: null };
    grant();
    consentServer.rowWrites = [];
    expect(await replayParkedHealth("u1")).toBe(1);
    expect(consentServer.rowWrites).toEqual([{ op: "update", tableId: "sick_days", data: { note: "Flu, back Thursday" } }]);
    expect(parkedFor("u1")).toEqual([]);
  });

  it("is joined to a different note the row has by now, so neither is lost", async () => {
    const { browserWriteDeps, replayParkedHealth } = await load();
    await browserWriteDeps(() => "id", undefined, "u1").writer.updateRow({ databaseId: "db", tableId: "sets", rowId: "s1", data: { notes: "Parked" } });
    consentServer.rowStore["sets/s1"] = { notes: "Written since" };
    grant();
    consentServer.rowWrites = [];
    await replayParkedHealth("u1");
    expect(consentServer.rowWrites[0].data).toEqual({ notes: "Written since\n\nParked" });
  });

  it("is dropped without a write when the row already has it, or the row is gone", async () => {
    const { browserWriteDeps, replayParkedHealth, parkedFor } = await load();
    const { writer } = browserWriteDeps(() => "id", undefined, "u1");
    await writer.updateRow({ databaseId: "db", tableId: "sets", rowId: "s1", data: { notes: "Same" } });
    await writer.updateRow({ databaseId: "db", tableId: "sets", rowId: "gone", data: { notes: "Row deleted" } });
    consentServer.rowStore["sets/s1"] = { notes: "Same" };
    grant();
    consentServer.rowWrites = [];
    expect(await replayParkedHealth("u1")).toBe(0);
    expect(consentServer.rowWrites).toEqual([]);
    expect(parkedFor("u1")).toEqual([]);
  });

  it("waits, still parked, while the consent is not held", async () => {
    const { browserWriteDeps, replayParkedHealth, parkedFor } = await load();
    await browserWriteDeps(() => "id", undefined, "u1").writer.updateRow({ databaseId: "db", tableId: "sets", rowId: "s1", data: { notes: "Knee" } });
    consentServer.rowStore["sets/s1"] = { notes: null };
    consentServer.rowWrites = [];
    expect(await replayParkedHealth("u1")).toBe(0);
    expect(consentServer.rowWrites).toEqual([]);
    expect(parkedFor("u1")).toHaveLength(1);
  });

  it("waits for the next load when the row cannot be read (offline), and loses nothing", async () => {
    const { browserWriteDeps, replayParkedHealth, parkedFor } = await load();
    await browserWriteDeps(() => "id", undefined, "u1").writer.updateRow({ databaseId: "db", tableId: "sets", rowId: "s1", data: { notes: "Knee" } });
    grant();
    consentServer.getRowFails = 500;
    expect(await replayParkedHealth("u1")).toBe(0);
    expect(parkedFor("u1")).toHaveLength(1);
  });

  it("is not in the build with the flag off: it reads nothing and answers 0", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_CONSENT_FLOW", "");
    const { replayParkedHealth } = await import("@/appwrite/documents/browser-writer");
    expect(await replayParkedHealth("u1")).toBe(0);
    expect(consentServer.reads).toBe(0);
  });
});
