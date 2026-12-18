import { describe, expect, it } from "vitest";
import {
  DEFAULT_BASIS,
  LOADABLE_INCREMENT_KG,
  formatPrescription,
  parsePrescription,
  readPrescription,
  resolveExercise,
  resolvePrescription,
  sessionMaxFrom,
  roundToLoadable,
  toPrefillPrescription,
  type PrescriptionSpec,
} from "./prescription";

const parse = (text: string) => parsePrescription(text);

describe("an empty cell", () => {
  it("is the absence of a prescription, not a prescription of nothing", () => {
    expect(parse("")).toBeNull();
    expect(parse("   ")).toBeNull();
    expect(readPrescription("")).toBeNull();
  });
});

describe("fixed loads", () => {
  it("reads a bare number as kilos", () => {
    expect(parse("142.5")).toEqual({ kind: "fixed", loadKg: 142.5 });
  });

  /** The blueprint's own grid has a `60 kg` cell. */
  it("accepts a trailing kg, spaced or not", () => {
    expect(parse("60 kg")).toEqual({ kind: "fixed", loadKg: 60 });
    expect(parse("60kg")).toEqual({ kind: "fixed", loadKg: 60 });
    expect(parse("60KG")).toEqual({ kind: "fixed", loadKg: 60 });
  });

  /**
   * Deliberate, and worth stating because it will look like a bug: the grammar
   * requires @ or "rpe" for an RPE, so a coach typing 8 gets 8kg. The editor
   * shows which kind it parsed as, which is what makes this visible rather
   * than silent.
   */
  it("reads a bare 8 as 8kg, not as RPE 8", () => {
    expect(parse("8")).toEqual({ kind: "fixed", loadKg: 8 });
  });

  it("refuses zero and negatives, which fall through to freeform", () => {
    expect(parse("0")).toMatchObject({ kind: "freeform" });
    expect(parse("-20")).toMatchObject({ kind: "freeform" });
  });
});

describe("percentages", () => {
  it("reads a percentage against the training max by default", () => {
    expect(parse("75%")).toEqual({ kind: "percent", percent: 75, basis: "training" });
    expect(DEFAULT_BASIS).toBe("training");
  });

  it("tolerates a space before the sign", () => {
    expect(parse("75 %")).toMatchObject({ kind: "percent", percent: 75 });
  });

  it("takes a fractional percentage", () => {
    expect(parse("72.5%")).toMatchObject({ percent: 72.5 });
  });

  /** The blueprint's grid cell reads "75% of training max". */
  it("reads the basis the blueprint spells out", () => {
    expect(parse("75% of training max")).toMatchObject({ basis: "training" });
    expect(parse("75% of tested")).toMatchObject({ basis: "tested" });
    expect(parse("75% of e1rm")).toMatchObject({ basis: "estimated" });
  });
});

describe("RPE", () => {
  it("reads both spellings the blueprint gives", () => {
    expect(parse("@8")).toEqual({ kind: "rpe", rpe: 8 });
    expect(parse("rpe8")).toEqual({ kind: "rpe", rpe: 8 });
    expect(parse("rpe 8")).toEqual({ kind: "rpe", rpe: 8 });
    expect(parse("RPE8")).toEqual({ kind: "rpe", rpe: 8 });
  });

  it("takes half points, which is how RPE is logged", () => {
    expect(parse("@8.5")).toEqual({ kind: "rpe", rpe: 8.5 });
  });

  /**
   * Out of range is not an error to reject. It falls through to freeform, so
   * "@12" reaches the athlete as the coach's own words rather than as a
   * silently clamped RPE 10.
   */
  it("does not clamp an out-of-range value, it keeps the coach's words", () => {
    expect(parse("@12")).toEqual({ kind: "freeform", text: "@12" });
    // An athlete can log 5 since F10; a coach still cannot prescribe it.
    expect(parse("@5")).toEqual({ kind: "freeform", text: "@5" });
    expect(parse("75% @4")).toEqual({ kind: "freeform", text: "75% @4" });
    expect(parse("@8.25")).toMatchObject({ kind: "freeform" });
  });
});

