import { resolvePrefill, type Suggestion } from "./prefill";
import type { PrescribableRpe, RpeValue } from "./set";
import type { UnitPreference } from "@/lib/units";
import { isCardioSet, type CardioValues } from "./cardio";

/**
 * The rows an athlete has not logged yet.
 *
 * Until this existed the logger held exactly one unconfirmed row for the whole
 * session, so there was no way to write down the next set -- the programmed
 * 3 x 5, or a back-off at 90% -- before confirming the current one. Now each
 * exercise holds an ordered list of planned rows. The first is the one the
 * confirm square logs; the rest wait behind it, editable, in the order they
 * will be done.
 *
 * Pure, so the rules (what a new row is prefilled with, what happens after a
 * confirm, how rows are numbered) are tests rather than behaviour that only
 * shows up mid-session.
 */

/**
 * The percentage a set's line prescribed, for the small label under the set
 * number. Information only: the load it priced is on the row already.
 *
 * `basis` is what the percentage is OF, in words a screen reader can say:
 * "training max", "tested max", "e1RM", or the reference lift's name for a row
 * priced off another lift ("Bench Press"). It is the PRESCRIBED percentage,
 * whatever the session max has since repriced the load to.
 */
export interface PrescribedPercent {
  percent: number;
  basis: string;
  /**
   * What the load was ACTUALLY priced off, when that is not `basis`: "today's
   * best" for a line whose session max took over from the stored training max.
   * Only what a screen reader says; `basis` stays the prescribed one, which is
   * what the line's note compares against.
   */
  pricedOff?: string;
}

/** "60 percent of training max": the label's accessible name. */
export function spokenPercent(label: PrescribedPercent): string {
  return `${label.percent} percent of ${label.pricedOff ?? label.basis}`;
}

/**
 * The RPE a tick logs for a row not logged yet.
 *
 * What the athlete picked, when they picked one. Otherwise, for a row whose
 * line prescribed an RPE (`targetRpe`: a capped or RPE line, never a backoff),
 * the prescribed one: the dashed target becomes the set's RPE, so the logged
 * row shows it solid and nothing "randomly disappears" (Joey, 13 Dec 2026).
 *
 * That is an ASSUMPTION, not a judgement: the athlete ticked without rating
 * the set. It is stored as an ordinary `rpe` and feeds what an RPE feeds
 * (e1RM, the session max, the next-set suggestion). Not for "Not sure"
 * (`rpeAnswered`: an explicit answer, logged as null), a warm-up, a failed
 * set, or a row with no prescribed RPE. Cardio rows never come here.
 */
export function rpeToLog(row: Pick<PlannedRow, "rpe" | "rpeAnswered" | "isWarmup" | "failed" | "targetRpe">): RpeValue | null {
  if (row.rpe !== null) return row.rpe;
  if (row.rpeAnswered || row.isWarmup || row.failed || row.targetRpe === undefined) return null;
  return row.targetRpe;
}

/**
 * A row not logged yet. On a cardio exercise (F23) it is typed into
 * `durationSeconds` and `level` and its load and reps stay null; which cells
 * a row shows is the exercise's kind, read by the screen, not anything here.
 */
