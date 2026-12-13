"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Menu, type MenuItem } from "@/components/ui/menu";
import { flash, useArrivals, useChanged, usePresence } from "@/components/ui/motion";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs } from "@/components/ui/tabs";
import { ExerciseTypeahead } from "@/components/exercises/exercise-typeahead";
import { BumpWeek } from "@/components/coach/bump-week";
import { CopyProgram } from "@/components/coach/copy-program";
import { ClipboardBar } from "@/components/coach/program-clipboard";
import { CellInput, ConfirmStrip, InlineText, InlineTextArea } from "@/components/coach/program-editor-parts";
import { LoadPreviewLine } from "@/components/coach/load-preview";
import { ProgramCalendar } from "@/components/coach/program-calendar";
import { ProgramContext, useContextDrawer } from "@/components/coach/program-context";
import { ProgramOutline } from "@/components/coach/program-outline";
import { ProgramProgression } from "@/components/coach/program-progression";
import { cn } from "@/lib/cn";
import { fetchAthleteNames } from "@/lib/auth/athletes";
import { useSession } from "@/lib/auth/session-context";
import { fetchExerciseLibrary } from "@/lib/exercises/library";
import { fetchEstimatedMaxes, fetchReferenceMaxes } from "@/lib/strength/reference-max-store";
import type { Exercise } from "@/lib/exercises/match";
import {
  applyLineOp,
  cellText,
  commitCell,
  dayDateLabel,
  describeBackoffCell,
  describeLoad,
  draftWeeks,
  formatRepsCell,
  formatRestCell,
  GRID_COLUMNS,
  LOAD_HINT,
  loadPreview,
  moveCell,
  OPTIONAL_COLUMNS,
  optionShown,
  parseShorthand,
  previewDate,
  rememberedReference,
  weekState,
  type Column,
  type GridColumn,
  type LoadPreview,
  type MaxesRead,
  type OptionalColumn,
} from "@/lib/programming/editor";
import {
  newDayDate,
  placeDay,
  programAnchor,
  rangeLabel,
  realignPlan,
  redatePlan,
  scheduledOnFor,
  weekIndexOf,
  weekRange,
  WEEKDAYS,
} from "@/lib/programming/calendar";
import { copyWeekPlan } from "@/lib/programming/copy";
import { clearClip, holdClip, newPasteId, useClip, type ClipItem } from "@/lib/programming/clipboard";
import { bumpPlan, lineAt, type Bump } from "@/lib/programming/bump";
import type { BlockTree, DayTree, Prescription, ProgramOpInput, ProgramTree, WeekTree } from "@/lib/programming/program";
import type { EditorLanding, EditorView } from "@/lib/coach/adjust-program";
import { fetchLoggedDayIds, fetchProgramTree, sendProgramOp } from "@/lib/programming/program-store";
import {
  applySetOp,
  dropWarmup,
  groupLines,
  hasContent,
  headerOf,
  mergeLoad,
  rpeBlockedReason,
  splitRpe,
  planGroup,
  resizeSets,
  runPlan,
  setRowsOf,
  tagWarmup,
  untagWarmup,
  type GroupPlan,
  type SetRow,
  type SetSpec,
} from "@/lib/programming/set-rows";

/**
 * The Program Editor. Order 19. The screen that has to beat Excel.
 *
 * Three columns: the coach's athlete rail (the shell's), the program outline
 * (blocks, their dates, their weeks and where each stands), and the week on
 * screen. One primary action at a time: the week's Publish. Everything else
 * sits in a ⋯ beside the thing it acts on -- the program, a block, a week, a
 * day -- the TrueCoach / TrainHeroic shape.
 *
 * Dates come from the program's start date. A week is a Monday-to-Sunday row
 * counted from it and a day is a weekday chip; the stored `scheduled_on` is
 * computed (lib/programming/calendar.ts). Moving the start date moves every
 * day that sits in its week, except a day an athlete has logged from.
 *
 * Writing shape (Ruairi, question 1) is "a mix depending on the athlete", so
 * nothing here forces block-up-front: "+ Week" repeats the last week, "+ Block"
 * starts from it, and each week is released on its own.
 *
 * Keyboard first: arrows move between cells (sideways only from a cell's
 * edge), Enter commits and moves down, Tab walks the row, Escape puts a cell
 * back, Alt+Up/Down moves a line. A cell saves when it is left. Exercises are
 * typed, never picked from a list; a name the athlete's library lacks is
 * created there. The outline walks with Up/Down; every ⋯ is a menu button.
 *
 * Every write goes to /api/program, which checks the coach still coaches this
 * athlete; nothing here writes Appwrite directly, and every write is an op the
 * editor already had. Edits to a published week are live on save -- see
 * docs/programs.md for why there is no second draft layer yet.
 *
 * Calendar | Week | Progression: the calendar (program-calendar.tsx) shows
 * every week as a dated row and opens a day here, in the week view, scrolled
 * to it. It is what a program opens on, except from a link to a particular
 * week, day or line, which opens the week view. The progression view
 * (program-progression.tsx) is one block as exercise slots by week, every
 * cell editable. The choice is `?view=` in the URL, written with replaceState
 * so it survives a reload and can be linked without adding a history entry.
 *
 * Under every percentage, the kilos the athlete will get and the max they
 * come from, or why there are none and an "Add one" (load-preview.tsx). The
 * context drawer (program-context.tsx) puts their last logged week and
 * unwatched clips beside the week. docs/program-layout.md.
 *
 * Pause and backoff (21) are not columns: most lines have neither. Each
 * line's + menu adds one, under the exercise's name, and a line that holds one
 * always shows it (`optionShown`); removing it clears it. Video-required (30)
 * is the last column, after Note.
 *
 * On a phone (below md) the same tree restacks: the outline above the week,
 * the context drawer under it, and each grid row as a small card -- exercise,
 * then warm-up, sets and reps, then load with its kilos, then rest and note,
 * then video. Ruairi does edit from his phone (October 2026), so it stays
 * fully editable there.
 *
 * Clipboard (F28): "Copy" in a day's or a week's ⋯ holds it, and it stays
 * held across programs and athletes for the tab (lib/programming/clipboard.ts).
 * Wherever the coach goes next, "Paste" puts a copy there -- a day into a
 * week, a week into a block -- through `copyDay` / `copyWeek`, which remap
 * exercises into the target athlete's library. Days and weeks also move up
 * and down from their ⋯, or with Alt+Up/Down on a day's name or a week in
 * the outline, as lines do; a week that moves takes its days' dates with it.
 *
 * Motion (docs/coach-motion.md) says what just happened and nothing more: a
 * view or week arriving, a line, day or week added or going, a cell saved or
 * refused, the line a calendar or clip landed on. All of it is CSS from
 * app/globals.css; components/ui/motion.ts only tells CSS which rows are new
 * and replays a tint.
 */

type Load =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "failed" }
  | { status: "ready"; tree: ProgramTree };

const COLUMN_LABEL: Record<Column, string> = {
  exercise: "Exercise",
  warmup: "Warm-up",
  sets: "Sets",
  reps: "Reps",
  pause: "Pause",
  load: "Load",
  rpe: "RPE",
  rest: "Rest",
  notes: "Note",
  backoff: "Backoff",
  video: "Video",
};

/** The column header's own wording: the Load column says once what it takes, in brackets. */
const HEADER_LABEL: Partial<Record<Column, string>> = { load: `Load (${LOAD_HINT})` };
const headerLabel = (column: Column) => HEADER_LABEL[column] ?? COLUMN_LABEL[column];

const STATE_WORD = { draft: "Draft", live: "Live", logged: "Logged" } as const;

/**
 * A grid cell below md: a block in its row's twelve-column card, with its column
 * name drawn above it from `data-label` (CSS content, so no second text node
 * for tests or screen readers -- the input already has its aria-label).
 */
const PHONE_CELL =
  "max-md:before:mb-1 max-md:before:block max-md:before:font-mono max-md:before:text-label max-md:before:text-muted-2 max-md:before:uppercase max-md:before:content-[attr(data-label)]";

/**
 * Columns the exercise header's cells span in the twelve-column phone card:
 * just the video toggle, under the exercise. The exercise takes eight of the
 * first row, with its options under it, and the + menu and remove the other four.
 */
const PHONE_SPAN: Partial<Record<GridColumn, string>> = {
  video: "col-span-4",
};

/**
 * A cell's `data-cell`, which the arrow keys and `focusAfter` look it up by:
 * the row, then a grid column's place in `GRID_COLUMNS` or an option's own
 * name, since only some lines have an option.
 */
function cellAt(row: number, col: GridColumn | OptionalColumn | number): string {
  if (typeof col === "number") return `${row}-${col}`;
  return `${row}-${(OPTIONAL_COLUMNS as readonly string[]).includes(col) ? col : GRID_COLUMNS.indexOf(col as GridColumn)}`;
}

/**
 * An exercise is a header row (exercise, video, its options) over one row per
 * set (the warm-up tag, reps, load, RPE, rest, note), then a "+ Set" strip. A
 * warm-up row holds only its tag. The columns are shared, so each kind of row
 * holds some of them; the arrow keys step between what exists.
 */
const SET_COLUMNS = ["reps", "load", "rpe", "rest", "notes"] as const satisfies readonly GridColumn[];
type SetColumn = (typeof SET_COLUMNS)[number];
const SET_WORD: Record<SetColumn, string> = { reps: "reps", load: "load", rpe: "RPE", rest: "rest", notes: "note" };
const columnIndex = (column: GridColumn) => GRID_COLUMNS.indexOf(column);
const HEAD_CELLS: ReadonlySet<number> = new Set((["exercise", "video"] as const).map(columnIndex));
const SET_CELLS: ReadonlySet<number> = new Set(SET_COLUMNS.map(columnIndex));
/**
 * A warm-up row holds its tag and nothing else (no reps, load or RPE to lose),
 * and the "+ Set" strip is a button: neither is a grid cell, so the arrows pass
 * over them and Tab reaches them.
 */
const NO_CELLS: ReadonlySet<number> = new Set();

/** The hint a warm-up block carries, once. */
const WARMUP_HINT = "Warm-ups sit first; the athlete picks their own weights";

/** Phone card spans for a set row: reps beside load, then RPE beside rest, then the note. */
const PHONE_SPAN_SET: Record<SetColumn, string> = {
  reps: "col-span-4",
  load: "col-span-8",
  rpe: "col-span-4",
  rest: "col-span-4",
  notes: "col-span-12",
};

type GridRow =
  | { kind: "head"; group: Prescription[]; gi: number; key: string }
  /** A warm-up: the first rows under the exercise, `at` is its 0-based place among them. */
  | { kind: "warm"; group: Prescription[]; gi: number; key: string; at: number }
  | { kind: "set"; group: Prescription[]; gi: number; key: string; set: SetRow }
  /** The "+ Set" strip under the last row. */
  | { kind: "add"; group: Prescription[]; gi: number; key: string };

const totalSets = (group: readonly Prescription[]) => group.reduce((n, line) => n + line.setCount, 0);
const warmupCount = (group: readonly Prescription[]) => Math.max(0, group[0].warmupSets ?? 0);

/** The group as one line for the cells that speak for the exercise: total sets, the backoff of its last line. */
const headerLine = (group: readonly Prescription[]): Prescription => ({
  ...group[0],
  setCount: totalSets(group),
  backoff: headerOf(group).backoff,
});

/** "Set 3" and, beside it, what can be done to the row as a whole. */
function SetLabel({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <div className="flex min-h-10 items-center gap-2 px-2 md:min-h-9">
      <span className="font-mono text-label uppercase text-muted-2">Set {n}</span>
      {children}
    </div>
  );
}

/**
 * The W tag: a checkbox under a compact chip, so Space flips it and a screen
 * reader hears "Squat set 2 warm-up, checkbox". "W" on a wide screen, the word
 * on a phone, where there is room for it.
 */