describe("capped", () => {
  it("is its own kind, not a percentage that mentions an RPE", () => {
    expect(parse("75% @8")).toEqual({
      kind: "capped",
      percent: 75,
      basis: "training",
      rpe: 8,
    });
  });

  it("does not care which order they were typed in", () => {
    expect(parse("@8 75%")).toEqual(parse("75% @8"));
  });

  it("takes the rpe spelling too", () => {
    expect(parse("75% rpe8")).toMatchObject({ kind: "capped", rpe: 8 });
  });

  it("keeps a non-default basis alongside the cap", () => {
    expect(parse("75% of tested @8")).toMatchObject({ basis: "tested", rpe: 8 });
  });
});

describe("freeform, the escape hatch", () => {
  it("keeps anything the grammar does not recognise, exactly as typed", () => {
    expect(parse("work up to a heavy single")).toEqual({
      kind: "freeform",
      text: "work up to a heavy single",
    });
  });

  /**
   * The failure mode worth naming: a typo becomes text rather than a resolved
   * load. Parsing must not reject it -- freeform is the escape hatch -- so the
   * spec carries its kind and the editor shows the coach what it landed as.
   */
  it("catches a mistyped percentage rather than guessing at it", () => {
    expect(parse("75%%")).toMatchObject({ kind: "freeform", text: "75%%" });
  });

  /** Words left over mean the coach said something the grammar dropped. */
  it("does not silently discard an instruction wrapped around a number", () => {
    expect(parse("75% then stretch")).toEqual({ kind: "freeform", text: "75% then stretch" });
    expect(parse("squat 142.5")).toMatchObject({ kind: "freeform" });
  });

  /**
   * The regexes are non-global, so they see only the first percentage and the
   * first RPE. Everything here would be a silent drop -- a coach typing two
   * percentages getting one of them on the bar -- if the whole-cell check were
   * not there. It is the guard that makes the grammar safe to keep loose, so
   * these are pinned rather than left to the happy path.
   */
  it.each([
    "75% 80%",
    "80% 75%",
    "@8 @9",
    "75% @8 @9",
    "75% of tested 75%",
    "3x8 @8",
    "5x5 60kg",
  ])("keeps %s whole instead of parsing the first token and dropping the rest", (text) => {
    expect(parse(text)).toEqual({ kind: "freeform", text });
  });

  /** An RPE spelling embedded in a sentence must not escape the sentence. */
  it.each(["work up to rpe 8", "work up to a heavy single @ 8 sets", "rperformance 8"])(
    "does not find a prescription inside %s",
    (text) => {
      expect(parse(text)).toEqual({ kind: "freeform", text });
    },
  );
});

describe("format and parse are inverses", () => {
  const specs: PrescriptionSpec[] = [
    { kind: "fixed", loadKg: 142.5 },
    { kind: "fixed", loadKg: 60 },
    { kind: "percent", percent: 75, basis: "training" },
    { kind: "percent", percent: 72.5, basis: "tested" },
    { kind: "percent", percent: 80, basis: "estimated" },
    { kind: "rpe", rpe: 8 },
    { kind: "rpe", rpe: 9.5 },
    { kind: "capped", percent: 75, basis: "training", rpe: 8 },
    { kind: "capped", percent: 65, basis: "tested", rpe: 9.5 },
    { kind: "freeform", text: "work up to a heavy single" },
  ];

  /**
   * The invariant that lets Order 19 store either the typed text or the
   * structured fields and derive the other, so that choice can wait for the
   * table it belongs to.
   */
  it.each(specs)("round-trips %j", (spec) => {
    expect(parsePrescription(formatPrescription(spec))).toEqual(spec);
  });

  it("normalises a spelling to its canonical form", () => {
    expect(formatPrescription(parse("rpe 8")!)).toBe("@8");
    expect(formatPrescription(parse("60 kg")!)).toBe("60kg");
    expect(formatPrescription(parse("@8 75%")!)).toBe("75% @8");
  });
});