export interface PlannedRow extends CardioValues {
  exerciseId: string;
  /** Generated when the row appears, reused as the Appwrite row id on confirm. */
  clientSetId: string;
  loadKg: number | null;
  reps: number | null;
  rpe: RpeValue | null;
  isWarmup: boolean;
  /**
   * The athlete flipped the Failed switch for this row (F19): it will be
   * logged as missed, with the reps typed as the ones completed. Absent is
   * false; a new row never starts failed.
   */
  failed?: boolean;
  /**
   * The athlete asked for this row with Add set, or it sits behind one they
   * did. Planned rows survive moving to another exercise; the automatic row
   * that tapping an exercise's name opens does not, which keeps a trail of
   * untouched rows off every exercise.
   */
  planned: boolean;
  /**
   * The prescription line this row answers and its target in words, when the
   * session was started from a prescribed day (Order 22). Stamped once when
   * the row appears; see `prescribeNewRows` in lib/programming/session-plan.
   */
  prescriptionId?: string;
  prescribed?: string;
  /**
   * The coach asked for a clip of the set this row will be (Order 30). The
   * row wears a camera badge before it is logged. A nudge, never a gate:
   * it does not stop the confirm.
   */
  videoRequired?: boolean;
  /**
   * The RPE the coach prescribed for the set this row will be, shown in the
   * RPE cell as a dashed TARGET and never as a value: `rpe` stays null until
   * the athlete picks one on the sheet, so a set ticked without touching the
   * cell logs no RPE and the suggestion engine never hears a number the
   * athlete did not choose. Stamped with `prescriptionId`; absent on a row
   * whose line has no RPE target.
   */
  targetRpe?: PrescribableRpe;
  /** The percentage the row's line prescribed, for the label under the set number. Stamped with `targetRpe`. */
  prescribedPercent?: PrescribedPercent;
  /**
   * The athlete answered the RPE sheet for this row, "Not sure" included. A
   * tick then logs what they said (`rpe`, null for "Not sure") and never
   * falls back to the plan's number (`rpeToLog`).
   */
  rpeAnswered?: boolean;
  /**
   * Why the load is what it is, when the athlete did not type it: "suggested
   * from RPE 7 @ 170". Only ever set by a suggestion the coach's switch let
   * through (Order 28), and cleared the moment the athlete edits the load.
   */
  note?: string | null;
  /**
   * The load is the app's suggestion and the athlete has not touched it. The
   * row shows a "Suggested" marker for as long as this holds. Separate from
   * `note`, which also carries a backoff's provenance and is not a suggestion.
   * Cleared the moment the athlete edits the load.
   */
  suggested?: boolean;
  /**
   * A heavier load offered beside the coach's own number on a percentage line,
   * from an easy set (RPE under 6) earlier in the session. The row keeps the
   * prescribed load; the athlete taps the chip to take the offer, which then
   * becomes an ordinary suggested load (`suggested`, `note`). Dropped when
   * the load is edited by hand. See lib/strength/easy-set-offer.ts.
   */
  offer?: { loadKg: number; note: string };
  /**
   * The row's load was moved off the coach's number by the plan-relative
   * repricing (lib/strength/plan-relative-suggestion.ts), and this is what the
   * coach had: the load, and the label that described it. It is what the row
   * goes back to when the coach flips to held mid-session, or the set that
   * moved it stops being evidence (`withoutCalibration`, `refreshBehind`).
   * Only meaningful while `suggested` holds; stamped by `prescribeNewRows`.
   */
  calibrated?: { planKg: number; percent?: PrescribedPercent };
  /**
   * The athlete has changed this row by hand: a number typed, an RPE picked,
   * the warm-up flag flipped. A touched row is theirs and is never priced
   * again; an untouched one laid out up front follows the sets logged ahead
   * of it (`refreshBehind`).
   */
  touched?: boolean;
}

/** The set a new row follows. A cardio one (F23) also says how long and at what level. */
export interface LoggedValues extends CardioValues {
  loadKg: number;
  reps: number;
}

/**
 * A fresh row: a suggestion when one was let through (rule 2 of the prefill
 * order), otherwise a repeat of the set before it (rule 3).
 *
 * The suggestion arrives already gated -- see suggestion-gate.ts. This never
 * decides whether the athlete may see one; it only ranks what it is given.
 */
export function rowAfter(
  exerciseId: string,
  previous: ({ loadKg: number | null; reps: number | null } & CardioValues) | null,
  newId: () => string,
  planned = false,
  suggestion: Suggestion | null = null,
  unit: UnitPreference = "kg",
): PlannedRow {
  // F23: after a cardio set, the next row repeats its duration and level --
  // three rounds of five minutes is one tap each -- and never its stored
  // 0 x 0, which is not a load or a rep count. No suggestion: nothing prices
  // a cardio row.
  if (previous && isCardioSet(previous)) {
    return {
      exerciseId,
      clientSetId: newId(),
      loadKg: null,
      reps: null,
      rpe: null,
      isWarmup: false,
      planned,
      durationSeconds: previous.durationSeconds ?? null,
      level: previous.level ?? null,
    };
  }
  const prefill = resolvePrefill({
    unit,
    suggestion,
    previousSetThisSession:
      previous && previous.loadKg !== null && previous.reps !== null
        ? { loadKg: previous.loadKg, reps: previous.reps }
        : null,
  });
  return {
    exerciseId,
    clientSetId: newId(),
    loadKg: prefill.loadKg,
    reps: prefill.reps,
    // RPE is how that set felt, and the warm-up flag hides work from every
    // total when it sticks -- neither is ever carried into a new row.
    rpe: null,
    isWarmup: false,
    planned,
    ...(prefill.source === "suggested" ? { note: prefill.note, suggested: true } : {}),
  };
}

export const rowsOf = (rows: readonly PlannedRow[], exerciseId: string): PlannedRow[] =>
  rows.filter((row) => row.exerciseId === exerciseId);

/** The row the confirm square belongs to. */
export const headOf = (rows: readonly PlannedRow[], exerciseId: string): PlannedRow | null =>
  rows.find((row) => row.exerciseId === exerciseId) ?? null;

