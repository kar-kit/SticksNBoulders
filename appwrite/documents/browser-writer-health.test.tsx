import { cleanup } from "@testing-library/react";
import { consentServer, fakeFetch, resetConsentServer, seedConsent } from "@/components/consent/test-kit";
import { PRIVACY_VERSION, TERMS_VERSION } from "@/lib/legal/versions";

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