describe("rounding to something loadable", () => {
  it("lands on a plate pair", () => {
    expect(LOADABLE_INCREMENT_KG).toBe(2.5);
    expect(roundToLoadable(133.225)).toBe(132.5);
    expect(roundToLoadable(142.5)).toBe(142.5);
  });

  /**
   * Down rather than to nearest, deliberately. Prescribing more than the coach
   * asked for is a failed set; prescribing a shade less is a set that was
   * light. Rounding to nearest would also make 100% of a 191.5kg max resolve
   * to 192.5 -- a weight the athlete has never lifted.
   */
  it("never rounds up past what was asked for", () => {
    expect(roundToLoadable(141.4)).toBe(140);
    expect(roundToLoadable(144.9)).toBe(142.5);
    expect(roundToLoadable(191.5)).toBe(190);
  });
});

describe("resolving against a max", () => {
  // No e1RM here: with one, a bare percentage prices from it first (see "a bare
  // percentage: e1RM, then training max, then tested max" below).
  const maxes = { training: 180, tested: 195 };

  it("puts kilos on the bar for a percentage", () => {
    const resolved = resolvePrescription(parse("75%")!, maxes);
    // 75% of 180 = 135, already loadable.
    expect(resolved.loadKg).toBe(135);
    expect(resolved.unresolved).toBe(false);
    expect(resolved.display).toBe("135 kg (75%)");
  });

  it("uses the basis the prescription names", () => {
    expect(resolvePrescription(parse("100% of tested")!, maxes).loadKg).toBe(195);
    // 191.5 is not loadable, and rounding down keeps the prescription at or
    // under the max rather than above a weight never lifted.
    expect(resolvePrescription(parse("100% of e1rm")!, { ...maxes, estimated: 191.5 }).loadKg).toBe(190);
  });

  it("rounds a percentage to a weight that can be loaded", () => {
    // 73% of 182.5 = 133.225
    expect(resolvePrescription(parse("73%")!, { training: 182.5 }).loadKg).toBe(132.5);
  });

  /**
   * The honest failure. Inventing a number here would put a weight on a bar
   * that no coach chose and no data supports, so the athlete sees the
   * percentage and uses their judgement -- and prefill's contract already
   * documents a null load for exactly this case.
   */
  it("resolves to no load when the athlete has no max yet", () => {
    const resolved = resolvePrescription(parse("75%")!, {});
    expect(resolved.loadKg).toBeNull();
    expect(resolved.unresolved).toBe(true);
    expect(resolved.display).toBe("75%");
  });

  it("treats a zero or missing basis as no max rather than as zero kilos", () => {
    expect(resolvePrescription(parse("75%")!, { training: 0 }).loadKg).toBeNull();
    expect(resolvePrescription(parse("75% of tested")!, { training: 180 }).loadKg).toBeNull();
  });

  it("hands an RPE prescription straight to the athlete", () => {
    const resolved = resolvePrescription(parse("@8")!, maxes);
    expect(resolved).toMatchObject({ loadKg: null, rpe: 8, display: "RPE 8", unresolved: false });
  });

  it("carries both the load and the ceiling for a capped one", () => {
    const resolved = resolvePrescription(parse("75% @8")!, maxes);
    expect(resolved.loadKg).toBe(135);
    expect(resolved.rpe).toBe(8);
    expect(resolved.display).toBe("135 kg (75%), stop at RPE 8");
  });

  it("keeps the ceiling even when the percentage cannot resolve", () => {
    // The cap is still a real instruction without a max to resolve against.
    const resolved = resolvePrescription(parse("75% @8")!, {});
    expect(resolved).toMatchObject({ loadKg: null, rpe: 8, unresolved: true });
    expect(resolved.display).toBe("75%, stop at RPE 8");
  });

  it("shows freeform exactly as written", () => {
    expect(resolvePrescription(parse("work up to a heavy single")!, maxes)).toMatchObject({
      loadKg: null,
      display: "work up to a heavy single",
    });
  });

  it("reads raw text end to end", () => {
    expect(readPrescription("75% @8", maxes)).toMatchObject({ loadKg: 135, rpe: 8 });
  });
});