/**
 * Adds a row to the end of an exercise's plan.
 *
 * Prefilled from the row above it -- the last planned row if there is one, the
 * last logged set if not -- so the programmed third set of five is one tap, and
 * a back-off is one number changed. Everything already planned for the
 * exercise is marked planned too: the athlete has committed to that sequence,
 * and it should not vanish if they glance at another lift.
 *
 * The suggestion only counts when nothing is planned, so the new row follows
 * the last logged set directly -- that set is what the engine priced it from.
 * Behind a planned row it would be pricing the wrong set, and the row above is
 * the athlete's own numbers, which a suggestion never overwrites.
 */
export function addRow(
  rows: readonly PlannedRow[],
  exerciseId: string,
  lastLogged: LoggedValues | null,
  newId: () => string,
  suggestion: Suggestion | null = null,
  unit: UnitPreference = "kg",
): PlannedRow[] {
  const mine = rowsOf(rows, exerciseId);
  const above = mine.at(-1) ?? lastLogged;
  const marked = rows.map((row) => (row.exerciseId === exerciseId ? { ...row, planned: true } : row));
  return [...marked, rowAfter(exerciseId, above ?? null, newId, true, mine.length === 0 ? suggestion : null, unit)];
}

/**
 * The plan once a row has been logged.
 *
 * The confirmed row leaves. If the exercise still has rows waiting, the next
 * one becomes the head. If it has none, nothing takes its place: confirming
 * means "done", and a fresh row appearing under every tick read as the app
 * adding a set the athlete never asked for. Add set is the one way to get
 * another row, and it carries the prefill and the suggestion this used to.
 */
export function afterConfirm(
  rows: readonly PlannedRow[],
  confirmedId: string,
): { rows: PlannedRow[]; next: PlannedRow | null } {
  const confirmed = rows.find((row) => row.clientSetId === confirmedId);
  const rest = rows.filter((row) => row.clientSetId !== confirmedId);
  if (!confirmed) {
    throw new Error(`afterConfirm: no planned row ${confirmedId}`);
  }
  return { rows: rest, next: headOf(rest, confirmed.exerciseId) };
}

/**
 * After a working set is logged, the rows still waiting behind it on the same
 * exercise that the athlete has not touched start again from that set (rule
 * 3 of the prefill order: repeat the previous set), so the prescription can
 * price them afresh. Returns the rows and the ids to price.
 *
 * This is what makes laying every set out up front behave like Add set did:
 * an RPE line's second set repeats the first set's weight, a backoff gets its
 * weight once its top set exists, a weight priced off today's top set moves
 * with it. Warm-up rows are left blank -- the athlete's ramp is theirs -- and
 * a warm-up logged ahead changes nothing.
 *
 * Neither does a failed set (F19). Repeating it would hand the next row the
 * reps the athlete managed rather than the ones they were after (a missed
 * single repeats as "200 x 0", which cannot even be logged as made), and
 * repricing off it would treat the miss as the set to build on. The rows
 * behind keep what they had; the coach's backoff, which is priced off the
 * line's top set, already leaves a failed set out (`topSetOf`).
 */
export function refreshBehind(
  rows: readonly PlannedRow[],
  logged: { exerciseId: string; loadKg: number; reps: number; isWarmup: boolean; failed?: boolean } & CardioValues,
): { rows: PlannedRow[]; reprice: Set<string> } {
  const reprice = new Set<string>();
  // Nor a cardio set (F23): rows behind it already repeat it (`rowAfter`),
  // and there is no load to reprice them from.
  if (logged.isWarmup || logged.failed || isCardioSet(logged)) {
    // One exception: a row the plan-relative repricing moved off the coach's
    // number because of an earlier set. If that set has just become a miss or a
    // warm-up (an edit), it no longer says anything, and the row goes back to
    // the coach's load through the same pricing; nothing else is touched.
    for (const row of rows) {
      if (row.exerciseId === logged.exerciseId && row.calibrated && row.suggested && !row.touched && !row.isWarmup) {
        reprice.add(row.clientSetId);
      }
    }
    return { rows: [...rows], reprice };
  }
  const next = rows.map((row) => {
    if (row.exerciseId !== logged.exerciseId || row.touched || row.isWarmup) return row;
    reprice.add(row.clientSetId);
    return { ...row, loadKg: logged.loadKg, reps: logged.reps, note: null, suggested: false, offer: undefined };
  });
  return { rows: next, reprice };
}

/**
 * Puts every row the plan-relative repricing moved back on the coach's number:
 * its load, and the percentage label that goes with it. For a coach who flips
 * to held mid-session, where "held shows nothing" has to hold for a row priced
 * a minute earlier as much as for one priced after. A row the athlete has
 * since typed a load into is no longer `suggested` and is left alone.
 */
export function withoutCalibration(rows: readonly PlannedRow[]): PlannedRow[] {
  if (!rows.some((row) => row.calibrated)) return rows as PlannedRow[];
  return rows.map((row) => {
    const { calibrated, ...rest } = row;
    if (!calibrated) return row;
    if (!row.suggested) return rest;
    return {
      ...rest,
      loadKg: calibrated.planKg,
      note: null,
      suggested: false,
      ...(calibrated.percent ? { prescribedPercent: calibrated.percent } : {}),
    };
  });
}

