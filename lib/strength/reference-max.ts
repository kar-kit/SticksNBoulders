/**
 * What a percentage is a percentage OF.
 *
 * The ticket is explicit that this is "a table with effective dates, not a
 * number on the profile", and the reason is the failure it prevents: if a
 * prescription said "80%" and the max was a single mutable field, then every
 * historical block would silently re-price itself the moment an e1RM moved.
 * A block written in August has to still explain itself in October.
 *
 * So entries are append-only and each carries the date it takes effect from.
 * Asking for the current max is asking a question with a date in it, and the
 * answer is the newest entry that has already come into effect.
 *
 * Three kinds, but only two are stored:
 *
 *   tested    an actual max attempt, entered by coach or athlete
 *   training  what Ruairi wants percentages calculated against, which is
 *             routinely not the tested max
 *   estimated rolling e1RM from logged work -- derived from stats_rollups at
 *             read time, never written here
 *
 * That last one is load-bearing. `best_e1rm_kg` already lives in the rollups
 * and there is a rebuild script that regenerates it from raw sets. Storing a
 * second copy here would be a second implementation of the same aggregate, and
 * then the rebuild script stops being the repair path -- it would fix one copy
 * and leave the other wrong.
 *
 * Pure. No client, no network, no clock of its own.
 */

/** The kinds a human enters. Deliberately not three -- see above. */
export const STORED_KINDS = ["tested", "training"] as const;
export type StoredKind = (typeof STORED_KINDS)[number];

/** Every kind a percentage can point at, including the derived one. */
export type MaxKind = StoredKind | "estimated";

/**
 * Where a stored number came from, when it did not come from a coach's test or
 * a logged set. Today one value: the athlete's own word at onboarding, for a
 * lift they have never done in the app.
 *
 * A marker on the row, not a third kind, for two reasons. `kind` is an enum
 * and changing an enum's elements is a manual column change the planner never
 * auto-applies; a new optional column is the smallest additive change. And a
 * marker lets the reader fail safe: `currentMax` drops a self-reported row
 * wherever it is asked for a proven number, so every consumer that predates
 * the marker (percentages, DOTS, the read API) is correct without a line
 * changed in it.
 */
export type MaxSource = "self_reported";

/** A max beyond this is a typo. The one cap, shared by the route and the onboarding form. */
export const MAX_PLAUSIBLE_MAX_KG = 600;

export interface ReferenceMaxEntry {
  id: string;
  exerciseId: string;
  kind: StoredKind;
  valueKg: number;
  /** ISO date-time this entry applies from. */
  effectiveFrom: string;
  recordedBy: string;
  /** Absent for every row a coach or a test wrote. See `MaxSource`. */
  source?: MaxSource;
}

export interface ResolvedMax {
  kind: MaxKind;
  valueKg: number;
  /** ISO date-time the number dates from. */
  asOf: string;
  /** Absent for an estimated max, which nobody entered. */
  entryId?: string;
  /**
   * True only on `ExerciseMaxes.reported`: the athlete's own word, not proven
   * in the app. Nothing that prices a percentage, counts a record or feeds
   * DOTS may read a max carrying it.
   */
  selfReported?: true;
}

/** Whether a row is the athlete's own unproven word. */
export const isSelfReported = (entry: Pick<ReferenceMaxEntry, "source">): boolean =>
  entry.source === "self_reported";

const time = (iso: string) => new Date(iso).getTime();

/** An entry with an unparseable date is skipped rather than sorted randomly. */
function isUsable(entry: ReferenceMaxEntry): boolean {
  return Number.isFinite(time(entry.effectiveFrom)) && Number.isFinite(entry.valueKg);
}

/**
 * The newest entry of one kind that has come into effect by `asOf`.
 *
 * Entries dated in the future are deliberately invisible: a coach may set next
 * block's training max in advance, and it must not change this week's
 * percentages before the block starts.
 *
 * Ties break on the later-created row, which is the correction case -- a coach
 * fixing a typo re-enters the same effective date, and the fix must win.
 * "Later-created" is read from the id, never from list position: rows are
 * written with Appwrite's ID.unique(), whose hex-timestamp prefix sorts in
 * creation order, while the store hands entries over newest-first. Breaking
 * the tie on position let the typo beat its own correction.
 */