describe("handing off to the logger", () => {
  it("gives prefill a load it can use", () => {
    const resolved = resolvePrescription(parse("75%")!, { training: 180 });
    expect(toPrefillPrescription(resolved, 5)).toEqual({ loadKg: 135, reps: 5 });
  });

  /**
   * prefill's own contract documents this case: the kilo field starts empty
   * and the RPE engine fills it after the first working set.
   */
  it("gives it a null load when there is nothing to resolve against", () => {
    expect(toPrefillPrescription(resolvePrescription(parse("75%")!, {}), 5)).toEqual({
      loadKg: null,
      reps: 5,
    });
    expect(toPrefillPrescription(resolvePrescription(parse("@8")!), 3)).toEqual({
      loadKg: null,
      reps: 3,
    });
  });
});

describe("syncing percentages to today's first set", () => {
  const stored = { training: 180 };
  /** 5 @ RPE 8 with 170 on the bar: reps-to-failure 7, e1RM 204. */
  const firstSet = { loadKg: 170, reps: 5, rpe: 8 };

  it("derives today's working max from the set the athlete just did", () => {
    expect(sessionMaxFrom(firstSet)).toBe(204);
  });

  it("refuses a warm-up, a set with no RPE, or one too far from failure", () => {
    expect(sessionMaxFrom({ ...firstSet, isWarmup: true })).toBeNull();
    expect(sessionMaxFrom({ ...firstSet, rpe: null })).toBeNull();
    expect(sessionMaxFrom({ loadKg: 60, reps: 20, rpe: 8 })).toBeNull();
  });

  /**
   * The point of the whole percentage model. A stored training max is a number
   * from weeks ago; the first working set is a measurement from minutes ago,
   * and it is what the remaining sets should be priced against.
   */
  it("prices the rest of the exercise off the first set, not the stored max", () => {
    const resolved = resolvePrescription(parse("75%")!, { ...stored, session: 204 });
    // 75% of 204 = 153, not 75% of 180 = 135.
    expect(resolved.loadKg).toBe(152.5);
    expect(resolved.basisUsed).toBe("session");
    expect(resolved.synced).toBe(true);
  });

  it("falls back to the stored max before the first set is logged", () => {
    const resolved = resolvePrescription(parse("75%")!, stored);
    expect(resolved.loadKg).toBe(135);
    expect(resolved.basisUsed).toBe("training");
    expect(resolved.synced).toBe(false);
  });

  /** A coach naming a specific stored number gets it. The escape hatch is a word. */
  it("does not autoregulate a basis the coach spelled out", () => {
    const maxes = { training: 180, tested: 195, session: 204 };
    const resolved = resolvePrescription(parse("100% of tested")!, maxes);
    expect(resolved.loadKg).toBe(195);
    expect(resolved.basisUsed).toBe("tested");
    expect(resolved.synced).toBe(false);
  });

  it("resolves a whole exercise from its first set in one go", () => {
    const specs = [
      parse("@8")!,
      parse("75%")!,
      parse("70%")!,
      parse("70%")!,
    ];
    const resolved = resolveExercise(specs, stored, [firstSet]);

    // The top set stays an RPE -- the athlete picks it, and it is what
    // establishes the max the rest are priced off.
    expect(resolved[0]).toMatchObject({ rpe: 8, loadKg: null });
    // 75% and 70% of 204, rounded down to a loadable weight.
    expect(resolved.slice(1).map((r) => r.loadKg)).toEqual([152.5, 142.5, 142.5]);
    expect(resolved.slice(1).every((r) => r.synced)).toBe(true);
  });

  it("opens the session on stored numbers rather than on blanks", () => {
    const resolved = resolveExercise([parse("@8")!, parse("75%")!], stored, []);
    expect(resolved[1].loadKg).toBe(135);
    expect(resolved[1].synced).toBe(false);
  });

  /** A warm-up first must not re-price the working sets off a warm-up. */
  it("ignores a first set that cannot honestly produce a max", () => {
    const resolved = resolveExercise([parse("75%")!], stored, [{ ...firstSet, isWarmup: true }]);
    expect(resolved[0].loadKg).toBe(135);
    expect(resolved[0].synced).toBe(false);
  });

  it("still resolves nothing when there is no max from either source", () => {
    const resolved = resolveExercise([parse("75%")!], {}, [{ ...firstSet, rpe: null }]);
    expect(resolved[0]).toMatchObject({ loadKg: null, unresolved: true, synced: false });
  });
});