/** Drops a planned row. The athlete changed their mind about a set not yet done. */
export function discardRow(rows: readonly PlannedRow[], clientSetId: string): PlannedRow[] {
  return rows.filter((row) => row.clientSetId !== clientSetId);
}

/**
 * Rows laid out from a shape: blank warm-ups, and working rows repeating the
 * last logged set (the prescription prices them afterwards, see
 * `prescribeNewRows`). All marked planned: they are the coach's sequence,
 * and must not vanish when the athlete glances at another lift.
 *
 * A warm-up row is empty on purpose. The athlete picks their own ramp, and a
 * repeated working weight in a warm-up row is one tap from being logged as a
 * warm-up at working weight.
 */
export function materialiseRows(
  exerciseId: string,
  shape: readonly { isWarmup: boolean }[],
  lastLogged: LoggedValues | null,
  newId: () => string,
): PlannedRow[] {
  return shape.map((slot) =>
    slot.isWarmup
      ? { exerciseId, clientSetId: newId(), loadKg: null, reps: null, rpe: null, isWarmup: true, planned: true }
      : rowAfter(exerciseId, lastLogged, newId, true),
  );
}

/**
 * Moving to another exercise.
 *
 * Automatic rows elsewhere are dropped, exactly as the single draft used to
 * be. Rows the athlete planned stay where they are. The exercise being moved
 * to keeps its plan. With none, a prescribed exercise lays out every set
 * still to do at once (`shape`, from `remainingShape`); anything else -- or a
 * prescription already finished -- gets one fresh row.
 */
export function focusExercise(
  rows: readonly PlannedRow[],
  exerciseId: string,
  lastLogged: LoggedValues | null,
  newId: () => string,
  shape: readonly { isWarmup: boolean }[] = [],
): { rows: PlannedRow[]; head: PlannedRow } {
  const kept = rows.filter((row) => row.exerciseId === exerciseId || row.planned);
  const head = headOf(kept, exerciseId);
  if (head) return { rows: kept, head };
  if (shape.length > 0) {
    const laid = materialiseRows(exerciseId, shape, lastLogged, newId);
    return { rows: [...kept, ...laid], head: laid[0] };
  }
  const fresh = rowAfter(exerciseId, lastLogged, newId);
  return { rows: [...kept, fresh], head: fresh };
}

/**
 * Swapping a block to another variant (Barbell Row to Dumbbell Row).
 *
 * The block's rows not logged yet are replaced by fresh rows of the same
 * shape on the new exercise: same count, same warm-up flags, new ids so the
 * prescription prices them again for the new lift (`prescribeNewRows` only
 * touches rows it has not seen). Numbers typed for the old implement do not
 * carry: working rows repeat the new exercise's last set this session, or
 * start empty. Logged sets are not touched -- they stay what was lifted.
 *
 * `from` is every exercise id the block's rows might be on (the block's
 * current exercise). Rows keep their place in the overall plan.
 */
export function swapRows(
  rows: readonly PlannedRow[],
  from: string,
  to: string,
  lastLoggedTo: LoggedValues | null,
  newId: () => string,
): PlannedRow[] {
  if (from === to) return [...rows];
  return rows.map((row) => {
    if (row.exerciseId !== from) return row;
    const [fresh] = materialiseRows(to, [{ isWarmup: row.isWarmup }], lastLoggedTo, newId);
    return { ...fresh, planned: row.planned };
  });
}

/**
 * The number shown on a planned row.
 *
 * Numbering continues from the logged working sets and counts working rows
 * above it in the plan. Warm-ups show W and do not advance it -- the same rule
 * the logged rows follow, so the row labelled 3 is the set both athlete and
 * coach call set 3.
 */
export function plannedIndex(
  loggedWorking: number,
  mine: readonly { isWarmup: boolean }[],
  at: number,
): number | "W" {
  if (mine[at].isWarmup) return "W";
  return loggedWorking + mine.slice(0, at + 1).filter((row) => !row.isWarmup).length;
}

/**
 * The stored set_index for a set about to be written.
 *
 * One past the highest index this exercise has used in the session, rather
 * than one past the count. Once any set can be deleted the count lies: delete
 * set 2 of 4 and "count + 1" hands out 4 again, and the review queue positions
 * a clip by finding its index among its siblings. Gaps are harmless -- every
 * screen numbers by order -- duplicates are not.
 */
export function nextSetIndex(existing: readonly { setIndex?: number }[]): number {
  return existing.reduce((max, set, at) => Math.max(max, set.setIndex ?? at + 1), 0) + 1;
}
