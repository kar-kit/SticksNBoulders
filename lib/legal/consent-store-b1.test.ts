import { consentServer, fakeFetch, resetConsentServer, seedConsent } from "@/components/consent/test-kit";
import {
  ConsentSaveError,
  deleteHeldHealth,
  finishHealthSync,
  healthSyncRecentlyClean,
  CLEAN_SYNC_TTL_MS,
  heldRowsRemain,
  isHealthSyncPending,
  readMyConsents,
  resetConsentStore,
  saveConsentsWithSync,
} from "./consent-store";
import { parkNote, parkedFor } from "./health-parking";
import { HEALTH_CONSENT_VERSION, PRIVACY_VERSION, TERMS_VERSION } from "./versions";

/** The browser's half of the withdrawal: recovery from a lost answer, retries, and "delete what's held". */

vi.mock("@/appwrite/browser-client", async () => (await import("@/components/consent/test-kit")).fakeBrowserClient);

const withdraw = [{ kind: "health" as const, version: HEALTH_CONSENT_VERSION, granted: false }];

beforeEach(() => {
  resetConsentServer();
  resetConsentStore();
  window.localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  for (const kind of ["age18", "terms", "privacy"] as const) {
    seedConsent({ user_id: "u1", kind, version: kind === "privacy" ? PRIVACY_VERSION : TERMS_VERSION });
  }
  seedConsent({ user_id: "u1", kind: "health", version: HEALTH_CONSENT_VERSION, granted: true });
});
afterEach(() => vi.unstubAllGlobals());

describe("a withdrawal whose answer was lost", () => {
  it("is not reported as 'couldn't save' when the consent row is there: it answers saved, with a sync still to finish", async () => {
    consentServer.dropAnswer = true;
    const result = await saveConsentsWithSync("u1", "settings", withdraw);
    expect(result.state.health?.granted).toBe(false);
    expect(result.sync).toEqual({ direction: "withhold", complete: false });
    expect(isHealthSyncPending("u1")).toBe(true);
  });

  it("is still 'couldn't save' when the row is not there", async () => {
    consentServer.reachable = false;
    await expect(saveConsentsWithSync("u1", "settings", withdraw)).rejects.toBeTruthy();
    expect(isHealthSyncPending("u1")).toBe(false);
  });

  it("is still 'couldn't save' when the server refused with a reason, and nothing is recovered", async () => {
    consentServer.refuse = { status: 409, reason: "stale-version" };
    await expect(saveConsentsWithSync("u1", "settings", withdraw)).rejects.toBeInstanceOf(ConsentSaveError);
    expect(consentServer.rows.filter((r) => r.kind === "health")).toHaveLength(1);
  });

  it("recovers a lost answer to a change that is not health without inventing a sync", async () => {
    consentServer.dropAnswer = true;
    const result = await saveConsentsWithSync("u1", "settings", [{ kind: "age18", version: TERMS_VERSION, granted: true }]).catch((e) => e);
    // age18 was already held, so nothing new was written; the state matches and it is saved.
    expect((result as { sync: unknown }).sync).toBeNull();
  });
});

describe("a sync that did not finish", () => {
  it("is remembered, so the next load tries again, and forgotten once it finishes", async () => {
    consentServer.syncScript = [{ direction: "withhold", complete: false }];
    expect(await finishHealthSync(2, "u1")).toBe(false);
    expect(isHealthSyncPending("u1")).toBe(true);
    consentServer.syncScript = [{ direction: "withhold", complete: true }];
    expect(await finishHealthSync(2, "u1")).toBe(true);
    expect(isHealthSyncPending("u1")).toBe(false);
  });

  it("counts a server that cannot be reached as not finished", async () => {
    consentServer.syncScript = ["fail"];
    expect(await finishHealthSync(3, "u1")).toBe(false);
    expect(isHealthSyncPending("u1")).toBe(true);
  });

  it("without a user id it records nothing, as before", async () => {
    consentServer.syncScript = [{ direction: "withhold", complete: false }];
    await finishHealthSync(1);
    expect(window.localStorage.length).toBe(0);
  });
});