describe("more than one RPE set in the same exercise", () => {
  const stored = { training: 180 };
  /** 170 x 5 @ 8 -> 204. Then a heavier working-up set: 180 x 3 @ 8 -> 194.4. */
  const lighter = { loadKg: 170, reps: 5, rpe: 8 };
  const heavier = { loadKg: 185, reps: 3, rpe: 8 };

  /**
   * Anchoring on the first set would price every backoff off a set the athlete
   * has already beaten. The highest estimate is the best evidence of what they
   * are good for today.
   */
  it("works up to the best estimate rather than sticking on the first", () => {
    const best = Math.max(sessionMaxFrom(lighter)!, sessionMaxFrom(heavier)!);
    const resolved = resolveExercise([parse("75%")!], stored, [lighter, heavier]);
    expect(resolved[0].loadKg).toBe(roundToLoadable(0.75 * best));
    expect(resolved[0].synced).toBe(true);
  });

  /**
   * The other direction, and the one that would be a bug: a tired late set
   * must not shrink the backoffs. Dropping the weight because the athlete is
   * fatigued is a second silent autoregulation on top of the RPE cap.
   */
  it("does not let a fatigued later set lower the weights", () => {
    const fatigued = { loadKg: 150, reps: 5, rpe: 9 };
    const onlyFirst = resolveExercise([parse("75%")!], stored, [lighter]);
    const withFatigue = resolveExercise([parse("75%")!], stored, [lighter, fatigued]);
    expect(withFatigue[0].loadKg).toBe(onlyFirst[0].loadKg);
  });

  it("skips sets that cannot produce an estimate and uses the ones that can", () => {
    const resolved = resolveExercise([parse("75%")!], stored, [
      { loadKg: 60, reps: 5, rpe: null },
      { loadKg: 100, reps: 5, rpe: 6, isWarmup: true },
      lighter,
    ]);
    expect(resolved[0].loadKg).toBe(roundToLoadable(0.75 * 204));
    expect(resolved[0].synced).toBe(true);
  });
});

describe("a percentage of another lift (docs/reference-lift.md §2)", () => {
  // The caller hands over the REFERENCE lift's maxes; this only changes words.
  const bench = { name: "Bench Press" };

  it("names the lift on the display and records the basis for the snapshot", () => {
    const resolved = resolvePrescription(parse("70%")!, { training: 150, session: null }, bench);
    expect(resolved).toMatchObject({ loadKg: 105, basisUsed: "training", basisKg: 150, synced: false });
    expect(resolved.display).toBe("105 kg (70% of Bench Press)");
    expect(resolved.record).toBe("105 kg (70% of Bench Press, training 150)");
  });

  it("rounds down to a loadable weight through roundToLoadable, like any percentage", () => {
    // 72.5% of 150 = 108.75.
    expect(roundToLoadable(108.75)).toBe(107.5);
    expect(resolvePrescription(parse("72.5%")!, { training: 150 }, bench).loadKg).toBe(107.5);
  });

  it("names the missing lift when it cannot resolve, and keeps a cap", () => {
    expect(resolvePrescription(parse("70%")!, {}, bench)).toMatchObject({
      loadKg: null,
      unresolved: true,
      display: "70% of Bench Press",
      basisKg: null,
    });
    expect(resolvePrescription(parse("70% @8")!, {}, bench).display).toBe("70% of Bench Press, stop at RPE 8");
    expect(resolvePrescription(parse("70%")!, {}, bench).record).toBeUndefined();
  });

  it("leaves an own-exercise row exactly as it was: no name, no record", () => {
    const resolved = resolvePrescription(parse("70%")!, { training: 150 });
    expect(resolved.display).toBe("105 kg (70%)");
    expect(resolved).not.toHaveProperty("record");
  });
});