function WarmupChip({
  label,
  checked,
  disabled,
  title,
  onChange,
  ...rest
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  title?: string;
  onChange: () => void;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "onChange" | "checked" | "disabled" | "title">) {
  return (
    <label title={title} className={cn("relative inline-flex", disabled ? "cursor-not-allowed" : "cursor-pointer")}>
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="peer sr-only"
        {...rest}
      />
      <span
        aria-hidden="true"
        className={cn(
          "inline-flex h-7 min-w-7 items-center justify-center rounded-chip px-2 text-caption transition-control",
          "peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent-line",
          "max-md:h-8",
          checked ? "bg-accent-fill font-bold text-on-accent" : "border border-border text-muted",
          disabled && "opacity-50",
        )}
      >
        <span className="md:hidden">Warm-up</span>
        <span className="max-md:hidden">W</span>
      </span>
    </label>
  );
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const VIEWS = [
  { value: "week", label: "Week" },
  { value: "calendar", label: "Calendar" },
  { value: "progression", label: "Progression" },
] as const;
/** A template has no dates, so no calendar. */
const TEMPLATE_VIEWS = VIEWS.filter((v) => v.value !== "calendar");

/** The view into the URL, leaving the landing and anything else in it alone. */
function writeView(view: EditorView) {
  const url = new URL(window.location.href);
  // Both written, never one removed: the calendar is the default only when
  // nothing else in the URL asks for a place, so a bare URL would not say
  // which the coach chose.
  url.searchParams.set("view", view);
  window.history.replaceState(window.history.state, "", url);
}

export function ProgramEditor({
  programId,
  landing,
  view: initialView = "week",
}: {
  programId: string;
  landing?: EditorLanding;
  view?: EditorView;
}) {
  const { state: session } = useSession();
  const viewerId = session.status === "signed-in" ? session.user.id : null;
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [athleteName, setAthleteName] = useState<string | null>(null);
  /** The athlete's maxes, for the kilos under each percentage. Unknown is not missing. */
  const [maxes, setMaxes] = useState<MaxesRead>("loading");
  /**
   * Days an athlete has started a session from. Undefined while reading, null
   * when it could not be read: neither is "none", so neither marks a week
   * logged nor lets a start-date change move a day.
   */
  const [logged, setLogged] = useState<ReadonlySet<string> | null | undefined>(undefined);
  // "Adjust program" from a clip opens on the week it was prescribed from.
  const [weekId, setWeekId] = useState<string | null>(landing?.weekId ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copying, setCopying] = useState(false);
  const [removingWeek, setRemovingWeek] = useState<string | null>(null);
  /** The week whose removal is on its way: dimmed in the outline and on the page meanwhile. */
  const [leavingWeek, setLeavingWeek] = useState<string | null>(null);
  /** The week whose "Duplicate with a bump…" form is open. */
  const [bumping, setBumping] = useState<string | null>(null);
  const [view, setView] = useState<EditorView>(initialView);
  /** The progression view's block, when the coach picked one; else the selected week's. */
  const [progressionBlockId, setProgressionBlockId] = useState<string | null>(null);
  const [contextOpen, setContextOpen] = useContextDrawer();
  /** F28: what is held, live across every editor in the tab. */
  const clip = useClip();
  /**
   * The request id of each paste not yet answered, by what it pastes where.
   * A paste that failed -- refused, offline, timed out -- keeps its id, so
   * pressing Paste again finishes that paste on the server instead of making
   * a second one; a paste that landed forgets it, so the next is new.
   */
  const pastes = useRef(new Map<string, string>());
  /** The last paste, for the cross-athlete notice under it. */
  const [pasted, setPasted] = useState<{ from: ClipItem; dayIds: string[]; weekId: string | null } | null>(null);
  /** A day paste into a live week, waiting on the coach's yes. Nothing is written until then. */
  const [confirmPaste, setConfirmPaste] = useState<{ into: WeekTree; position?: number; item: ClipItem } | null>(null);
  /** A paste on its way: a second tap before `busy` has rendered is dropped here. */
  const pasting = useRef(false);
  /** Opened or closed by the coach this visit, so it slides; remembered-open just is. */
  const contextToggled = useChanged(contextOpen);
  const drawer = usePresence(contextOpen);

  const readMaxes = useCallback(async (athleteId: string) => {
    try {
      const [entries, estimated] = await Promise.all([fetchReferenceMaxes(athleteId), fetchEstimatedMaxes(athleteId)]);
      setMaxes({ entries, estimated });
    } catch {
      setMaxes("failed");
    }
  }, []);

  const reload = useCallback(async () => {
    const tree = await fetchProgramTree(programId).catch(() => undefined);
    if (tree === undefined) return setLoad({ status: "failed" });
    setLoad(tree ? { status: "ready", tree } : { status: "missing" });
    return tree;
  }, [programId]);

  useEffect(() => {
    void (async () => {
      const tree = await reload();
      if (!tree) return;
      const owner = tree.athleteId ?? tree.coachId;
      // The athlete's library, not the coach's: whatever is prescribed has to
      // be something the athlete can read and log.
      void fetchExerciseLibrary(owner)
        .then(setExercises)
        .catch(() => {});
      if (tree.athleteId) {
        const athleteId = tree.athleteId;
        void readMaxes(athleteId);
        const dayIds = tree.blocks.flatMap((b) => b.weeks).flatMap((w) => w.days).map((d) => d.id);
        // Days added after this read cannot have been logged yet.
        void fetchLoggedDayIds(athleteId, dayIds)
          .then(setLogged)
          .catch(() => setLogged(null));
      } else {
        setLogged(new Set());
        setMaxes("template");
      }
      if (tree.athleteId && tree.athleteId !== tree.coachId) {
        void fetchAthleteNames([tree.athleteId])
          .then((found) => setAthleteName(found[0]?.name ?? null))
          .catch(() => {});
      }
    })();
  }, [reload, readMaxes]);

  const tree = load.status === "ready" ? load.tree : null;
  const allWeeks = useMemo(() => tree?.blocks.flatMap((b) => b.weeks) ?? [], [tree]);
  const week = allWeeks.find((w) => w.id === weekId) ?? allWeeks[0] ?? null;
  const block = (week && tree?.blocks.find((b) => b.id === week.blockId)) ?? tree?.blocks[0] ?? null;
  // A day added to the week on screen rises in; switching week is not adding.
  const dayArrived = useArrivals(week?.days.map((d) => d.id) ?? [], week?.id ?? "");
  const names = useMemo(() => new Map(exercises.map((e) => [e.id, e.name])), [exercises]);
  /** Under each load cell: the kilos the athlete will get, or why there are none. */
  const previewFor = useCallback(
    (line: Prescription, day: Pick<DayTree, "scheduledOn">): LoadPreview | null =>
      loadPreview(line, {
        maxes,
        nameOf: (id) => names.get(id),
        athleteName: tree?.athleteId === tree?.coachId ? null : athleteName,
        asOf: previewDate(day.scheduledOn, new Date()),
      }),
    [maxes, names, athleteName, tree?.athleteId, tree?.coachId],
  );
  const maxesOf = tree?.athleteId ?? null;
  const maxAdded = useCallback(() => {
    if (maxesOf) void readMaxes(maxesOf);
  }, [readMaxes, maxesOf]);

  // Then to its day, once, with the keyboard on the traced line so arrows
  // work straight away. A day or line no longer in the tree is not found.
  // The calendar lands the same way when a day is opened from it, with the
  // keyboard on the day's first line (or the day, when it has none or is
  // read-only). Waits for the week view: a landing on ?view=calendar applies
  // once the coach switches.
  const landingTo = useRef<{ dayId: string; lineId?: string; focusDay: boolean } | null>(
    landing?.dayId ? { dayId: landing.dayId, lineId: landing.lineId, focusDay: false } : null,
  );
  const [landings, setLandings] = useState(0);
  // A template has no dates, so no calendar: the week view in its place.
  const shown: EditorView = view === "calendar" && tree?.athleteId === null ? "week" : view;
  const showingWeek = shown === "week";
  useEffect(() => {
    const to = landingTo.current;
    if (!to || !tree || !showingWeek) return;
    landingTo.current = null;
    const section = document.getElementById(`day-${to.dayId}`);
    if (!section) return;
    section.scrollIntoView({ block: "start" });
    // A line is its set rows (and, for the first line of an exercise, the header above them).
    const traced = to.lineId ? [...section.querySelectorAll(`tr[data-line="${to.lineId}"]`)] : [];
    const cell = traced.length
      ? traced[0].querySelector<HTMLElement>("[data-cell]")
      : to.focusDay
        ? section.querySelector<HTMLElement>("[data-cell]")
        : null;
    if (cell && !(cell as HTMLButtonElement).disabled) cell.focus({ preventScroll: true });
    else if (to.focusDay) section.focus({ preventScroll: true });
    // And tinted for a moment, so the eye finds it after the jump: the line
    // traced from a clip, or the whole day opened from the calendar. The
    // scroll itself stays instant -- a long smooth scroll down a block is
    // the motion that makes people feel sick, and the tint does the work.
    if (traced.length) traced.forEach((tr) => tr.querySelectorAll(":scope > td").forEach((td) => flash(td, "landed")));
    else flash(section, "landed");
  }, [tree, showingWeek, landings]);

  const changeView = (next: EditorView) => {
    setView(next);
    writeView(next);
  };

  /** From the calendar: the week view, on the day's week, scrolled to the day. */
  const openDay = (openWeekId: string, dayId: string) => {
    landingTo.current = { dayId, focusDay: true };
    setWeekId(openWeekId);
    setRemovingWeek(null);
    setLandings((n) => n + 1);
    changeView("week");
  };

  const failed = (failure: unknown) => setError(failure instanceof Error ? failure.message : "That did not save.");

  /** A structural write: send it, then read the tree back. */
  const run = async (op: ProgramOpInput): Promise<string | null> => {
    setBusy(true);
    setError(null);
    try {
      const { rowId } = await sendProgramOp(op);
      await reload();
      return rowId;
    } catch (failure) {
      failed(failure);
      return null;
    } finally {
      setBusy(false);
    }
  };

  /**
   * Several writes in order, then one read back -- even after a failure, so
   * whatever did land is on screen rather than guessed at.
   */
  const runMany = async (work: () => Promise<string | null>): Promise<string | null> => {
    setBusy(true);
    setError(null);
    try {
      return await work();
    } catch (failure) {
      failed(failure);
      return null;
    } finally {
      await reload();
      setBusy(false);
    }
  };

  /**
   * A cell write: shown at once, sent, and put back if the server refuses.
   * Reading the whole tree back on every cell would make typing a block feel
   * like RTS, which is the complaint this screen exists to answer.
   */
  const editLine = async (line: Prescription, op: ProgramOpInput): Promise<string | null> => {
    const swap = (to: (l: Prescription) => Prescription) =>
      setLoad((prev) =>
        prev.status !== "ready"
          ? prev
          : {
              status: "ready",
              tree: mapLines(prev.tree, (l) => (l.id === line.id ? to(l) : l)),
            },
      );
    swap((l) => applyLineOp(l, op));
    try {
      await sendProgramOp(op);
      return null;
    } catch (failure) {
      swap(() => line);
      return failure instanceof Error ? failure.message : "That did not save.";
    }
  };

  /**
   * "Add exercise": the write, then the tree read back -- and before that
   * tree is shown, `claim` hands the new row id to the placeholder row the
   * day is already showing and returns whatever the coach typed into it
   * meanwhile, as ops. Those are folded into the tree in the same render the
   * real row first appears in, so it replaces the placeholder in place (same
   * element, same focus, same text), then sent. Not `run`: nothing is
   * disabled while it is in flight, because the coach is typing into the row.
   */
  const insertLine = async (
    op: ProgramOpInput,
    claim: (rowId: string, line: Prescription | null) => ProgramOpInput[],
  ): Promise<string | null> => {
    setError(null);
    let rowId: string;
    try {
      ({ rowId } = await sendProgramOp(op));
    } catch (failure) {
      failed(failure);
      return null;
    }
    const fresh = await fetchProgramTree(programId).catch(() => undefined);
    const line = fresh ? findLine(fresh, rowId) : null;
    const edits = claim(rowId, line);
    if (!fresh) {
      await reload();
      return rowId;
    }
    setLoad({
      status: "ready",
      tree: line && edits.length ? mapLines(fresh, (l) => (l.id === rowId ? edits.reduce(applyLineOp, l) : l)) : fresh,
    });
    for (const edit of edits) {
      try {
        await sendProgramOp(edit);
      } catch (failure) {
        // Said, and the tree read back so the row shows what was kept.
        failed(failure);
        await reload();
        break;
      }
    }
    return rowId;
  };

  /**
   * Saves what changed in one exercise's set rows. Edits that only touch lines
   * already there are cell writes (shown at once, put back if refused); adding
   * or removing a line is structural, so those are sent in order and the tree
   * read back. Returns the reason it did not save, or null.
   */
  const writeGroup = async (
    dayId: string,
    dayLineIds: readonly string[],
    group: readonly Prescription[],
    plan: GroupPlan,
    report = false,
  ): Promise<string | null> => {
    if (plan.adds.length === 0 && plan.removes.length === 0) {
      for (const op of plan.updates) {
        const line = group.find((l) => op.op === "updatePrescription" && l.id === op.prescriptionId);
        if (!line) continue;
        const failed = await editLine(line, op);
        if (failed) return failed;
      }
      return null;
    }
    setBusy(true);
    setError(null);
    try {
      await runPlan(plan, { send: sendProgramOp, dayId, dayLineIds }, group);
      return null;
    } catch (failure) {
      if (report) failed(failure);
      return failure instanceof Error ? failure.message : "That did not save.";
    } finally {
      await reload();
      setBusy(false);
    }
  };

  const createExercise = async (name: string): Promise<Exercise | null> => {
    if (!tree) return null;
    try {
      const { rowId } = await sendProgramOp({ op: "createExercise", programId: tree.id, name });
      const known = exercises.find((e) => e.id === rowId);
      if (known) return known;
      const created: Exercise = {
        id: rowId,
        name: name.trim(),
        normalisedName: name.trim().toLowerCase(),
        isGlobal: false,
        ownerId: tree.athleteId ?? tree.coachId,
      };
      setExercises((prev) => [...prev, created]);
      return created;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not add that exercise.");
      return null;
    }
  };

  if (load.status === "loading") return <EditorSkeleton />;
  if (load.status === "missing" || load.status === "failed" || !tree) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-4 md:p-8">
        <EmptyState
          title={load.status === "failed" ? "This program did not load" : "No such program"}
          body={
            load.status === "failed"
              ? "Nothing was changed. Reload to try again."
              : "It may have been removed, or it was written by another coach."
          }
          action={<Link href="/coach/programs">Back to Programs</Link>}
        />
      </div>
    );
  }

  // Read-only for anyone but its coach: a second coach in the athlete's circle
  // can read the block but the server will not take their writes.
  const editable = viewerId === tree.coachId;
  const drafts = draftWeeks(tree);
  const anchor = programAnchor(tree);
  const knownLogged = logged ?? null;
  const weekName = (id: string) => {
    const at = allWeeks.findIndex((w) => w.id === id);
    return allWeeks[at]?.label ?? `Week ${at + 1}`;
  };
  // "Publish week 3", "Remove heavy": the week's own label when it has one.
  const weekPhrase = (id: string) => {
    const w = allWeeks.find((x) => x.id === id);
    return w?.label ?? `week ${allWeeks.findIndex((x) => x.id === id) + 1}`;
  };

  /** "+ Week": a copy of the block's last week (duplicateWeek), or an empty one in an empty block. */
  const addWeek = async (target: BlockTree) => {
    const last = target.weeks.at(-1);
    const id = await run(last ? { op: "duplicateWeek", weekId: last.id } : { op: "addWeek", blockId: target.id });
    if (id) setWeekId(id);
  };

  /**
   * "+ Block": a new last block whose first week copies the week before it --
   * the last week of the current last block, a week later -- or is empty when
   * there is none. Written as the ops the coach could have typed.
   */
  const addBlock = async () => {
    const source = tree.blocks.at(-1)?.weeks.at(-1) ?? null;
    const shift = source ? 7 * (allWeeks.length - weekIndexOf(tree, source.id)) : 0;
    const id = await runMany(async () => {
      const { rowId: newBlock } = await sendProgramOp({
        op: "addBlock",
        programId: tree.id,
        name: `Block ${tree.blocks.length + 1}`,
      });
      const { rowId: newWeek } = await sendProgramOp({ op: "addWeek", blockId: newBlock });
      for (const { day, lines } of source ? copyWeekPlan(source, shift) : []) {
        const { rowId: dayId } = await sendProgramOp({ op: "addDay", weekId: newWeek, ...day });
        for (const line of lines) await sendProgramOp({ op: "addPrescription", dayId, ...line });
      }
      return newWeek;
    });
    if (id) setWeekId(id);
  };

  /**
   * "Duplicate with a bump": duplicateWeek, then one updatePrescription per
   * line the bump changes, on the copy, found by its place in the week (the
   * copy is written day for day, line for line). A line not where it should
   * be is left as copied rather than guessed at, and the coach is told.
   */
  const duplicateWithBump = async (source: WeekTree, bump: Bump) => {
    const plan = bumpPlan(source, bump);
    let skipped = 0;
    const id = await runMany(async () => {
      const { rowId } = await sendProgramOp({ op: "duplicateWeek", weekId: source.id });
      const fresh = await fetchProgramTree(programId);
      const copy = fresh?.blocks.flatMap((b) => b.weeks).find((w) => w.id === rowId);
      for (const change of plan) {
        const line = copy ? lineAt(copy, change) : null;
        if (!line) skipped += 1;
        else await sendProgramOp({ op: "updatePrescription", prescriptionId: line.id, load: change.to });
      }
      return rowId;
    });
    if (skipped > 0) setError(`Copied. ${skipped} ${skipped === 1 ? "line was" : "lines were"} not where expected and kept their load.`);
    if (id) {
      setBumping(null);
      setWeekId(id);
    }
  };

  /**
   * The start date, and every day that follows it. Logged days and days
   * already outside their week stay put (redatePlan). When the sessions could
   * not be read, only the start date is saved and the coach is told why.
   */
  const changeStart = (startOn: string | null) =>
    runMany(async () => {
      const plan = logged ? redatePlan(tree, startOn, logged) : null;
      await sendProgramOp({ op: "updateProgram", programId: tree.id, startOn });
      if (plan === null) {
        if (redatePlan(tree, startOn, new Set()).length > 0) {
          setError("Start date saved. The days kept their dates: it could not be checked which ones were logged.");
        }
        return null;
      }
      for (const move of plan) await sendProgramOp({ op: "updateDay", dayId: move.dayId, scheduledOn: move.scheduledOn });
      return null;
    });

  /* --- F28: copy, paste, move ------------------------------------------- */

  // Whose maxes a percentage pasted here resolves against, in words.
  const maxesWhose =
    tree.athleteId === null ? null : tree.athleteId === tree.coachId ? "your own" : `${athleteName ?? "this athlete"}'s own`;
  /** Pasting here prices the lines off someone else's maxes than the source's. */
  const crossAthlete = (item: ClipItem | null) => item !== null && tree.athleteId !== null && item.athleteId !== tree.athleteId;
  const holder = tree.athleteId === null || tree.athleteId === tree.coachId ? null : athleteName;

  const copyDay = (day: DayTree, title: string) =>
    holdClip({
      kind: "day",
      sourceId: day.id,
      programId: tree.id,
      programName: tree.name,
      athleteId: tree.athleteId,
      athleteName: holder,
      label: title,
      days: 1,
      lines: day.prescriptions.length,
    });
  const copyWeek = (source: WeekTree) =>
    holdClip({
      kind: "week",
      sourceId: source.id,
      programId: tree.id,
      programName: tree.name,
      athleteId: tree.athleteId,
      athleteName: holder,
      label: weekName(source.id),
      days: source.days.length,
      lines: source.days.reduce((n, d) => n + d.prescriptions.length, 0),
    });

  const requestFor = (key: string) => {
    let id = pastes.current.get(key);
    if (!id) {
      id = newPasteId();
      pastes.current.set(key, id);
    }
    return id;
  };

  /**
   * The days of every week whose place in the program changed go with it
   * (realignPlan). Logged days stay. When the sessions could not be read
   * nothing is moved, and the answer says so.
   */
  const realign = async (after: ProgramTree | null): Promise<"done" | "unchecked"> => {
    if (!after) return "done";
    if (!logged) return realignPlan(tree, after, new Set()).length > 0 ? "unchecked" : "done";
    for (const move of realignPlan(tree, after, logged)) {
      await sendProgramOp({ op: "updateDay", dayId: move.dayId, scheduledOn: move.scheduledOn });
    }
    return "done";
  };
  const UNCHECKED = "The other weeks kept their dates: it could not be checked which days were logged.";

  /** Paste the held day into a week: at the end, or at `position`. Opens the week, lands on the day. */
  const pasteDay = async (into: WeekTree, position?: number) => {
    if (clip?.kind !== "day") return;
    // Into a live week the day is on the athlete's Today the moment it lands,
    // so the coach says yes first. A draft week pastes at once, as before.
    if (into.status === "published" && tree.status === "published") {
      setConfirmPaste({ into, position, item: clip });
      return;
    }
    await writeDayPaste(clip, into, position);
  };

  const writeDayPaste = async (from: ClipItem, into: WeekTree, position?: number) => {
    if (pasting.current) return;
    pasting.current = true;
    const key = `day:${from.sourceId}>${into.id}@${position ?? "end"}`;
    const id = await run({ op: "copyDay", dayId: from.sourceId, toWeekId: into.id, position, requestId: requestFor(key) }).finally(
      () => {
        pasting.current = false;
      },
    );
    if (!id) return;
    pastes.current.delete(key);
    setPasted({ from, dayIds: [id], weekId: null });
    setWeekId(into.id);
    landingTo.current = { dayId: id, focusDay: true };
    setLandings((n) => n + 1);
  };

  /** Paste the held week into a block, as a draft; the weeks after it move on a week. */
  const pasteWeek = async (into: BlockTree, position?: number) => {
    if (clip?.kind !== "week") return;
    const from = clip;
    const key = `week:${from.sourceId}>${into.id}@${position ?? "end"}`;
    // Set inside the work, read after it: an object, so the type is not narrowed to "done".
    const outcome: { dates: "done" | "unchecked" } = { dates: "done" };
    const id = await runMany(async () => {
      const { rowId } = await sendProgramOp({
        op: "copyWeek",
        weekId: from.sourceId,
        toBlockId: into.id,
        position,
        requestId: requestFor(key),
      });
      pastes.current.delete(key);
      outcome.dates = await realign(await fetchProgramTree(programId));
      return rowId;
    });
    if (!id) return;
    if (outcome.dates === "unchecked") setError(`Pasted. ${UNCHECKED}`);
    setPasted({ from, dayIds: [], weekId: id });
    setWeekId(id);
  };

  /** A day one place up or down its week. Dates stay: a day's date is its weekday chip. */
  const moveDay = (into: WeekTree, dayId: string, step: 1 | -1) => {
    const ids = into.days.map((d) => d.id);
    const at = ids.indexOf(dayId);
    const to = at + step;
    if (busy || at < 0 || to < 0 || to >= ids.length) return;
    [ids[at], ids[to]] = [ids[to], ids[at]];
    void run({ op: "reorder", level: "days", parentId: into.id, orderedIds: ids });
  };

  /** A week one place up or down its block, its days re-dated into the week it now is. */
  const moveWeek = (weekToMove: string, step: 1 | -1) => {
    const parent = tree.blocks.find((b) => b.weeks.some((w) => w.id === weekToMove));
    if (!parent || busy) return;
    const at = parent.weeks.findIndex((w) => w.id === weekToMove);
    const to = at + step;
    if (to < 0 || to >= parent.weeks.length) return;
    const weeks = [...parent.weeks];
    [weeks[at], weeks[to]] = [weeks[to], weeks[at]];
    const after: ProgramTree = { ...tree, blocks: tree.blocks.map((b) => (b.id === parent.id ? { ...b, weeks } : b)) };
    const outcome: { dates: "done" | "unchecked" } = { dates: "done" };
    void runMany(async () => {
      await sendProgramOp({ op: "reorder", level: "weeks", parentId: parent.id, orderedIds: weeks.map((w) => w.id) });
      outcome.dates = await realign(after);
      return null;
    }).then(() => {
      if (outcome.dates === "unchecked") setError(`Moved. ${UNCHECKED}`);
    });
  };

  // Under the last paste, when it crossed athletes: whose maxes, and which lines have none.
  const pastedNotice = (() => {
    if (!pasted || !crossAthlete(pasted.from) || !maxesWhose) return null;
    const days = allWeeks
      .filter((w) => w.id === pasted.weekId)
      .flatMap((w) => w.days)
      .concat(allWeeks.flatMap((w) => w.days).filter((d) => pasted.dayIds.includes(d.id)));
    if (days.length === 0) return null;
    const missing = days.flatMap((d) => d.prescriptions.filter((l) => previewFor(l, d)?.tone === "missing")).length;
    const noMax = missing
      ? ` ${missing} ${missing === 1 ? "line has" : "lines have"} no max to price off yet: they see the percentage, not kilos.`
      : "";
    return `Pasted ${pasted.from.label} from ${pasted.from.programName}. Percentages on it resolve against ${maxesWhose} maxes.${noMax}`;
  })();
  const clipNote =
    clip && crossAthlete(clip) && maxesWhose
      ? `Pasting here: percentages resolve against ${maxesWhose} maxes${clip.athleteName ? `, not ${clip.athleteName}'s` : ""}.`
      : null;

  const weekAt = week ? weekIndexOf(tree, week.id) : -1;
  const progressionBlock = tree.blocks.find((b) => b.id === progressionBlockId) ?? block;
  // The drawer's exercises: every one on this week's days, in order.
  const inView = [...new Set(week?.days.flatMap((d) => d.prescriptions.map((l) => l.exerciseId)) ?? [])];

  const state = week ? weekState(tree, week, knownLogged) : null;
  const live = week?.status === "published" && tree.status === "published";
  const statusWord = tree.status === "published" ? "Live" : tree.status === "archived" ? "Archived" : "Draft";
  const startPrompt =
    !tree.startOn && tree.athleteId ? (
      <p className="m-0 rounded-card border border-border p-3 text-ui text-muted">
        No start date yet. Set one above and every day takes its date from its week and weekday.
        {anchor ? " Until then, dates count from the days already dated." : ""}
      </p>
    ) : null;

  return (
    <div className="flex min-h-full flex-col">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border px-4 pt-4 pb-4 md:px-6 md:pt-5">
        {/* Takes what the tabs and the start date leave, and wraps under them
            when that is under 20rem, so a long name has room instead of an
            ellipsis. */}
        <div className="flex min-w-0 flex-1 basis-80 flex-col gap-1">
          <Link href="/coach/programs" className="text-ui text-muted">
            ← Programs
          </Link>
          <InlineTextArea
            label="Program name"
            value={tree.name}
            disabled={!editable}
            className="w-full px-1 text-title font-semibold md:text-display"
            onCommit={(name) => (name ? run({ op: "updateProgram", programId: tree.id, name }) : null)}
          />
          <p className="m-0 text-ui text-muted">
            {tree.athleteId === tree.coachId ? "Your own training" : (athleteName ?? "Athlete")} ·{" "}
            <span aria-label="Status">{statusWord}</span>
            {tree.status === "published" && drafts > 0
              ? ` · ${drafts} draft ${drafts === 1 ? "week" : "weeks"} not on their Today yet`
              : ""}
          </p>
        </div>
        <div className="flex items-end gap-2 max-md:flex-wrap">
          <Tabs label="View" tabs={tree.athleteId === null ? TEMPLATE_VIEWS : VIEWS} value={shown} onChange={changeView} />
          <label className="flex flex-col gap-1 text-label uppercase text-muted-2">
            Starts
            <input
              type="date"
              aria-label="Start date"
              disabled={!editable || busy}
              defaultValue={tree.startOn ?? ""}
              key={tree.startOn ?? ""}
              onBlur={(e) => {
                const value = e.target.value || null;
                if (value !== tree.startOn) void changeStart(value);
              }}
              className={cn(
                "h-10 rounded-control border bg-surface-2 px-2 text-action text-foreground transition-control md:h-9 md:text-ui",
                !tree.startOn && tree.athleteId ? "border-accent-line" : "border-border",
              )}
            />
          </label>
          {editable ? (
            <Menu
              label="Program actions"
              disabled={busy}
              className="max-md:[&>button]:size-10"
              items={[
                { label: "Copy to…", onSelect: () => setCopying(true) },
                (tree.status !== "published" || drafts > 0) && {
                  // Every week at once, for a block written up front. One
                  // week at a time is the week's own Publish.
                  label: "Publish all draft weeks",
                  onSelect: () => void run({ op: "publishProgram", programId: tree.id }),
                },
              ]}
            />
          ) : null}
        </div>
      </header>

      {editable && copying ? (
        <div className="px-4 pt-4 md:px-6">
          <CopyProgram tree={tree} blockId={block?.id ?? null} open onClose={() => setCopying(false)} />
        </div>
      ) : null}

      {error ? (
        <p
          key={error}
          role="alert"
          className="mx-4 mt-4 mb-0 rounded-card border border-danger-line p-3 text-ui motion-safe:animate-rise-in md:mx-6"
        >
          {error}
        </p>
      ) : null}

      {editable && clip ? (
        <div className="px-4 pt-4 md:px-6">
          <ClipboardBar item={clip} crossNote={clipNote} onClear={clearClip} />
        </div>
      ) : null}
      {editable && confirmPaste ? (
        // Cancel is the safe default: it has the focus, and Escape or the
        // backdrop is Cancel too.
        <Dialog labelledBy="paste-live-q" size="sm" onClose={() => setConfirmPaste(null)}>
          <h2 id="paste-live-q" className="m-0 text-title font-semibold">
            Paste {confirmPaste.item.label} into a live week?
          </h2>
          <p className="mt-2 mb-0 text-body text-muted">
            {weekName(confirmPaste.into.id)} is published, so the day goes on{" "}
            {tree.athleteId === tree.coachId ? "your" : `${athleteName ?? "the athlete"}'s`} Today straight away.
          </p>
          <div className="mt-5 flex gap-3">
            <Button block variant="secondary" autoFocus onClick={() => setConfirmPaste(null)}>
              Cancel
            </Button>
            <Button
              block
              onClick={() => {
                const { item, into, position } = confirmPaste;
                setConfirmPaste(null);
                void writeDayPaste(item, into, position);
              }}
            >
              Paste to live week
            </Button>
          </div>
        </Dialog>
      ) : null}
      {pastedNotice ? (
        <p role="status" className="mx-4 mt-3 mb-0 text-ui text-muted md:mx-6">
          {pastedNotice}
        </p>
      ) : null}

      {shown === "progression" ? (
        <section aria-label="Progression" className="flex min-w-0 flex-1 flex-col gap-5 px-4 py-4 animate-fade-in md:px-6 md:py-5">
          {progressionBlock ? (
            <ProgramProgression
              tree={tree}
              block={progressionBlock}
              onSelectBlock={(id) => {
                setProgressionBlockId(id);
                const first = tree.blocks.find((b) => b.id === id)?.weeks[0];
                if (first) setWeekId(first.id);
              }}
              onOpenWeek={(id) => {
                setWeekId(id);
                setRemovingWeek(null);
                changeView("week");
              }}
              anchor={anchor}
              logged={knownLogged}
              weekName={weekName}
              names={names}
              exercises={exercises}
              editable={editable}
              busy={busy}
              previewFor={previewFor}
              referenceFor={(exerciseId) => rememberedReference(tree, exerciseId)}
              editLine={editLine}
              run={run}
            />
          ) : (
            <p className="m-0 text-body text-muted">No blocks yet. Add one from the week view.</p>
          )}
        </section>
      ) : shown === "calendar" ? (
        <section aria-label="Calendar" className="flex min-w-0 flex-1 flex-col gap-5 px-4 py-4 animate-fade-in md:px-6 md:py-5">
          {startPrompt}
          {anchor && tree.blocks.length > 0 ? (
            <ProgramCalendar
              tree={tree}
              anchor={anchor}
              logged={knownLogged}
              names={names}
              weekName={weekName}
              editable={editable}
              busy={busy}
              onOpenDay={openDay}
              onAddDay={(dayWeekId, scheduledOn) => void run({ op: "addDay", weekId: dayWeekId, scheduledOn })}
            />
          ) : anchor ? (
            <p className="m-0 text-body text-muted">No blocks yet. Add one from the week view.</p>
          ) : null}
        </section>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col animate-fade-in md:flex-row">
          <ProgramOutline
            tree={tree}
            selectedWeekId={week?.id ?? null}
            leavingWeekId={leavingWeek}
            onSelect={(id) => {
              setWeekId(id);
              setRemovingWeek(null);
            }}
            editable={editable}
            busy={busy}
            anchor={anchor}
            logged={knownLogged}
            weekName={weekName}
            onAddWeek={(b) => void addWeek(b)}
            onAddBlock={() => void addBlock()}
            onMoveWeek={moveWeek}
            pasteWeek={clip?.kind === "week" ? { label: clip.label, onPaste: (b) => void pasteWeek(b) } : null}
            onRenameBlock={(b, name) => void run({ op: "updateBlock", blockId: b.id, name })}
            onRemoveBlock={async (b) => {
              await run({ op: "removeBlock", blockId: b.id });
              if (week?.blockId === b.id) setWeekId(null);
            }}
          />

          <section aria-label="Week" className="flex min-w-0 flex-1 flex-col gap-5 px-4 py-4 md:px-6 md:py-5">
            {startPrompt}

            {block && week ? (
              <>
                <header className="flex flex-wrap items-center gap-3 border-b border-border pb-3">
                  <div className="flex min-w-0 flex-col">
                    <h2 className="m-0 text-heading font-semibold">
                      {block.name} · {weekName(week.id)}
                    </h2>
                    <WeekMeta
                      key={week.id}
                      range={anchor ? rangeLabel(weekRange(anchor, weekAt)) : "No dates yet"}
                      state={state}
                    />
                  </div>
                  <span className="flex-1" />
                  {tree.athleteId ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="max-md:h-10"
                      aria-pressed={contextOpen}
                      onClick={() => setContextOpen(!contextOpen)}
                    >
                      Context
                    </Button>
                  ) : null}
                  {editable ? (
                    // The one publish. publishWeek takes a draft program live
                    // with it, so a coach never needs a second button to make
                    // the week reach Today. Nothing logged moves either way.
                    live ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        className="max-md:h-10"
                        disabled={busy}
                        onClick={() => void run({ op: "updateWeek", weekId: week.id, status: "draft" })}
                      >
                        Unpublish {weekPhrase(week.id)}
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        className="max-md:h-10"
                        disabled={busy}
                        onClick={() => void run({ op: "publishWeek", weekId: week.id })}
                      >
                        Publish {weekPhrase(week.id)}
                      </Button>
                    )
                  ) : null}
                  {editable ? (
                    <Menu
                      label={`${weekName(week.id)} actions`}
                      disabled={busy}
                      className="max-md:[&>button]:size-10"
                      items={[
                        { label: `Copy ${weekPhrase(week.id)}`, onSelect: () => copyWeek(week) },
                        clip?.kind === "week" && {
                          label: `Paste ${clip.label} after ${weekPhrase(week.id)}`,
                          onSelect: () => {
                            const inBlock = block.weeks.findIndex((w) => w.id === week.id);
                            void pasteWeek(block, inBlock + 1);
                          },
                        },
                        {
                          label: `Move ${weekPhrase(week.id)} up`,
                          disabled: block.weeks[0]?.id === week.id,
                          onSelect: () => moveWeek(week.id, -1),
                        },
                        {
                          label: `Move ${weekPhrase(week.id)} down`,
                          disabled: block.weeks.at(-1)?.id === week.id,
                          onSelect: () => moveWeek(week.id, 1),
                        },
                        {
                          // A copy at the end of this block, as a draft.
                          label: `Duplicate ${weekPhrase(week.id)}`,
                          onSelect: async () => {
                            const id = await run({ op: "duplicateWeek", weekId: week.id });
                            if (id) setWeekId(id);
                          },
                        },
                        {
                          // The copy with every load stepped: +%, +kg, +RPE, previewed first.
                          label: "Duplicate with a bump…",
                          onSelect: () => {
                            setRemovingWeek(null);
                            setBumping(week.id);
                          },
                        },
                        { label: `Remove ${weekPhrase(week.id)}`, tone: "danger", onSelect: () => setRemovingWeek(week.id) },
                      ]}
                    />
                  ) : null}
                </header>
                {editable && bumping === week.id ? (
                  <BumpWeek
                    tree={tree}
                    block={block}
                    week={week}
                    anchor={anchor}
                    names={names}
                    busy={busy}
                    onCancel={() => setBumping(null)}
                    onDuplicate={(bump) => void duplicateWithBump(week, bump)}
                  />
                ) : null}
                {removingWeek === week.id ? (
                  <ConfirmStrip
                    label={`Remove ${weekPhrase(week.id)}`}
                    disabled={busy}
                    onCancel={() => setRemovingWeek(null)}
                    onConfirm={async () => {
                      setLeavingWeek(week.id);
                      await run({ op: "removeWeek", weekId: week.id });
                      setLeavingWeek(null);
                      setWeekId(null);
                    }}
                  />
                ) : null}

                <div
                  key={week.id}
                  className={cn(
                    "flex flex-col gap-6",
                    leavingWeek === week.id ? "pointer-events-none animate-dim" : "motion-safe:animate-rise-in",
                  )}
                  data-week-days
                >
                  {week.days.length === 0 ? <p className="m-0 text-body text-muted">No days in this week yet.</p> : null}
                  {week.days.map((day, at) => (
                    <DayEditor
                      key={day.id}
                      arrived={dayArrived(day.id)}
                      day={day}
                      index={at}
                      editable={editable}
                      busy={busy}
                      anchor={anchor}
                      weekIndex={weekAt}
                      template={tree.athleteId === null}
                      logged={knownLogged?.has(day.id) ?? false}
                      names={names}
                      exercises={exercises}
                      previewFor={previewFor}
                      athleteId={tree.athleteId}
                      onMaxAdded={maxAdded}
                      referenceFor={(exerciseId) => rememberedReference(tree, exerciseId)}
                      run={run}
                      editLine={editLine}
                      insertLine={insertLine}
                      writeGroup={writeGroup}
                      createExercise={createExercise}
                      onMove={(step) => moveDay(week, day.id, step)}
                      actions={(title) => [
                        { label: `Copy ${title}`, onSelect: () => copyDay(day, title) },
                        clip?.kind === "day" && {
                          label: `Paste ${clip.label} above ${title}`,
                          onSelect: () => void pasteDay(week, at),
                        },
                        { label: `Move ${title} up`, disabled: at === 0, onSelect: () => moveDay(week, day.id, -1) },
                        {
                          label: `Move ${title} down`,
                          disabled: at === week.days.length - 1,
                          onSelect: () => moveDay(week, day.id, 1),
                        },
                      ]}
                    />
                  ))}
                  {editable ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <Button
                        variant="secondary"
                        className="max-md:h-10"
                        disabled={busy}
                        onClick={() => void run({ op: "addDay", weekId: week.id, scheduledOn: newDayDate(tree, week.id) })}
                      >
                        + Day
                      </Button>
                      {clip?.kind === "day" ? (
                        <>
                          <Button
                            variant="secondary"
                            className="max-md:h-10"
                            disabled={busy}
                            onClick={() => void pasteDay(week)}
                          >
                            Paste {clip.label} here
                          </Button>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </>
            ) : block ? (
              <p className="m-0 text-body text-muted">This block has no weeks yet. Add one from the outline.</p>
            ) : (
              <p className="m-0 text-body text-muted">No blocks yet. Add one to start writing.</p>
            )}
          </section>
          {drawer.shown && tree.athleteId && viewerId ? (
            <div className="flex">
              <ProgramContext
                athleteId={tree.athleteId}
                coachId={viewerId}
                athleteName={tree.athleteId === tree.coachId ? null : athleteName}
                exerciseIds={inView}
                names={names}
                onClose={() => setContextOpen(false)}
                animateIn={contextToggled}
                leaving={drawer.leaving}
                onExited={drawer.exited}
              />
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

function findLine(tree: ProgramTree, lineId: string): Prescription | null {
  for (const b of tree.blocks)
    for (const w of b.weeks) for (const d of w.days) for (const l of d.prescriptions) if (l.id === lineId) return l;
  return null;
}

function mapLines(tree: ProgramTree, change: (line: Prescription) => Prescription): ProgramTree {
  return {
    ...tree,
    blocks: tree.blocks.map((b) => ({
      ...b,
      weeks: b.weeks.map((w) => ({
        ...w,
        days: w.days.map((d) => ({ ...d, prescriptions: d.prescriptions.map(change) })),
      })),
    })),
  };
}

/* -------------------------------------------------------------------------
 * One day: its header and its grid
 * ---------------------------------------------------------------------- */

interface DayEditorProps {
  /** Added to the week since it was opened: rises in. */
  arrived: boolean;
  day: DayTree;
  index: number;
  editable: boolean;
  busy: boolean;
  /** Week 1's Monday; null when nothing dates the program yet. */
  anchor: string | null;
  /** This day's week, counted across the program. */
  weekIndex: number;
  /** A template has no calendar: no chips. */
  template: boolean;
  /** An athlete has started a session from this day. */
  logged: boolean;
  names: ReadonlyMap<string, string>;
  exercises: readonly Exercise[];
  /** docs/program-layout.md: the kilos under a load cell, or why there are none. */
  previewFor: (line: Prescription, day: DayTree) => LoadPreview | null;
  /** Whose max "Add one" sets. Null on a template. */
  athleteId: string | null;
  onMaxAdded: () => void;
  /** docs/reference-lift.md: the reference a new line inherits. */
  referenceFor: (exerciseId: string) => string | null;
  run: (op: ProgramOpInput) => Promise<string | null>;
  editLine: (line: Prescription, op: ProgramOpInput) => Promise<string | null>;
  insertLine: (op: ProgramOpInput, claim: (rowId: string, line: Prescription | null) => ProgramOpInput[]) => Promise<string | null>;
  /** Saves what changed in one exercise's rows; the message when it did not save. */
  writeGroup: (
    dayId: string,
    dayLineIds: readonly string[],
    group: readonly Prescription[],
    plan: GroupPlan,
    /** Say a refusal above the grid too: for a write with no cell to say it beside. */
    report?: boolean,
  ) => Promise<string | null>;
  createExercise: (name: string) => Promise<Exercise | null>;
  /** F28: Alt+Up/Down on the day's name moves the day one place. */
  onMove?: (step: 1 | -1) => void;
  /** F28: copy, paste above, move -- ahead of Remove in the day's ⋯, given its title. */
  actions?: (title: string) => ReadonlyArray<MenuItem | null | false | undefined>;
}

/**
 * A line on screen before the server has given it an id: "Add exercise" puts
 * it in the grid at once. `saving` until claimed; `cancelled` when its × was
 * pressed first (it is removed as soon as it exists); `refused` when the add
 * failed (it fades out, and the error says why).
 */
interface PendingLine {
  key: string;
  line: Prescription;
  status: "saving" | "cancelled" | "refused";
}

function DayEditor({
  arrived,
  day,
  index,
  editable,
  busy,
  anchor,
  weekIndex,
  template,
  logged,
  names,
  exercises,
  previewFor,
  athleteId,
  onMaxAdded,
  referenceFor,
  run,
  editLine,
  insertLine,
  writeGroup,
  createExercise,
  onMove,
  actions,
}: DayEditorProps) {
  const title = day.label ?? `Day ${index + 1}`;
  const [removing, setRemoving] = useState(false);
  const placement = placeDay(anchor, weekIndex, day.scheduledOn);
  const grid = useRef<HTMLTableSectionElement>(null);
  const [focusAfter, setFocusAfter] = useState<{ lineId: string; col: GridColumn | OptionalColumn } | null>(null);
  /**
   * Options the coach asked for on a line (`${lineId}:${option}`) and has not
   * removed: drawn even while empty. One that holds a value needs no entry.
   */
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** Times the server turned a cell's save down: each puts the cell's text back, which a typed-in cell would otherwise keep. */
  const [refusals, setRefusals] = useState<Record<string, number>>({});
  const [swapping, setSwapping] = useState<string | null>(null);
  /** What turning a row into a warm-up cleared, by the exercise's first line: said above its warm-up rows until the next change. */
  const [cleared, setCleared] = useState<Record<string, string>>({});
  /** Removing this day: dimmed until the tree comes back without it, or back if it failed. */
  const [leaving, setLeaving] = useState(false);
  /**
   * Lines on their way out. A removed line fades at once and leaves the grid
   * when its fade ends (`gone`), ahead of the server's answer -- the same
   * optimism as a cell edit. A refusal puts it back, and says so above.
   */
  const [leavingLines, setLeavingLines] = useState<ReadonlySet<string>>(new Set());
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<readonly PendingLine[]>([]);
  /** Real row id -> the placeholder's key, so the real row reuses the placeholder's element. */
  const [aliases, setAliases] = useState<ReadonlyMap<string, string>>(new Map());
  /** What was typed into a placeholder's cells, applied once it has an id. */
  const queued = useRef(new Map<string, Map<Exclude<Column, "exercise">, string>>());
  /** Placeholders whose × was pressed before they had an id. */
  const cancelled = useRef(new Set<string>());
  /** Adds go out one at a time, so two quick ones land in the order they were typed. */
  const adding = useRef<Promise<unknown>>(Promise.resolve());
  const placeholders = useRef(0);
  // The grid: the day's lines, then the lines still on their way.
  const lines = useMemo(
    () => [...day.prescriptions.filter((l) => !gone.has(l.id)), ...pending.map((p) => p.line)],
    [day.prescriptions, gone, pending],
  );
  const pendingOf = (lineId: string) => pending.find((p) => p.key === lineId) ?? null;
  // An exercise's adjacent lines read as one block: a header, then a row per
  // set. A line just added, or claimed from a placeholder, stays its own block
  // so the row the coach is typing into keeps its element.
  const groups = useMemo(
    () => groupLines(lines, (l) => aliases.has(l.id) || pending.some((p) => p.key === l.id)),
    [lines, aliases, pending],
  );
  const rows = useMemo<GridRow[]>(() => {
    const out: GridRow[] = [];
    groups.forEach((group, gi) => {
      const key = aliases.get(group[0].id) ?? group[0].id;
      out.push({ kind: "head", group, gi, key });
      for (let at = 0; at < warmupCount(group); at++) out.push({ kind: "warm", group, gi, key: `${key}:warm${at}`, at });
      for (const set of setRowsOf(group)) out.push({ kind: "set", group, gi, key: `${key}:set${set.index}`, set });
      out.push({ kind: "add", group, gi, key: `${key}:add` });
    });
    return out;
  }, [groups, aliases]);
  const lineArrived = useArrivals(
    rows.map((r) => r.key),
    day.id,
  );
  // What a write queued a moment ago needs: the latest rows, not the render it was queued in.
  const latest = useRef({ groups, day });
  useEffect(() => {
    latest.current = { groups, day };
  });
  /** Writes to the day's exercises go out one at a time, each planned from the rows as the last one left them. */
  const writes = useRef<Promise<unknown>>(Promise.resolve());

  // A new line takes the focus once the tree that holds it has arrived.
  useEffect(() => {
    if (!focusAfter) return;
    const head = rows.findIndex((r) => r.kind === "head" && r.group.some((l) => l.id === focusAfter.lineId));
    if (head < 0) return;
    const firstSet = rows.findIndex((r, i) => i > head && r.kind === "set");
    const row = (SET_COLUMNS as readonly string[]).includes(focusAfter.col) && firstSet > head ? firstSet : head;
    grid.current?.querySelector<HTMLElement>(`[data-cell="${cellAt(row, focusAfter.col)}"]`)?.focus();
    void (async () => {
      await Promise.resolve();
      setFocusAfter(null);
    })();
  }, [focusAfter, rows]);

  const section = useRef<HTMLElement>(null);
  /** Puts the keyboard back on a row's W tag after a tag moved it: `selector` finds the row inside the exercise. */
  const focusRow = async (firstLineId: string, selector: string) => {
    await tick();
    grid.current?.querySelector<HTMLElement>(`tr[data-group="${firstLineId}"]${selector} input[type="checkbox"]`)?.focus();
  };
  const focusCell = (row: number, col: number | OptionalColumn) =>
    grid.current?.querySelector<HTMLElement>(`[data-cell="${cellAt(row, col)}"]`)?.focus();
  /** This day's "Add exercise" field: where Enter on the last row goes, to type the next line. */
  const addField = (card: Element | null = section.current) =>
    card?.querySelector<HTMLInputElement>("[data-add-line] input") ?? null;
  /**
   * Up from the first row and Down from the last carry on into the day card
   * above or below, same column -- one grid for the week, as in a sheet.
   * Into a day with no lines, Down lands on its "Add exercise" field.
   */
  const crossDays = (step: 1 | -1, col: number | OptionalColumn): boolean => {
    const here = section.current;
    const cards = [...(here?.closest("[data-week-days]")?.querySelectorAll<HTMLElement>("[data-day-card]") ?? [])];
    const other = here ? cards[cards.indexOf(here) + step] : undefined;
    if (!other) return false;
    const column = [...other.querySelectorAll<HTMLElement>(`[data-cell$="-${col}"]`)].filter(
      (el) => !(el as HTMLInputElement).disabled,
    );
    const target = (step === 1 ? column[0] : column.at(-1)) ?? (step === 1 ? addField(other) : null);
    if (!target) return false;
    target.focus();
    return true;
  };

  /**
   * Where a key sends the focus from an option's field. The option walks down
   * the lines that show it, as its column did; sideways leaves it, from its
   * edge, for the exercise on its left or warm-up on its right.
   */
  const moveInOption = (
    row: number,
    option: OptionalColumn,
    key: string,
    caret: { atStart: boolean; atEnd: boolean } = { atStart: true, atEnd: true },
  ): { row: number; col: number | OptionalColumn } | null => {
    const walk = (step: 1 | -1) => {
      for (let r = row + step; r >= 0 && r < rows.length; r += step) {
        if (grid.current?.querySelector(`[data-cell="${cellAt(r, option)}"]`)) return { row: r, col: option };
      }
      return null;
    };
    switch (key) {
      case "ArrowUp":
        return walk(-1);
      case "ArrowDown":
      case "Enter":
        return walk(1);
      case "ArrowLeft":
        return caret.atStart ? { row, col: 0 } : null;
      case "ArrowRight":
        return caret.atEnd ? { row, col: columnIndex("video") } : null;
      default:
        return null;
    }
  };

  const onKey = (event: React.KeyboardEvent<HTMLElement>, row: number, col: number | OptionalColumn) => {
    const target = event.currentTarget as HTMLInputElement;
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      // Moving an exercise (all its set rows), the one bulk edit a day needs before Order 20's.
      event.preventDefault();
      const from = rows[row]?.gi ?? -1;
      const to = event.key === "ArrowUp" ? from - 1 : from + 1;
      if (from < 0 || to < 0 || to >= groups.length) return;
      // A line still on its way has no id to put in an order.
      if (groups[from].some((l) => pendingOf(l.id)) || groups[to].some((l) => pendingOf(l.id))) return;
      const order = [...groups];
      [order[from], order[to]] = [order[to], order[from]];
      const ids = order.flat().filter((l) => !pendingOf(l.id)).map((l) => l.id);
      void run({ op: "reorder", level: "prescriptions", parentId: day.id, orderedIds: ids }).then(() =>
        setFocusAfter({ lineId: groups[from][0].id, col: typeof col === "number" ? GRID_COLUMNS[col] : col }),
      );
      return;
    }
    if (event.key === "Escape" && "value" in target) {
      target.value = target.defaultValue;
      target.blur();
      return;
    }
    const caret =
      typeof target.selectionStart === "number" && typeof target.value === "string"
        ? { atStart: target.selectionStart === 0, atEnd: target.selectionEnd === target.value.length }
        : undefined;
    const next =
      typeof col === "number"
        ? moveCell({ row, col }, event.key, { rows: rows.length, cols: GRID_COLUMNS.length }, caret, (r, c) =>
            (({ head: HEAD_CELLS, warm: NO_CELLS, set: SET_CELLS, add: NO_CELLS })[rows[r]?.kind ?? "add"] as ReadonlySet<number>).has(c) &&
            // A cell switched off (an RPE beside a fixed weight) cannot take the focus: step past it.
            !grid.current?.querySelector<HTMLInputElement>(`[data-cell="${r}-${c}"]:disabled`),
          )
        : moveInOption(row, col, event.key, caret);
    if (event.key === "Enter") {
      event.preventDefault();
      // Leaving the cell is what commits it. Enter on the last row goes on to
      // "Add exercise": type the line, Enter, type the next exercise.
      const add = next ? null : addField();
      if (next) focusCell(next.row, next.col);
      else if (add) add.focus();
      else target.blur();
      return;
    }
    if (next) {
      event.preventDefault();
      focusCell(next.row, next.col);
      return;
    }
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && crossDays(event.key === "ArrowDown" ? 1 : -1, col)) {
      event.preventDefault();
    }
  };

  const clearError = (key: string) =>
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });

  /** A cell's answer: the reason it was refused beside it, and the cell tinted saved or refused. */
  const settle = (key: string, failed: string | null, cell: Element | null) => {
    if (failed) {
      setErrors((prev) => ({ ...prev, [key]: failed }));
      setRefusals((prev) => ({ ...prev, [key]: (prev[key] ?? 0) + 1 }));
    }
    flash(cell, failed ? "failed" : "saved");
  };

  /**
   * Changes one exercise's rows. `build` is given the exercise's rows as the
   * last write left them and returns what they should become; the plan that
   * gets there is the fewest writes (`planGroup`), sent after any write
   * already on its way. Null from `build` means nothing to do.
   */
  const write = (
    firstLineId: string,
    build: (group: Prescription[]) => { sets: SetSpec[]; header: ReturnType<typeof headerOf> } | null,
  ): Promise<string | null> => {
    setCleared((prev) => {
      if (!(firstLineId in prev)) return prev;
      const next = { ...prev };
      delete next[firstLineId];
      return next;
    });
    const job = async (): Promise<string | null> => {
      const group = latest.current.groups.find((g) => g[0].id === firstLineId);
      const next = group ? build(group) : null;
      if (!group || !next) return null;
      const plan = planGroup(group, next.sets, next.header);
      const failed = await writeGroup(
        day.id,
        latest.current.day.prescriptions.map((l) => l.id),
        group,
        plan,
      );
      // The tree this write produced has to be on screen before the next one is planned.
      await tick();
      return failed;
    };
    const result = writes.current.then(job);
    writes.current = result.catch(() => null);
    return result;
  };

  /** Pause, backoff and video belong to the exercise: one write, to the line each one lives on. */
  const commitHeader = async (
    group: Prescription[],
    column: "pause" | "backoff" | "video",
    text: string,
    cell: Element | null,
  ) => {
    const first = group[0];
    const key = `${first.id}:${column}`;
    const result = commitCell(headerLine(group), column, text, exercises);
    if ("unchanged" in result) return;
    if ("error" in result || result.op.op !== "updatePrescription") {
      setErrors((prev) => ({ ...prev, [key]: "error" in result ? result.error : "That did not save." }));
      flash(cell, "failed");
      return;
    }
    clearError(key);
    const { pauseSeconds, backoff, videoRequired } = result.op;
    const failed = await write(first.id, (current) => ({
      sets: setRowsOf(current).map((r) => r.spec),
      header: {
        ...headerOf(current),
        ...(pauseSeconds !== undefined ? { pauseSeconds } : {}),
        ...(backoff !== undefined ? { backoff } : {}),
        ...(videoRequired !== undefined ? { videoRequired } : {}),
      },
    }));
    settle(key, failed, cell);
  };

  /** One set row's cell: that set alone changes, and the rows around it keep what they had. */
  const commitSet = async (
    row: Extract<GridRow, { kind: "set" }>,
    column: SetColumn,
    text: string,
    cell: Element | null,
  ) => {
    const first = row.group[0];
    const key = `${first.id}:set${row.set.index}:${column}`;
    // A whole line typed into one set (`3x5 @8`) has nowhere to go: say so.
    if ((column === "reps" || column === "load") && parseShorthand(text)) {
      setErrors((prev) => ({ ...prev, [key]: "One row is one set: type its reps or its load" }));
      flash(cell, "failed");
      return;
    }
    // The load cell shows the load without its RPE; the RPE cell shows the RPE.
    const virtual: Prescription = {
      ...row.set.line,
      setCount: 1,
      ...row.set.spec,
      ...(column === "load" ? { load: splitRpe(row.set.spec.load).load || null } : {}),
    };
    const result = commitCell(virtual, column, text, exercises);
    if ("unchanged" in result) return;
    if ("error" in result) {
      setErrors((prev) => ({ ...prev, [key]: result.error }));
      flash(cell, "failed");
      return;
    }
    let op = result.op;
    if (column === "load" && op.op === "updatePrescription" && op.load !== undefined) {
      // What was typed is the load part; the row keeps the RPE it had unless an
      // RPE was typed with it (`75% @8`, `@7`).
      const merged = mergeLoad(op.load, splitRpe(row.set.spec.load).rpe);
      if (!merged.ok) {
        setErrors((prev) => ({ ...prev, [key]: merged.reason }));
        flash(cell, "failed");
        return;
      }
      op = { ...op, load: merged.load ?? "" };
    }
    clearError(key);
    const failed = await write(first.id, (current) => {
      const sets = setRowsOf(current).map((r) => r.spec);
      if (row.set.index >= sets.length) return null;
      sets[row.set.index] = applySetOp(sets[row.set.index], op);
      return { sets, header: headerOf(current) };
    });
    settle(key, failed, cell);
  };

  /** "+ Set": a row after the last, copying it whole (reps, load, RPE, rest, note). */
  const addSet = (group: Prescription[]) =>
    write(group[0].id, (current) => {
      const sets = setRowsOf(current).map((r) => r.spec);
      return { sets: resizeSets(sets, sets.length + 1), header: headerOf(current) };
    });

  /** Takes one working set row away. An exercise keeps at least one. */
  const removeSet = (group: Prescription[], index: number) =>
    write(group[0].id, (current) => {
      const sets = setRowsOf(current).map((r) => r.spec);
      if (sets.length < 2 || index >= sets.length) return null;
      return { sets: sets.filter((_, i) => i !== index), header: headerOf(current) };
    });

  /** Takes one warm-up row away: the count on the first line drops by one. */
  const removeWarmup = (group: Prescription[]) =>
    write(group[0].id, (current) => {
      const header = dropWarmup(headerOf(current));
      return header ? { sets: setRowsOf(current).map((r) => r.spec), header } : null;
    });

  /**
   * The W tag on a working row. It becomes a warm-up and joins the block at
   * the top; a typed reps, load, RPE, rest or note on it is not kept, because
   * a warm-up is stored as a count and the logger reads no more than that, so
   * the strip above the rows says what was cleared.
   */
  const tagAsWarmup = async (group: Prescription[], index: number, n: number) => {
    const first = group[0].id;
    let cleared: string | null = null;
    const failed = await write(first, (current) => {
      const sets = setRowsOf(current).map((r) => r.spec);
      const next = tagWarmup(sets, headerOf(current), index);
      if (!next) return null;
      cleared = hasContent(sets[index]) ? `Set ${n} is now a warm-up. Its reps, load, RPE, rest and note were cleared.` : null;
      return next;
    });
    if (!failed && cleared) setCleared((prev) => ({ ...prev, [first]: cleared as string }));
    return failed;
  };

  /** The W tag taken off a warm-up row: a working set at the first working position, copying the set that was first. */
  const untagWarmupRow = (group: Prescription[]) =>
    write(group[0].id, (current) => untagWarmup(setRowsOf(current).map((r) => r.spec), headerOf(current)));

  const exerciseCell = (lineId: string) => grid.current?.querySelector(`tr[data-line="${lineId}"] > td`) ?? null;
  const swapExercise = async (group: Prescription[], exerciseId: string) => {
    if (exerciseId === group[0].exerciseId) return;
    let failed: string | null = null;
    for (const line of group) {
      failed = await editLine(line, { op: "updatePrescription", prescriptionId: line.id, exerciseId });
      if (failed) break;
    }
    flash(exerciseCell(group[0].id), failed ? "failed" : "saved");
  };

  const removeGroup = async (group: Prescription[]) => {
    const first = group[0];
    if (pendingOf(first.id)) {
      // No id yet: fade it now, remove it the moment it has one.
      cancelled.current.add(first.id);
      setPending((prev) => prev.map((p) => (p.key === first.id ? { ...p, status: "cancelled" } : p)));
      return;
    }
    const ids = group.map((l) => l.id);
    setLeavingLines((prev) => new Set([...prev, ...ids]));
    const failed = await writeGroup(day.id, [], group, { updates: [], removes: ids, adds: [], kept: [] }, true);
    if (!failed) return;
    // Refused: back it comes, where it was.
    const without = (prev: ReadonlySet<string>) => {
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    };
    setLeavingLines(without);
    setGone(without);
  };

  /** The + menu's "Add pause": the field appears, empty, with the keyboard in it. */
  const addOption = (group: Prescription[], option: OptionalColumn) => {
    setAdded((prev) => new Set(prev).add(`${group[0].id}:${option}`));
    setFocusAfter({ lineId: group[0].id, col: option });
  };

  /**
   * "Remove pause": the value goes (null, which is what no pause is) and the
   * field with it. The field stays up until that save lands, so a refusal
   * leaves the value where it was, in view, with the reason beside it.
   */
  const removeOption = async (group: Prescription[], option: OptionalColumn) => {
    const key = `${group[0].id}:${option}`;
    setAdded((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    clearError(key);
    await commitHeader(group, option, "", exerciseCell(group[0].id));
  };

  /** One option's field, under the exercise: its name, the cell, then what a rule means or why it was refused. */
  const optionField = (group: Prescription[], row: number, option: OptionalColumn, waiting: boolean) => {
    const line = headerLine(group);
    const gi = rows[row]?.gi ?? 0;
    const key = `${group[0].id}:${option}`;
    return (
      <div key={option} className="mt-1">
        <label className="flex items-center gap-2">
          <span className="w-16 flex-none font-mono text-label uppercase text-muted-2">{COLUMN_LABEL[option]}</span>
          <CellInput
            data-cell={cellAt(row, option)}
            aria-label={`${COLUMN_LABEL[option]}, line ${gi + 1}`}
            aria-invalid={errors[key] ? true : undefined}
            disabled={!editable || waiting}
            value={cellText(line, option)}
            onKeyDown={(e) => onKey(e, row, option)}
            onBlur={(e) => void commitHeader(group, option, e.target.value, e.currentTarget.closest("td"))}
            className={cn(
              "h-10 min-w-0 flex-1 rounded-control border bg-surface-2 px-2 text-action text-foreground tabular-nums transition-control focus:outline-none md:h-9 md:text-ui",
              errors[key] ? "border-danger-line" : "border-border focus:border-accent-line",
            )}
          />
        </label>
        {option === "backoff" && line.backoff ? (
          // Order 21: what the rule will do with today's top set.
          <span className="block px-1 pt-0.5 text-caption text-muted" data-kind="backoff">
            {describeBackoffCell(line.backoff)}
          </span>
        ) : null}
        {errors[key] ? (
          <span
            key={errors[key]}
            role="alert"
            className="block px-1 pt-0.5 text-caption text-danger-line motion-safe:animate-rise-in"
          >
            {errors[key]}
          </span>
        ) : null}
      </div>
    );
  };

  /**
   * "Add exercise". The line is in the grid at once, as a placeholder, with
   * the keyboard on its Sets cell: what is typed there is held (`queued`) and
   * sent once the server has given the line an id, never against a row that
   * does not exist. Claimed, the real row takes the placeholder's place --
   * the same element, so the focus and anything typed stay put. Refused, the
   * placeholder fades out and the error says why. docs/coach-motion.md.
   */
  const addLine = (exercise: Exercise) => {
    // The exercise's video default pre-ticks the box; the coach can untick it.
    const videoRequired = exercise.videoDefault ? true : undefined;
    // Typed once per variation per program: a new Tempo Bench line inherits
    // the last Tempo Bench line's reference lift. Sent only when there is one.
    const referenceExerciseId = referenceFor(exercise.id) ?? undefined;
    placeholders.current += 1;
    const key = `pending-${day.id}-${placeholders.current}`;
    const placeholder: Prescription = {
      id: key,
      programId: day.programId,
      weekId: day.weekId,
      dayId: day.id,
      exerciseId: exercise.id,
      position: Number.MAX_SAFE_INTEGER,
      setCount: 1,
      reps: null,
      repMax: null,
      load: null,
      loadKind: null,
      restSeconds: null,
      notes: null,
      backoff: null,
      videoRequired: videoRequired ?? false,
      referenceExerciseId: referenceExerciseId ?? null,
      warmupSets: null,
      pauseSeconds: null,
      updatedAt: "",
    };
    setPending((prev) => [...prev, { key, line: placeholder, status: "saving" }]);
    setFocusAfter({ lineId: key, col: "reps" });

    const claim = (rowId: string, line: Prescription | null): ProgramOpInput[] => {
      setPending((prev) => prev.filter((p) => p.key !== key));
      const typed = queued.current.get(key);
      queued.current.delete(key);
      if (cancelled.current.has(key)) {
        setGone((prev) => new Set(prev).add(rowId));
        return [];
      }
      setAliases((prev) => new Map(prev).set(rowId, key));
      if (!line || !typed) return [];
      // Each held cell as the cell would have sent it, one on top of the other.
      const edits: ProgramOpInput[] = [];
      const refusals: Record<string, string> = {};
      let current = line;
      for (const [column, text] of typed) {
        const result = commitCell(current, column, text, exercises);
        if ("op" in result) {
          edits.push(result.op);
          current = applyLineOp(current, result.op);
        } else if ("error" in result) {
          refusals[`${rowId}:${column}`] = result.error;
        }
      }
      if (Object.keys(refusals).length) setErrors((prev) => ({ ...prev, ...refusals }));
      return edits;
    };

    adding.current = adding.current.then(async () => {
      const rowId = await insertLine(
        {
          op: "addPrescription",
          dayId: day.id,
          exerciseId: exercise.id,
          setCount: 1,
          videoRequired,
          referenceExerciseId,
        },
        claim,
      );
      if (rowId === null) {
        queued.current.delete(key);
        // Already faded if it was cancelled; otherwise it fades now.
        if (cancelled.current.delete(key)) setPending((prev) => prev.filter((p) => p.key !== key));
        else setPending((prev) => prev.map((p) => (p.key === key ? { ...p, status: "refused" } : p)));
        return;
      }
      if (cancelled.current.delete(key)) {
        await run({ op: "removePrescription", prescriptionId: rowId });
        return;
      }
      // Saved: the row's exercise cell says so, once the real row has rendered.
      requestAnimationFrame(() => flash(exerciseCell(rowId), "saved"));
    });
  };

  return (
    <section
      ref={section}
      id={`day-${day.id}`}
      data-day-card
      aria-label={title}
      // Focusable from script only: where the calendar lands a day with no line to focus.
      tabIndex={-1}
      aria-busy={leaving || undefined}
      className={cn(
        "flash-host flex flex-col gap-3 rounded-card border border-border bg-surface p-3 focus-visible:outline-2 focus-visible:outline-accent-line md:p-4",
        leaving ? "pointer-events-none animate-dim" : arrived && "motion-safe:animate-rise-in",
      )}
    >
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div
          className="flex items-center gap-1"
          onKeyDown={(e) => {
            // As a line moves in the grid: Alt+Up/Down on the day's name.
            if (!onMove || !e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
            if ((e.target as Element).closest('[role="menu"]')) return;
            e.preventDefault();
            onMove(e.key === "ArrowUp" ? -1 : 1);
          }}
        >
          <InlineText
            label={`${title} name`}
            value={day.label ?? ""}
            placeholder={`Day ${index + 1}`}
            disabled={!editable}
            className="text-title font-semibold"
            onCommit={(label) => run({ op: "updateDay", dayId: day.id, label })}
          />
          {editable ? (
            <Menu
              label={`${title} actions`}
              disabled={busy}
              className="max-md:[&>button]:size-10"
              items={[...(actions?.(title) ?? []), { label: `Remove ${title}`, tone: "danger", onSelect: () => setRemoving(true) }]}
            />
          ) : null}
        </div>
        {template ? null : (
          // The day's date is its weekday in its week. A day dated outside
          // its week (the old per-day picker) shows where it is and moves
          // only when a weekday is picked. On a phone the seven chips share
          // the card's width equally, so the row never outgrows 360px.
          <div
            role="group"
            aria-label={`${title} weekday`}
            className="grid w-full grid-cols-7 gap-1 md:flex md:w-auto md:items-center"
          >
            {WEEKDAYS.map((name, weekday) => {
              const on = placement.kind === "on" && placement.weekday === weekday;
              return (
                <button
                  key={name}
                  type="button"
                  aria-pressed={on}
                  disabled={!editable || busy || !anchor}
                  onClick={() => {
                    if (!anchor || on) return;
                    void run({ op: "updateDay", dayId: day.id, scheduledOn: scheduledOnFor(anchor, weekIndex, weekday) });
                  }}
                  className={cn(
                    "h-10 min-w-0 rounded-chip px-0 text-caption transition-control press md:h-7 md:min-w-10 md:px-2",
                    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line",
                    on ? "bg-accent-fill font-bold text-on-accent" : "border border-border text-muted disabled:text-muted-2",
                  )}
                >
                  {name}
                </button>
              );
            })}
          </div>
        )}
        {template ? null : (
          <span className={cn("text-ui", placement.kind === "off" ? "text-danger-line" : "text-muted")}>
            {placement.kind === "undated"
              ? anchor
                ? "No date"
                : "Set a start date to date it"
              : placement.kind === "off"
                ? `${dayDateLabel(day.scheduledOn)} · outside this week`
                : dayDateLabel(day.scheduledOn)}
          </span>
        )}
        {logged ? <span className="text-caption font-semibold text-success">Logged</span> : null}
      </header>
      {removing ? (
        <ConfirmStrip
          label={`Remove ${title}`}
          disabled={busy}
          onCancel={() => setRemoving(false)}
          onConfirm={async () => {
            setLeaving(true);
            if ((await run({ op: "removeDay", dayId: day.id })) === null) setLeaving(false);
          }}
        />
      ) : null}

      {/* md and up, a sheet that scrolls sideways when it must. Below md each
          row is a twelve-column grid card instead (PHONE_CELL), headers hidden
          and each cell carrying its own label; the cells keep their order, so
          Tab, the arrows and data-cell all work as on desktop. */}
      <div className="md:overflow-x-auto">
      <table className="block w-full border-collapse text-ui md:table md:min-w-[54rem]">
        <thead className="max-md:hidden">
          <tr className="text-left font-mono text-label uppercase text-muted-2">
            {GRID_COLUMNS.map((column) => (
              <th key={column} scope="col" className="px-1 pb-1 font-normal">
                {headerLabel(column)}
              </th>
            ))}
            <th aria-label="Actions" />
          </tr>
        </thead>
        <tbody ref={grid} className="block md:table-row-group">
          {rows.map((r, row) => {
            const { group, gi } = r;
            const first = group[0];
            const name = names.get(first.exerciseId) ?? "Exercise";
            const waiting = pendingOf(first.id);
            const out = group.some((l) => leavingLines.has(l.id)) || (waiting !== null && waiting.status !== "saving");
            const fade = (e: React.AnimationEvent<HTMLElement>) => {
              if (!out || e.target !== e.currentTarget || r.kind !== "head") return;
              if (waiting?.status === "refused") setPending((prev) => prev.filter((p) => p.key !== first.id));
              else if (!waiting) setGone((prev) => new Set([...prev, ...group.map((l) => l.id)]));
            };

            if (r.kind === "add") {
              return (
                <tr
                  key={r.key}
                  data-add-set={first.id}
                  aria-hidden={out || undefined}
                  className={cn("align-top", "max-md:block max-md:py-1.5", out && "pointer-events-none animate-row-out")}
                >
                  <td colSpan={8} className="px-0 pb-1 pt-0.5 md:px-1">
                    {editable ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-label={`Add set to ${name}`}
                        disabled={waiting !== null || out}
                        onClick={() => void addSet(group)}
                        className="max-md:h-10"
                      >
                        + Set
                      </Button>
                    ) : null}
                  </td>
                </tr>
              );
            }

            if (r.kind === "warm") {
              const n = r.at + 1;
              const note = r.at === 0 ? cleared[first.id] : undefined;
              return (
                <tr
                  key={r.key}
                  data-line={first.id}
                  data-group={first.id}
                  data-warmup={n}
                  aria-label={`${title} line ${gi + 1}: ${name}, set ${n}, warm-up`}
                  aria-hidden={out || undefined}
                  className={cn(
                    "align-top",
                    "max-md:grid max-md:grid-cols-12 max-md:gap-x-2 max-md:gap-y-2 max-md:py-1.5",
                    out ? "pointer-events-none animate-row-out" : lineArrived(r.key) && "animate-fade-in",
                  )}
                >
                  <td className="flash-host col-span-8 px-0 md:w-48 md:px-1 md:py-0.5">
                    <SetLabel n={n}>
                      <WarmupChip
                        label={`${name} set ${n} warm-up`}
                        checked
                        disabled={!editable || out || waiting !== null}
                        onChange={async () => {
                          const failed = await untagWarmupRow(group);
                          if (!failed) await focusRow(first.id, `[data-set="${warmupCount(group)}"]`);
                        }}
                      />
                    </SetLabel>
                  </td>
                  <td colSpan={5} className="col-span-12 px-0 md:px-1 md:py-0.5">
                    {note ? (
                      <p role="status" className="px-2 pt-1 text-caption text-foreground max-md:pt-0">
                        {note}
                      </p>
                    ) : null}
                    {r.at === 0 ? <p className="px-2 pt-1 text-caption text-muted max-md:pt-0">{WARMUP_HINT}</p> : null}
                  </td>
                  <td aria-hidden="true" className="max-md:hidden" />
                  <td className="flash-host col-span-4 col-start-9 row-start-1 px-0 md:w-20 md:px-1 md:py-0.5">
                    {editable ? (
                      <div className="flex items-start justify-end">
                        <button
                          type="button"
                          aria-label={`Remove ${name} set ${n}`}
                          disabled={out || waiting !== null}
                          onClick={() => void removeWarmup(group)}
                          className="h-10 min-w-10 rounded-control px-2 text-muted transition-control press hover:bg-surface-2 hover:text-foreground focus-visible:bg-surface-2 focus-visible:text-foreground disabled:opacity-40 md:h-9 md:min-w-0"
                        >
                          ×
                        </button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              );
            }

            if (r.kind === "set") {
              const { set } = r;
              const warmups = warmupCount(group);
              const n = warmups + set.index + 1;
              const line = set.line;
              const loadKind = describeLoad(
                set.spec.load,
                set.spec.referenceExerciseId ? (names.get(set.spec.referenceExerciseId) ?? "another lift") : null,
              );
              const preview = previewFor(line, day);
              const setCount = totalSets(group);
              const rpeOff = rpeBlockedReason(set.spec.load);
              return (
                <tr
                  key={r.key}
                  data-line={line.id}
                  data-group={first.id}
                  data-set={n}
                  aria-label={`${title} line ${gi + 1}: ${name}, set ${n}`}
                  aria-hidden={out || undefined}
                  onAnimationEnd={fade}
                  className={cn(
                    "align-top",
                    "max-md:grid max-md:grid-cols-12 max-md:gap-x-2 max-md:gap-y-2 max-md:py-1.5",
                    out ? "pointer-events-none animate-row-out" : lineArrived(r.key) && "animate-fade-in",
                  )}
                >
                  <td className="flash-host col-span-8 px-0 md:w-48 md:px-1 md:py-0.5">
                    <SetLabel n={n}>
                      <WarmupChip
                        label={`${name} set ${n} warm-up`}
                        checked={false}
                        // An exercise keeps one working set: the last one cannot become a warm-up.
                        disabled={!editable || out || waiting !== null || setCount < 2}
                        title={setCount < 2 ? "An exercise keeps one working set" : WARMUP_HINT}
                        onChange={async () => {
                          const failed = await tagAsWarmup(group, set.index, n);
                          if (!failed) await focusRow(first.id, `[data-warmup="${warmups + 1}"]`);
                        }}
                      />
                    </SetLabel>
                  </td>
                  {SET_COLUMNS.map((column) => {
                    const col = columnIndex(column);
                    const key = `${first.id}:set${set.index}:${column}`;
                    const split = splitRpe(set.spec.load);
                    const text =
                      column === "reps"
                        ? formatRepsCell(set.spec.reps, set.spec.repMax)
                        : column === "rest"
                          ? formatRestCell(set.spec.restSeconds)
                          : column === "load"
                            ? split.load
                            : column === "rpe"
                              ? split.rpe === null
                                ? ""
                                : String(split.rpe)
                              : (set.spec.notes ?? "");
                    const off = column === "rpe" ? rpeOff : null;
                    const reasonId = `${key}-why`.replace(/[^A-Za-z0-9_-]/g, "-");
                    return (
                      <td
                        key={column}
                        data-label={headerLabel(column)}
                        className={cn(
                          "flash-host px-0 md:px-1 md:py-0.5",
                          PHONE_CELL,
                          PHONE_SPAN_SET[column],
                          column === "reps" || column === "rpe" || column === "rest" ? "md:w-16" : "",
                          column === "load" ? "md:w-64" : "",
                        )}
                      >
                        <CellInput
                          data-cell={`${row}-${col}`}
                          aria-label={`${name} set ${n} ${SET_WORD[column]}`}
                          aria-invalid={errors[key] ? true : undefined}
                          aria-describedby={off ? reasonId : undefined}
                          title={off ?? undefined}
                          disabled={!editable || off !== null}
                          value={text}
                          // The reference is part of what the load cell shows, so
                          // `70% of bench` over a stored `70%` puts the cell back.
                          revision={`${refusals[key] ?? 0}${column === "load" ? `${set.spec.referenceExerciseId ?? ""}|${set.spec.load ?? ""}` : ""}`}
                          onKeyDown={(e) => onKey(e, row, col)}
                          onBlur={(e) => {
                            // No id yet: held, and sent the moment there is one.
                            if (waiting) {
                              const held = queued.current.get(line.id) ?? new Map();
                              held.set(column, e.target.value);
                              queued.current.set(line.id, held);
                              return;
                            }
                            void commitSet(r, column, e.target.value, e.currentTarget.closest("td"));
                          }}
                          className={cn(
                            "h-10 w-full rounded-control border bg-surface-2 px-2 text-action text-foreground tabular-nums transition-control focus:outline-none disabled:opacity-50 md:h-9 md:text-ui",
                            errors[key] ? "border-danger-line" : "border-border focus:border-accent-line",
                          )}
                        />
                        {off ? (
                          <span id={reasonId} className="sr-only">
                            {off}
                          </span>
                        ) : null}
                        {column === "load" && loadKind.label ? (
                          // What the typing landed as. The bare-8 and 75%% cases
                          // are caught here or not at all. An empty cell says
                          // nothing: what it takes is in the column header.
                          <span className="block px-1 pt-0.5 text-caption text-muted" data-kind={loadKind.kind ?? "none"}>
                            {loadKind.label}
                          </span>
                        ) : null}
                        {column === "load" ? (
                          // What the athlete will get: the kilos and the max
                          // behind them, or why there are none -- said here,
                          // where the coach can still set the max.
                          <LoadPreviewLine preview={preview} athleteId={athleteId} editable={editable} onMaxAdded={onMaxAdded} />
                        ) : null}
                        {errors[key] ? (
                          <span
                            key={errors[key]}
                            role="alert"
                            className="block px-1 pt-0.5 text-caption text-danger-line motion-safe:animate-rise-in"
                          >
                            {errors[key]}
                          </span>
                        ) : null}
                      </td>
                    );
                  })}
                  <td aria-hidden="true" className="max-md:hidden" />
                  <td className="flash-host col-span-4 col-start-9 row-start-1 px-0 md:w-20 md:px-1 md:py-0.5">
                    {editable ? (
                      <div className="flex items-start justify-end">
                        <button
                          type="button"
                          aria-label={`Remove ${name} set ${n}`}
                          // An exercise keeps at least one working set.
                          disabled={out || waiting !== null || setCount < 2}
                          onClick={() => void removeSet(group, set.index)}
                          className="h-10 min-w-10 rounded-control px-2 text-muted transition-control press hover:bg-surface-2 hover:text-foreground focus-visible:bg-surface-2 focus-visible:text-foreground disabled:opacity-40 md:h-9 md:min-w-0"
                        >
                          ×
                        </button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              );
            }

            const head = headerLine(group);
            return (
              <tr
                // A claimed line keeps its placeholder's key, so it is the same row.
                key={r.key}
                data-line={first.id}
                aria-label={`${title} line ${gi + 1}: ${name}`}
                aria-busy={waiting?.status === "saving" || undefined}
                aria-hidden={out || undefined}
                onAnimationEnd={fade}
                className={cn(
                  "align-top",
                  "max-md:grid max-md:grid-cols-12 max-md:gap-x-2 max-md:gap-y-2 max-md:border-t max-md:border-border max-md:py-3 max-md:first:border-t-0 max-md:first:pt-0",
                  "md:border-t md:border-border md:first:border-t-0",
                  // Rows fade rather than slide: a table row is the one
                  // box a transform does not reliably move.
                  out ? "pointer-events-none animate-row-out" : lineArrived(r.key) && "animate-fade-in",
                )}
              >
                <td className="flash-host col-span-8 px-0 md:w-48 md:px-1 md:py-0.5">
                  {swapping === first.id ? (
                    // Escape with the list already shut, or leaving the field,
                    // backs out of the swap with the line as it was; picking
                    // one puts the keyboard back on the exercise cell.
                    <div
                      className="max-md:[&_input]:text-action"
                      onKeyDown={(e) => {
                        if (e.key !== "Escape" || e.currentTarget.querySelector('[aria-expanded="true"]')) return;
                        e.preventDefault();
                        setSwapping(null);
                        setFocusAfter({ lineId: first.id, col: "exercise" });
                      }}
                      onBlur={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setSwapping(null);
                      }}
                    >
                    <ExerciseTypeahead
                      exercises={exercises}
                      limit={exercises.length || undefined}
                      label={`Exercise for line ${gi + 1}`}
                      placeholder={name}
                      autoFocus
                      onSelect={async (exercise) => {
                        setSwapping(null);
                        setFocusAfter({ lineId: first.id, col: "exercise" });
                        await swapExercise(group, exercise.id);
                      }}
                      onCreate={async (typed) => {
                        setSwapping(null);
                        setFocusAfter({ lineId: first.id, col: "exercise" });
                        const created = await createExercise(typed);
                        if (created) await swapExercise(group, created.id);
                      }}
                    />
                    </div>
                  ) : (
                    <button
                      type="button"
                      data-cell={`${row}-0`}
                      // Swapping the exercise of a line with no id would have nothing to write to.
                      disabled={!editable || waiting !== null}
                      onClick={() => setSwapping(first.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === "F2") {
                          e.preventDefault();
                          setSwapping(first.id);
                          return;
                        }
                        onKey(e, row, 0);
                      }}
                      className="h-10 w-full truncate rounded-control px-2 text-left text-action font-semibold transition-control hover:bg-surface-2 focus:outline-2 focus:outline-accent-line md:h-9 md:text-ui"
                    >
                      {name}
                      {waiting ? <span className="ml-2 text-caption font-normal text-muted-2">saving</span> : null}
                    </button>
                  )}
                  {OPTIONAL_COLUMNS.map((option) =>
                    optionShown(head, option, added.has(`${first.id}:${option}`))
                      ? optionField(group, row, option, waiting !== null)
                      : null,
                  )}
                </td>
                {GRID_COLUMNS.slice(1).map((column, offset) => {
                  const col = offset + 1;
                  if (!HEAD_CELLS.has(col)) return <td key={column} aria-hidden="true" className="max-md:hidden" />;
                  return (
                    <td
                      key={column}
                      data-label={COLUMN_LABEL[column]}
                      className={cn("flash-host px-0 md:px-1 md:py-0.5", PHONE_CELL, PHONE_SPAN[column], "md:w-16")}
                    >
                      {/* A toggle, not a typed cell: Space flips it; arrows and
                          Enter walk the grid like every other cell. */}
                      <input
                        type="checkbox"
                        data-cell={`${row}-${col}`}
                        aria-label={`Video required, line ${gi + 1}`}
                        disabled={!editable || waiting !== null}
                        checked={head.videoRequired}
                        onChange={(e) => void commitHeader(group, "video", e.target.checked ? "Yes" : "No", e.currentTarget.closest("td"))}
                        onKeyDown={(e) => onKey(e, row, col)}
                        className="mt-2 size-6 accent-accent-fill focus:outline-2 focus:outline-accent-line md:mx-3 md:mt-2.5 md:size-4"
                      />
                      {errors[`${first.id}:${column}`] ? (
                        <span
                          key={errors[`${first.id}:${column}`]}
                          role="alert"
                          className="block px-1 pt-0.5 text-caption text-danger-line motion-safe:animate-rise-in"
                        >
                          {errors[`${first.id}:${column}`]}
                        </span>
                      ) : null}
                    </td>
                  );
                })}
                {/* Phone: top right of the card, beside the exercise. */}
                <td className="flash-host col-span-4 col-start-9 row-start-1 px-0 md:w-20 md:px-1 md:py-0.5">
                  {editable ? (
                    <div className="flex items-start justify-end">
                      <Menu
                        label={`Options for line ${gi + 1}`}
                        glyph="+"
                        float
                        disabled={out || waiting !== null}
                        className="[&>button]:size-9 max-md:[&>button]:size-10"
                        items={OPTIONAL_COLUMNS.map((option) => {
                          const word = COLUMN_LABEL[option].toLowerCase();
                          return optionShown(head, option, added.has(`${first.id}:${option}`))
                            ? { label: `Remove ${word}`, onSelect: () => void removeOption(group, option) }
                            : { label: `Add ${word}`, onSelect: () => addOption(group, option) };
                        })}
                      />
                      <button
                        type="button"
                        aria-label={`Remove line ${gi + 1}`}
                        disabled={out}
                        onClick={() => void removeGroup(group)}
                        className="h-10 min-w-10 rounded-control px-2 text-muted transition-control press hover:bg-surface-2 hover:text-foreground focus-visible:bg-surface-2 focus-visible:text-foreground md:h-9 md:min-w-0"
                      >
                        ×
                      </button>
                    </div>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>

      {editable ? (
        <div className="max-w-sm max-md:[&_input]:text-action" data-add-line>
          <ExerciseTypeahead
            exercises={exercises}
            limit={exercises.length || undefined}
            label={`Add exercise to ${title}`}
            placeholder="Type an exercise to add a line"
            clearOnSelect
            dismissible
            onSelect={(exercise) => void addLine(exercise)}
            onCreate={async (typed) => {
              const created = await createExercise(typed);
              if (created) await addLine(created);
            }}
          />
        </div>
      ) : null}

      {/* Prose, so room for it: three lines to start, growing with the text.
          Enter is a new line; leaving the field (or Ctrl/Cmd+Enter) saves. */}
      <InlineTextArea
        label={`${title} note`}
        value={day.notes ?? ""}
        placeholder="A note for the athlete, shown under Today's card"
        disabled={!editable}
        minRows={3}
        multiline
        framed
        className="w-full px-2 py-1.5 text-action md:text-ui"
        onCommit={(notes) => run({ op: "updateDay", dayId: day.id, notes })}
      />
    </section>
  );
}

/**
 * The week's dates and where it stands. When Publish or Unpublish changes the
 * state under the coach, the line rises in again with its new word; on a
 * switch to another week (keyed by the caller) it is simply there.
 */
function WeekMeta({ range, state }: { range: string; state: keyof typeof STATE_WORD | null }) {
  const changed = useChanged(state);
  return (
    <p key={state ?? ""} className={cn("m-0 text-ui text-muted", changed && "motion-safe:animate-rise-in")}>
      {range} · {state ? STATE_WORD[state] : ""}
    </p>
  );
}

/** The editor's shape while the tree loads: header, outline, two day cards. */
function EditorSkeleton() {
  return (
    <div className="flex min-h-full flex-col" aria-busy>
      <div className="flex flex-col gap-2 border-b border-border px-4 pt-4 pb-4 md:px-6 md:pt-5">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-8 w-[min(20rem,100%)]" />
        <Skeleton className="h-4 w-56" />
      </div>
      <div className="flex flex-1 flex-col md:flex-row">
        <div className="flex w-full flex-none flex-col gap-2 border-b border-border px-4 py-4 md:w-56 md:border-r md:border-b-0 md:py-5 md:pr-3 md:pl-4">
          <Skeleton className="h-6 w-32" />
          {[0, 1, 2, 3].map((n) => (
            <Skeleton key={n} className="h-10 w-full" />
          ))}
        </div>
        <div className="flex flex-1 flex-col gap-6 px-4 py-4 md:px-6 md:py-5">
          <Skeleton className="h-7 w-[min(18rem,100%)]" />
          {[0, 1].map((n) => (
            <div key={n} className="flex flex-col gap-3 rounded-card border border-border bg-surface p-3 md:p-4">
              <Skeleton className="h-6 w-48" />
              {[0, 1, 2, 3].map((r) => (
                <Skeleton key={r} className="h-9 w-full" />
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
