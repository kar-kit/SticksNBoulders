import type { PlannedRow } from "@/lib/logging/plan";
import { LOGGED_RPE_VALUES } from "@/lib/logging/set";
import type { Prescription } from "./program";
import { planDay, prescribeNewRows, targetsFor, type LoggedForTarget } from "./session-plan";

/**
 * The easy-set offer on a percentage line, and its seam with the session max.
 * Squat, training max 150, "75%" x 1 for two sets: the coach's number is 112.5.
 */

let seq = 0;
const line = (over: Partial<Prescription> = {}): Prescription => ({
  id: `l${++seq}`,
  programId: "p1",
  weekId: "w1",
  dayId: "d1",
  exerciseId: "squat",
  position: seq,
  setCount: 2,
  reps: 1,
  repMax: null,
  load: "75%",
  loadKind: "percent",
  restSeconds: null,
  notes: null,
  backoff: null,
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...over,
});
const row = (clientSetId: string): PlannedRow => ({
  exerciseId: "squat",
  clientSetId,
  loadKg: null,
  reps: null,
  rpe: null,
  isWarmup: false,
  planned: true,
});
const done = (loadKg: number, reps: number, rpe: number | null, over: Partial<LoggedForTarget> = {}): LoggedForTarget & { rpe: number | null } => ({
  loadKg,
  reps,
  rpe,
  isWarmup: false,
  ...over,
});

const MAXES: { training: number; tested?: number } = { training: 150 };
const plan = (over: Partial<Prescription> = {}) => planDay([line(over)])[0];

/** The row an Add set / reprice builds after `logged`, as the logger prices it. */
const priced = (logged: ReturnType<typeof done>[], offers = true, over: Partial<Prescription> = {}, maxes: typeof MAXES = MAXES) => {
  const exercise = plan(over);
  const targets = targetsFor(exercise, maxes, logged);
  const [next] = prescribeNewRows([], [row("r2")], () => ({ logged, targets }), "kg", new Set(), offers);
  return { next, target: targets[logged.filter((s) => !s.isWarmup).length] };
};

describe("an easy earlier set on a percentage line", () => {
  it("keeps the prescribed load and carries the heavier one as an offer", () => {
    const { next } = priced([done(140, 1, 4)]);
    expect(next.loadKg).toBe(112.5);
    expect(next.offer).toEqual({ loadKg: 117.5, note: "suggested from RPE 4 @ 140" });
    // The row is the coach's number, so it is not marked Suggested.
    expect(next.suggested).toBe(false);
  });

  it("is the last working set that speaks: a warm-up after it changes nothing, a hard set after it silences it", () => {
    expect(priced([done(140, 1, 4), done(60, 5, 3, { isWarmup: true })]).next.offer?.loadKg).toBe(117.5);
    expect(priced([done(140, 1, 4), done(140, 1, 8)]).next.offer).toBeUndefined();
  });

  it("offers nothing after a miss or an unrated set, even with an easy one before it", () => {
    expect(priced([done(140, 1, 4), done(140, 1, 5, { failed: true })]).next.offer).toBeUndefined();
    expect(priced([done(140, 1, 4), done(140, 1, null)]).next.offer).toBeUndefined();
  });

  it("is off unless the caller says the coach lets suggestions through", () => {
    expect(priced([done(140, 1, 4)], false).next.offer).toBeUndefined();
  });

  it("clears a stale offer when the row is priced again without one", () => {
    const exercise = plan();
    const logged = [done(140, 1, 8)];
    const stale: PlannedRow = { ...row("r2"), offer: { loadKg: 117.5, note: "old" } };
    const [next] = prescribeNewRows(
      [stale],
      [stale],
      () => ({ logged, targets: targetsFor(exercise, MAXES, logged) }),
      "kg",
      new Set(["r2"]),
      true,
    );
    expect(next.offer).toBeUndefined();
  });

  it("is only for a percentage on the stored training max", () => {
    const easy = [done(140, 3, 5)];
    // Another basis names a specific stored number the coach chose.
    expect(priced(easy, true, { load: "75% of tested" }, { training: 150, tested: 150 }).next.offer).toBeUndefined();
    // A capped line is an RPE-targeted line, the existing engine's.
    expect(priced(easy, true, { load: "75% @8" }).next.offer).toBeUndefined();
    // A fixed weight is the coach's exact number.
    expect(priced(easy, true, { load: "112.5" }).next.offer).toBeUndefined();
    // And the plain case does offer, so the cases above are not vacuous.
    expect(priced(easy).next.offer).toBeDefined();
  });

  it("does not offer on a backoff row", () => {
    const exercise = plan({ setCount: 1, load: "75%", backoff: "2 x 90%" });
    const logged = [done(140, 1, 4)];
    const targets = targetsFor(exercise, MAXES, logged);
    const [next] = prescribeNewRows([], [row("r2")], () => ({ logged, targets }), "kg", new Set(), true);
    expect(next.offer).toBeUndefined();
  });
});

describe("the offer and the session max never both fire", () => {
  it("splits cleanly: a set the session max cannot lift the line off leaves it on the stored max", () => {
    for (const rpe of LOGGED_RPE_VALUES) {
      const { next, target } = priced([done(160, 3, rpe)]);
      const sessionMax = target.synced;
      const offered = next.offer !== undefined;
      expect(sessionMax && offered).toBe(false);
      // 160 x 3 reads above the stored 150 at any RPE of 6 and up, so the
      // session max takes the line; under 6 it is refused and the offer owns it.
      expect(sessionMax).toBe(rpe >= 6);
      if (rpe < 6) expect(offered).toBe(true);
    }
  });

  it("keeps the offer off once an earlier set has moved the line onto the session max", () => {
    // RPE 8 first (145 x 1 reads 153.5 kg, above the stored 150: the session
    // max reprices the line), then an easy set: the row is synced, so the
    // offer stays out.
    const logged = [done(145, 1, 8), done(140, 3, 4)];
    const { next, target } = priced(logged, true, { setCount: 3 });
    expect(target.synced).toBe(true);
    expect(next.offer).toBeUndefined();
  });

  it("never reprices a line BELOW the stored training max (upward-only, Dec 2026)", () => {
    // Joey's live test: 112.5 x 3 @ RPE 6 estimates 126.6 kg against a stored
    // 150. It used to drag 75% from 112.5 down to 100 (and 100 x 2 @ 6 to 85).
    for (const logged of [done(112.5, 3, 6), done(100, 2, 6), done(60, 3, 5)]) {
      expect(priced([logged]).target).toMatchObject({ loadKg: 112.5, synced: false });
    }
    // Still lifts a line that was priced too low: 140 x 3 @ 6 is 168 kg.
    expect(priced([done(140, 3, 6)]).target).toMatchObject({ loadKg: 125, synced: true });
  });
});