/**
 * How a bare percentage ("80%", the default basis) picks the number it is a
 * percentage of, once the athlete's e1RM is allowed to inform it. Highest
 * first: the best-ever e1RM, then the training max, then the tested max. A
 * coach-written weight is never repriced, and a basis the coach WROTE ("of
 * tested", "of e1RM") means exactly that number or nothing.
 */
describe("a bare percentage: e1RM, then training max, then tested max", () => {
  it("is priced from the training max when that is all there is, with no basis note", () => {
    const resolved = resolvePrescription(parse("80%")!, { training: 150 });
    expect(resolved).toMatchObject({ loadKg: 120, basisUsed: "training", basisKg: 150, unresolved: false, synced: false });
    // Byte-identical to what an athlete with only a training max has always read.
    expect(resolved.display).toBe("120 kg (80%)");
    expect(resolved).not.toHaveProperty("record");
  });

  it("is priced from the e1RM when that is all there is, and says so", () => {
    const resolved = resolvePrescription(parse("80%")!, { training: null, tested: null, estimated: 161 });
    // 80% of 161 = 128.8, floored to the 2.5 kg plate step.
    expect(resolved).toMatchObject({ loadKg: 127.5, basisUsed: "estimated", basisKg: 161, unresolved: false, synced: false });
    expect(resolved.display).toBe("127.5 kg (80%, e1RM 161)");
  });

  it("is priced from the tested max when that is all there is, and says so", () => {
    const resolved = resolvePrescription(parse("80%")!, { tested: 160 });
    // 80% of 160 = 128, floored to the 2.5 kg plate step.
    expect(resolved).toMatchObject({ loadKg: 127.5, basisUsed: "tested", basisKg: 160 });
    expect(resolved.display).toBe("127.5 kg (80%, tested 160)");
  });

  it("prefers the e1RM to a coach-set training max when both exist", () => {
    // IMPACT: training 150, e1RM 161.2. Before: 80% of 150 = 120. After: 80% of 161.2 = 128.96, floored to 127.5.
    const resolved = resolvePrescription(parse("80%")!, { training: 150, estimated: 161.2 });
    expect(resolved).toMatchObject({ loadKg: 127.5, basisUsed: "estimated", basisKg: 161.2 });
    expect(resolved.display).toBe("127.5 kg (80%, e1RM 161)");
  });

  it("prefers the e1RM to everything, then the training max to the tested max", () => {
    expect(resolvePrescription(parse("80%")!, { training: 150, tested: 160, estimated: 170 })).toMatchObject({ loadKg: 135, basisUsed: "estimated" });
    expect(resolvePrescription(parse("80%")!, { training: 150, tested: 160 })).toMatchObject({ loadKg: 120, basisUsed: "training" });
  });

  it("moves a line only when the e1RM prices it differently: equal numbers read the same kilos", () => {
    const resolved = resolvePrescription(parse("80%")!, { training: 150, estimated: 150 });
    expect(resolved.loadKg).toBe(120);
  });

  it("keeps a capped prescription's RPE ceiling on whichever number prices it", () => {
    const resolved = resolvePrescription(parse("80% @8")!, { estimated: 161 });
    expect(resolved).toMatchObject({ loadKg: 127.5, rpe: 8, basisUsed: "estimated" });
    expect(resolved.display).toBe("127.5 kg (80%, e1RM 161), stop at RPE 8");
  });

  it("skips a number that is not usable and takes the next one down", () => {
    expect(resolvePrescription(parse("80%")!, { training: 150, estimated: 0 })).toMatchObject({ loadKg: 120, basisUsed: "training" });
    expect(resolvePrescription(parse("80%")!, { training: Number.NaN, tested: 160, estimated: null })).toMatchObject({ loadKg: 127.5, basisUsed: "tested" });
  });

  it("notes a fractional e1RM the way the maxes panel prints it, but prices off the exact number", () => {
    // 75% of 161.37 = 121.03, floored to 120.
    const resolved = resolvePrescription(parse("75%")!, { estimated: 161.37 });
    expect(resolved).toMatchObject({ loadKg: 120, basisKg: 161.37 });
    expect(resolved.display).toBe("120 kg (75%, e1RM 161.5)");
  });

  it("states the basis in the pounds record too, so the stored snapshot is the full line", () => {
    const inLb = resolvePrescription(parse("80%")!, { estimated: 161 }, undefined, "lb");
    // The record is in kilos whatever the athlete reads; the display carries the same note in pounds.
    expect(inLb.record).toMatch(/^\d+(\.\d+)? kg \(80%, e1RM 161\)$/);
    expect(inLb.display).toMatch(/ lb \(80%, e1RM \d+(\.\d+)?\)$/);
    // Kilos need no separate record: display is it.
    expect(resolvePrescription(parse("80%")!, { estimated: 161 }).record).toBeUndefined();
  });

  it("stays a bare percentage, unresolved, when there is no max of any kind", () => {
    for (const maxes of [{}, { training: null, tested: null, estimated: null }, { estimated: 0, training: 0 }]) {
      const resolved = resolvePrescription(parse("80%")!, maxes);
      expect(resolved).toMatchObject({ loadKg: null, unresolved: true, basisUsed: null, basisKg: null, display: "80%" });
    }
    expect(resolvePrescription(parse("80% @8")!, {}).display).toBe("80%, stop at RPE 8");
  });
});