export function currentMax(
  entries: readonly ReferenceMaxEntry[],
  kind: StoredKind,
  asOf: Date,
): ResolvedMax | null {
  const ceiling = asOf.getTime();
  const eligible = entries
    // A self-reported row is never a proven number, so it is out here, at the
    // one place every consumer asks. `currentReportedMax` is the way to it.
    .filter((e) => e.kind === kind && !isSelfReported(e) && isUsable(e) && time(e.effectiveFrom) <= ceiling)
    .sort(
      (a, b) =>
        time(a.effectiveFrom) - time(b.effectiveFrom) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );

  const winner = eligible.at(-1);
  if (!winner) return null;
  return {
    kind,
    valueKg: winner.valueKg,
    asOf: winner.effectiveFrom,
    entryId: winner.id,
  };
}

/**
 * The athlete's own unproven word for this lift, newest first, or null.
 *
 * Kept apart from `currentMax` on purpose: it is shown beside the proven
 * numbers with its marker, and never stands in for one.
 */
export function currentReportedMax(entries: readonly ReferenceMaxEntry[], asOf: Date): ResolvedMax | null {
  const ceiling = asOf.getTime();
  const winner = entries
    .filter((e) => e.kind === "tested" && isSelfReported(e) && isUsable(e) && time(e.effectiveFrom) <= ceiling)
    .sort(
      (a, b) =>
        time(a.effectiveFrom) - time(b.effectiveFrom) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    .at(-1);
  if (!winner) return null;
  return { kind: "tested", valueKg: winner.valueKg, asOf: winner.effectiveFrom, entryId: winner.id, selfReported: true };
}

/**
 * The full picture for one exercise: both stored kinds plus the derived one.
 *
 * `estimatedKg` comes from the caller because it lives in stats_rollups, which
 * this module deliberately does not read -- keeping it pure is what makes the
 * date arithmetic exhaustively testable.
 */
export interface ExerciseMaxes {
  tested: ResolvedMax | null;
  training: ResolvedMax | null;
  estimated: ResolvedMax | null;
  /**
   * The athlete's own word, not proven in the app. Not a fourth kind and never
   * a candidate for `preferredMax`, a percentage basis, a record or DOTS.
   */
  reported: ResolvedMax | null;
}

export interface EstimatedInput {
  valueKg: number;
  /** When the set that produced this e1RM was logged. */
  asOf: string;
}

/**
 * One week of one lift off the rollups: the best e1RM that week. The history
 * behind `EstimatedInput` (which is only the best week of all), read for the
 * Home best-lifts graph.
 */
export interface EstimatedWeek {
  exerciseId: string;
  /** The week's Monday, as stored on the rollup (a UTC-midnight label). */
  weekStart: string;
  valueKg: number;
}

export function resolveMaxes(
  entries: readonly ReferenceMaxEntry[],
  asOf: Date,
  estimated?: EstimatedInput | null,
): ExerciseMaxes {
  return {
    tested: currentMax(entries, "tested", asOf),
    training: currentMax(entries, "training", asOf),
    estimated:
      estimated && Number.isFinite(estimated.valueKg)
        ? { kind: "estimated", valueKg: estimated.valueKg, asOf: estimated.asOf }
        : null,
    reported: currentReportedMax(entries, asOf),
  };
}

/**
 * Which number a percentage should actually use when nothing says otherwise.
 *
 * Training max first, because that is the whole point of having one: Ruairi
 * sets it precisely so percentages stop tracking a tested single. Tested next,
 * then the estimate, which is the weakest because the athlete never agreed
 * to it -- it is inferred from their work.
 *
 * Order 18 lets a prescription name a kind explicitly. This is only the
 * fallback for one that does not.
 */
export function preferredMax(maxes: ExerciseMaxes): ResolvedMax | null {
  return maxes.training ?? maxes.tested ?? maxes.estimated ?? null;
}

/**
 * Which stored number a bare percentage ("80%", the default basis) is a
 * percentage OF, highest first. This is load PRICING only (Joey, 18 Dec 2026):
 *
 *   estimated  the best e1RM on record, off the rollups. Measured from the
 *              athlete's own logged sets, and a deload never lowers it.
 *   training   what a coach set for percentages to be calculated against.
 *   tested     a max attempt entered by coach or athlete.
 *
 * It is NOT `preferredMax`'s order and does not replace it: the CURRENT MAXES
 * panels and the read API keep showing training, tested, estimated. A basis a
 * coach WRITES on the line ("of tested", "of e1RM") never consults this: it is
 * exactly that number or nothing.
 */
export const PRICING_ORDER: readonly MaxKind[] = ["estimated", "training", "tested"];

/**
 * The number a bare percentage is actually priced from: the first usable of
 * `PRICING_ORDER`. What the maxes panel marks "used for %" and what the read
 * API calls `preferred`, so neither points at a different row from the one
 * pricing the load. "Usable" is `chooseBasis`'s own test: a finite number
 * above zero. Not `preferredMax`, which orders a panel.
 */
export function pricingMax(maxes: ExerciseMaxes): ResolvedMax | null {
  for (const kind of PRICING_ORDER) {
    const max = maxes[kind as "tested" | "training" | "estimated"];
    if (max && Number.isFinite(max.valueKg) && max.valueKg > 0) return max;
  }
  return null;
}

/** "tested" / "e1RM" / "training max", as the Athlete View panel labels them. */
export function kindLabel(kind: MaxKind): string {
  if (kind === "estimated") return "e1RM";
  if (kind === "training") return "training max";
  return "tested";
}

/**
 * Whole kilos read faster in a panel, but a 2.5kg jump must not vanish, so
 * halves survive and nothing else does.
 */
export function formatMaxKg(valueKg: number): string {
  const rounded = Math.round(valueKg * 2) / 2;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

/** "12 Aug", as the blueprint's CURRENT MAXES panel dates each row. */
export function maxDateLabel(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}`;
}

/**
 * One panel row: an exercise, the number a percentage would use, and where
 * that number came from.
 *
 * Exercises with no max at all are dropped by the caller rather than shown
 * blank -- an athlete's library runs to dozens of rows and only a handful ever
 * carry a max.
 */
export interface MaxRow {
  exerciseId: string;
  exerciseName: string;
  max: ResolvedMax;
}

export interface MaxRowInput {
  exerciseId: string;
  exerciseName: string;
  estimated?: EstimatedInput | null;
}

/**
 * Builds the panel's rows: every exercise that has a max, in the order the
 * exercise library gave them.
 *
 * Library order, deliberately, rather than sorting by weight. The blueprint's
 * panel reads Squat, Bench, Deadlift -- competition order -- and the seeded
 * library is in that order, so passing it through reproduces the blueprint
 * without this module needing a concept of a competition lift, which no field
 * in the schema carries. Sorting by weight would put most lifters' deadlift
 * first and quietly diverge from the spec.
 *
 * Exercises with no max are dropped rather than shown blank: a library runs to
 * dozens of rows and only a handful ever carry one.
 */
export function buildMaxRows(
  entries: readonly ReferenceMaxEntry[],
  exercises: readonly MaxRowInput[],
  asOf: Date,
): MaxRow[] {
  const rows: MaxRow[] = [];
  for (const exercise of exercises) {
    const mine = entries.filter((e) => e.exerciseId === exercise.exerciseId);
    const max = preferredMax(resolveMaxes(mine, asOf, exercise.estimated));
    if (!max) continue;
    rows.push({ exerciseId: exercise.exerciseId, exerciseName: exercise.exerciseName, max });
  }
  return rows;
}
