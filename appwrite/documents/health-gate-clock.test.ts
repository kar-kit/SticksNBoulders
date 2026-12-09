import { HealthWorld } from "./health-test-kit";
import { enforceFile, enforceRow, consentStanding, CLOCK_SKEW_MS } from "./health-gate-fn";
import { videoPermissions } from "./policy";

/**
 * Round-4 N5: `removable` compares a judged row with the withdrawal consent
 * row's own `$createdAt` (Appwrite's clock, like the row being judged), not
 * the app-stamped `accepted_at`. Ported from the round-3 review's margin tests;
 * the skew cases are the reviewer's, with the app host's clock wrong by more
 * than the margin.
 */

const A = "athlete_a";
const C = "coach_a";
const min = (n: number) => n * 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const W = Date.UTC(2026, 11, 5, 12, 0, 0); // the withdrawal, on Appwrite's clock

async function createdAt(w: HealthWorld, at: number) {
  const row = w.addWeighIn(`2026${String(at)}`, 80);
  row.$createdAt = iso(at);
  return enforceRow(w.port, "bodyweight_entries", row, "create");
}
/** Withdrawn at W on Appwrite's clock; the app host stamped `accepted_at` `skewMs` away from it. */
function withdrawnWithSkew(skewMs: number) {
  const w = new HealthWorld(A, C);
  w.consentAt("health", true, iso(W - 86_400_000 + skewMs), iso(W - 86_400_000));
  w.consentAt("health", false, iso(W + skewMs), iso(W));
  return w;
}

describe("the margin, on Appwrite's own stamp", () => {
  it("created 4 min after the withdrawal: withheld, kept, invisible to the coach", async () => {
    const w = withdrawnWithSkew(0);
    expect((await createdAt(w, W + min(4))).action).toBe("withhold-row");
    expect(w.coachSees("bodyweight_entries")).toEqual([]);
    expect(w.tables.bodyweight_entries.length).toBe(1);
  });
  it("6 min after: removed; 4 min before: withheld", async () => {
    expect((await createdAt(withdrawnWithSkew(0), W + min(6))).action).toBe("remove-row");
    expect((await createdAt(withdrawnWithSkew(0), W - min(4))).action).toBe("withhold-row");
  });
  it("the boundary is exact: the margin after the withdrawal removes, a millisecond less withholds", async () => {
    const w = withdrawnWithSkew(0);
    expect((await consentStanding(w.port, A, iso(W + CLOCK_SKEW_MS))).removable).toBe(true);
    expect((await consentStanding(w.port, A, iso(W + CLOCK_SKEW_MS - 1))).removable).toBe(false);
  });
});

describe("two clocks that disagree by more than the margin (the app host's, and Appwrite's)", () => {
  it("app host 10 min SLOW: a lawful row made 5 min before the real withdrawal is withheld, not deleted", async () => {
    const w = withdrawnWithSkew(-min(10));
    expect((await createdAt(w, W - min(5))).action).toBe("withhold-row");
    expect(w.tables.bodyweight_entries.length).toBe(1);
  });
  it("app host 10 min AHEAD: a row made 6 min after the real withdrawal is still removed", async () => {
    const w = withdrawnWithSkew(min(10));
    expect((await createdAt(w, W + min(6))).action).toBe("remove-row");
  });
  it("app host 3 hours slow or fast: the result is the same, because accepted_at no longer decides it", async () => {
    for (const skew of [-3 * 3_600_000, 3 * 3_600_000]) {
      expect((await createdAt(withdrawnWithSkew(skew), W - min(5))).action).toBe("withhold-row");
      expect((await createdAt(withdrawnWithSkew(skew), W + min(6))).action).toBe("remove-row");
    }
  });
  it("a clip is judged the same way", async () => {
    const w = withdrawnWithSkew(-min(10));
    w.addClip("c1", false);
    const early = await enforceFile(w.port, "set_videos", { $id: "c1", $permissions: videoPermissions({ athleteId: A }), $createdAt: iso(W - min(5)) });
    expect(early.action).toBe("withhold-file");
    w.addClip("c2", false);
    const late = await enforceFile(w.port, "set_videos", { $id: "c2", $permissions: videoPermissions({ athleteId: A }), $createdAt: iso(W + min(6)) });
    expect(late.action).toBe("remove-file");
  });
  it("a grant after the withdrawal counts from its own $createdAt too", async () => {
    const w = new HealthWorld(A, C);
    const G = W + 3 * 3_600_000;
    w.consentAt("health", true, iso(W - 86_400_000), iso(W - 86_400_000));
    w.consentAt("health", false, iso(W - min(30)), iso(W)); // app host 30 min slow
    w.consentAt("health", true, iso(G - min(30)), iso(G));
    w.consentAt("health", false, iso(G + 86_400_000 - min(30)), iso(G + 86_400_000));
    // created inside the first withdrawal, long before the second: removed
    expect((await createdAt(w, W + min(60))).action).toBe("remove-row");
    // created 4 min before the re-grant on Appwrite's clock: inside the margin, withheld
    expect((await createdAt(w, G - min(4))).action).toBe("withhold-row");
  });
});

describe("rows with no $createdAt of their own", () => {
  it("fall back to accepted_at, as before (an older fixture, or a port that does not return it)", async () => {
    const w = new HealthWorld(A, C);
    w.consentAt("health", true, iso(W - 86_400_000));
    w.consentAt("health", false, iso(W));
    expect((await createdAt(w, W + min(6))).action).toBe("remove-row");
    expect((await createdAt(w, W + min(4))).action).toBe("withhold-row");
  });
  it("an unparsable $createdAt on the judged row is withheld, never removed", async () => {
    const w = withdrawnWithSkew(0);
    const row = w.addWeighIn("20261206", 80);
    delete (row as Record<string, unknown>).$createdAt;
    expect((await enforceRow(w.port, "bodyweight_entries", row, "create")).action).toBe("withhold-row");
  });
});