describe("an explicit basis keeps its exact meaning", () => {
  const all = { training: 150, tested: 160, estimated: 170 };

  it("'of tested' and 'of e1RM' price from exactly that number, with no basis note", () => {
    const tested = resolvePrescription(parse("80% of tested")!, all);
    // 80% of 160 = 128 and 80% of 170 = 136, each floored to the 2.5 kg plate step.
    expect(tested).toMatchObject({ loadKg: 127.5, basisUsed: "tested" });
    expect(tested.display).toBe("127.5 kg (80%)");
    expect(resolvePrescription(parse("80% of e1rm")!, all)).toMatchObject({ loadKg: 135, basisUsed: "estimated" });
  });

  it("'of tested' with no tested max stays unresolved, even with a training max and an e1RM", () => {
    for (const maxes of [{ training: 150, estimated: 161 }, { estimated: 161 }, { training: 150 }, {}]) {
      expect(resolvePrescription(parse("80% of tested")!, maxes)).toMatchObject({
        loadKg: null,
        unresolved: true,
        basisUsed: null,
        display: "80%",
      });
    }
  });

  it("'of e1RM' with no e1RM stays unresolved, even with a training and a tested max", () => {
    expect(resolvePrescription(parse("80% of e1rm")!, { training: 150, tested: 160 })).toMatchObject({
      loadKg: null,
      unresolved: true,
      basisUsed: null,
    });
  });

  it("a coach-written weight is never repriced by any max", () => {
    for (const text of ["100", "100kg"]) {
      expect(resolvePrescription(parse(text)!, { ...all, session: 300 })).toMatchObject({ loadKg: 100, basisUsed: null, display: "100 kg" });
    }
    expect(resolvePrescription(parse("pause squat, slow")!, all)).toMatchObject({ loadKg: null, display: "pause squat, slow" });
    expect(resolvePrescription(parse("@8")!, all)).toMatchObject({ loadKg: null, rpe: 8, display: "RPE 8" });
  });
});