describe("heldRowsRemain", () => {
  it("is true while any hold is there, false when none or when it cannot be read", async () => {
    consentServer.holds = 2;
    expect(await heldRowsRemain("u1")).toBe(true);
    consentServer.holds = 0;
    expect(await heldRowsRemain("u1")).toBe(false);
    consentServer.holds = 2;
    consentServer.reachable = false;
    expect(await heldRowsRemain("u1")).toBe(false);
  });
});

describe("deleteHeldHealth", () => {
  beforeEach(async () => {
    await saveConsentsWithSync("u1", "settings", withdraw);
  });

  it("calls again until the server says it is finished, and says whether anything went", async () => {
    consentServer.deleteScript = [{ complete: false, removed: true }, { complete: true, removed: false }];
    expect(await deleteHeldHealth("u1")).toBe("deleted");
    expect(consentServer.deleteCalls).toBe(2);
  });

  it("says nothing was held when nothing was", async () => {
    consentServer.deleteScript = [{ complete: true, removed: false }];
    expect(await deleteHeldHealth("u1")).toBe("nothing");
  });

  it("forgets the notes parked on this device when it finishes, and keeps them when it does not", async () => {
    parkNote("u1", { tableId: "sets", rowId: "s1", notes: "Knee" });
    consentServer.deleteScript = [{ complete: false, removed: true }];
    expect(await deleteHeldHealth("u1", 3)).toBe("incomplete");
    expect(parkedFor("u1")).toHaveLength(1);
    consentServer.deleteScript = [{ complete: true, removed: true }];
    await deleteHeldHealth("u1");
    expect(parkedFor("u1")).toEqual([]);
  });

  it("answers consent-held when the server says the consent is held, and deletes nothing", async () => {
    consentServer.deleteScript = ["held"];
    expect(await deleteHeldHealth("u1")).toBe("consent-held");
  });

  it("throws on a server error, so the screen can say it could not finish", async () => {
    consentServer.deleteScript = ["fail"];
    await expect(deleteHeldHealth("u1")).rejects.toThrow();
  });

  it("throws when offline", async () => {
    consentServer.reachable = false;
    await expect(deleteHeldHealth("u1")).rejects.toThrow();
  });
});

describe("readMyConsents still reads a lost-answer state fresh", () => {
  it("reads the row the server wrote", async () => {
    consentServer.dropAnswer = true;
    await saveConsentsWithSync("u1", "settings", withdraw);
    expect((await readMyConsents("u1", { fresh: true })).health?.granted).toBe(false);
  });
});


describe("a no-op athlete is not scanned on every load", () => {
  it("a complete sync for a consent state is remembered for a day, and only for that state", async () => {
    consentServer.syncScript = [{ direction: "withhold", complete: true }];
    expect(healthSyncRecentlyClean("u1", "row-1")).toBe(false);
    expect(await finishHealthSync(2, "u1", "row-1")).toBe(true);
    expect(healthSyncRecentlyClean("u1", "row-1")).toBe(true);
    // A new consent row (a different signature) is never skipped.
    expect(healthSyncRecentlyClean("u1", "row-2")).toBe(false);
    // Nor is one after the day is up.
    expect(healthSyncRecentlyClean("u1", "row-1", Date.now() + CLEAN_SYNC_TTL_MS + 1000)).toBe(false);
  });

  it("an incomplete sync, or one run without a signature (a change the person just made), is not remembered", async () => {
    consentServer.syncScript = [{ direction: "withhold", complete: false }];
    await finishHealthSync(1, "u1", "row-1");
    expect(healthSyncRecentlyClean("u1", "row-1")).toBe(false);
    consentServer.syncScript = [{ direction: "withhold", complete: true }];
    await finishHealthSync(1, "u1");
    expect(healthSyncRecentlyClean("u1", "row-1")).toBe(false);
  });
});