describe("session autoregulation with the e1RM order", () => {
  /** 5 @ RPE 8 on 170: e1RM 204. */
  const heavy = { loadKg: 170, reps: 5, rpe: 8 };
  /** 100 x 2 @ RPE 6: estimates 116. */
  const light = { loadKg: 100, reps: 2, rpe: 6 };

  it("opens on the e1RM, unsynced, before any set is logged", () => {
    expect(resolveExercise([parse("80%")!], { training: 150, estimated: 161 }, [])[0]).toMatchObject({
      loadKg: 127.5,
      basisUsed: "estimated",
      synced: false,
    });
  });

  it("lifts the line when today's best beats the number the order resolved, e1RM or not", () => {
    // 80% of 204 = 163.2, floored to 162.5.
    expect(resolveExercise([parse("80%")!], { training: 150, estimated: 161 }, [heavy])[0]).toMatchObject({
      loadKg: 162.5,
      basisUsed: "session",
      synced: true,
    });
    expect(resolveExercise([parse("80%")!], { training: 150 }, [heavy])[0]).toMatchObject({ basisUsed: "session", synced: true });
  });

  it("never lowers it: a session estimate under the resolved number is ignored, whichever number that is", () => {
    // Under the e1RM (161), though over the training max (150): still the e1RM's line.
    const between = { loadKg: 128, reps: 5, rpe: 8 };
    expect(sessionMaxFrom(between)).toBeGreaterThan(150);
    expect(sessionMaxFrom(between)).toBeLessThan(161);
    expect(resolveExercise([parse("80%")!], { training: 150, estimated: 161 }, [between])[0]).toMatchObject({
      loadKg: 127.5,
      basisUsed: "estimated",
      synced: false,
    });
    expect(resolveExercise([parse("80%")!], { estimated: 161 }, [light])[0]).toMatchObject({ loadKg: 127.5, basisUsed: "estimated", synced: false });
    expect(resolveExercise([parse("80%")!], { training: 150 }, [light])[0]).toMatchObject({ loadKg: 120, basisUsed: "training", synced: false });
    expect(resolveExercise([parse("80%")!], { tested: 160 }, [light])[0]).toMatchObject({ loadKg: 127.5, basisUsed: "tested", synced: false });
  });

  it("still prices a line off today's best when the athlete has no max of any kind", () => {
    expect(resolveExercise([parse("80%")!], {}, [light])[0]).toMatchObject({ basisUsed: "session", synced: true });
  });

  it("never lets the session max stand in for an explicit basis", () => {
    expect(resolveExercise([parse("80% of tested")!], { estimated: 161 }, [heavy])[0]).toMatchObject({ loadKg: null, unresolved: true });
    expect(resolveExercise([parse("80% of e1rm")!], { training: 150 }, [heavy])[0]).toMatchObject({ loadKg: null, unresolved: true });
  });
});

describe("a percentage of another lift follows the same order inside the reference lift's maxes", () => {
  const bench = { name: "Bench Press" };

  it("prices from the reference lift's e1RM ahead of its training max, and records the basis", () => {
    // 70% of 160 = 112, floored to 110.
    const resolved = resolvePrescription(parse("70%")!, { training: 150, estimated: 160, session: null }, bench);
    expect(resolved).toMatchObject({ loadKg: 110, basisUsed: "estimated", basisKg: 160, synced: false });
    expect(resolved.display).toBe("110 kg (70% of Bench Press, e1RM 160)");
    expect(resolved.record).toBe("110 kg (70% of Bench Press, e1RM 160)");
  });

  it("stays unresolved, and names the lift, when the reference lift has no max at all", () => {
    expect(resolvePrescription(parse("70%")!, { session: null }, bench)).toMatchObject({
      loadKg: null,
      unresolved: true,
      display: "70% of Bench Press",
    });
  });
});
