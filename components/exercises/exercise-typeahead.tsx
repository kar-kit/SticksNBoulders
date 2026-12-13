"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { TextField } from "@/components/ui/input";
import {
  defaultExercises,
  isNewExercise,
  rankExercises,
  tierFor,
  MAX_RESULTS,
  type Exercise,
} from "@/lib/exercises/match";
import { isCardioExercise } from "@/lib/exercises/kind";

/**
 * Choosing an exercise by typing its name.
 *
 * Ruairi's complaint number two, directly: RTS made him hunt through a tree for
 * a lift he could have spelled. So there is no tree, no dropdown of the whole
 * library, and no step between typing and having the thing you typed -- a name
 * the library does not hold is created on the spot.
 *
 * It ships to both surfaces, which is why it is a full combobox rather than a
 * list of tappable rows. The athlete meets it at 390pt with a thumb, so every
 * option is a 52px target; Ruairi meets it in the Program Editor at 1440 with
 * his hands on the keyboard, so arrows move, Enter selects and Escape dismisses
 * without anything being touched. Building one of those and retrofitting the
 * other at Order 19 would mean rewriting it.
 *
 * On the coach side only (the `coach:` variant, globals.css), the list pops
 * open from the field and the active option's accent rule follows the arrow
 * keys, so a coach typing fast can see where Enter will land without reading
 * every row. The athlete's logger renders exactly as before: none of those
 * classes match outside the coach shell. docs/coach-motion.md.
 */

export interface ExerciseTypeaheadProps {
  exercises: readonly Exercise[];
  onSelect: (exercise: Exercise) => void;
  /**
   * Called with a name the library does not hold. Omit to forbid creation --
   * the coach's Program Editor may want that; the athlete's logger never does.
   */
  onCreate?: (name: string) => void;
  /**
   * Called with a new name the athlete wants as a cardio exercise (F23): a
   * second create option, "Add as cardio", under the first. Omit for no
   * such option -- the Program Editor does not offer it.
   */
  onCreateCardio?: (name: string) => void;
  placeholder?: string;
  /** `lg` is the 56px field. Default `md` matches every other field at 48px. */
  size?: "md" | "lg";
  label?: string;
  autoFocus?: boolean;
  /** Shown under the field while the library is still loading or failed. */
  hint?: string | null;
  /**
   * Empties the field after a choice instead of leaving the name in it.
   *
   * Right for a field whose job is "add another" -- the logger, where the next
   * thing an athlete does is add a second exercise. Wrong for a picker that
   * holds a value, which is what the Program Editor needs.
   */
  clearOnSelect?: boolean;
  /**
   * An "add another" field that can be backed out of: Escape closes the list
   * AND clears the field, and an x button inside it does the same by pointer
   * ("Close exercise search"). Off by default, so the logger and the swap
   * picker keep their existing Escape (close the list, keep what was typed).
   * Closing on a click outside, on blur and on Tab is not behind this flag:
   * a list with no way out was a bug everywhere it appeared.
   */
  dismissible?: boolean;
  limit?: number;
}

type Option =
  | { kind: "exercise"; exercise: Exercise }
  | { kind: "create"; name: string; cardio?: boolean };

export function ExerciseTypeahead({
  exercises,
  onSelect,
  onCreate,
  onCreateCardio,
  placeholder = "Type an exercise",
  size = "md",
  label = "Exercise",
  autoFocus = false,
  hint = null,
  limit = MAX_RESULTS,
  clearOnSelect = false,
  dismissible = false,
}: ExerciseTypeaheadProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  /** A press that began on the list: the blur it may cause must not close the list before the click lands. */
  const pressing = useRef(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const baseId = useId();
  const listId = `${baseId}-list`;

  const options = useMemo<Option[]>(() => {
    const trimmed = query.trim();
    // An empty field is where the athlete starts. Showing nothing there reads
    // as a broken screen, so it offers their own exercises first.
    const ranked = trimmed ? rankExercises(trimmed, exercises, limit) : [];
    const matches = trimmed ? ranked.map((m) => m.exercise) : defaultExercises(exercises, limit);

    const list: Option[] = matches.map((exercise) => ({ kind: "exercise", exercise }));

    // "rdl" is not an exercise anybody wants in their library, it is how
    // Romanian Deadlift gets typed. Offering to create one is offering a junk
    // row a single mis-tap away, so a query that matched something by its
    // initials never offers creation.
    //
    // A typo does, though. "bech press" might be a real lift this athlete
    // does, the right match sits directly above it, and being unable to add
    // something is the failure that sends a coach back to a spreadsheet.
    // Checked against the whole library, not against `ranked` -- that list is
    // capped for display, and a suppression rule that depended on the cap
    // would quietly stop working as the library grew.
    const abbreviation = Boolean(trimmed) && exercises.some((e) => tierFor(trimmed, e) === "acronym");

    if (onCreate && trimmed && !abbreviation && isNewExercise(trimmed, exercises)) {
      // Last, never first. Selecting an existing lift is the common case, and
      // a create option under the thumb would split a lift's history in two.
      list.push({ kind: "create", name: trimmed });
      // F23: the same new name, as cardio. After the plain create, so the
      // first create a thumb meets is still the one it always was.
      if (onCreateCardio) list.push({ kind: "create", name: trimmed, cardio: true });
    }
    return list;
  }, [query, exercises, limit, onCreate, onCreateCardio]);

  const clamped = Math.min(activeIndex, Math.max(0, options.length - 1));

  const choose = (option: Option | undefined) => {
    if (!option) return;
    if (option.kind === "exercise") {
      setQuery(clearOnSelect ? "" : option.exercise.name);
      onSelect(option.exercise);
    } else {
      setQuery(clearOnSelect ? "" : option.name);
      if (option.cardio) onCreateCardio?.(option.name);
      else onCreate?.(option.name);
    }
    setOpen(false);
    setActiveIndex(0);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      const step = event.key === "ArrowDown" ? 1 : -1;
      // Wraps, so holding one arrow key always reaches everything.
      setActiveIndex((index) => {
        const next = Math.min(index, options.length - 1) + step;
        if (next < 0) return options.length - 1;
        if (next >= options.length) return 0;
        return next;
      });
      return;
    }
    if (event.key === "Enter") {
      if (!open || options.length === 0) return;
      event.preventDefault();
      choose(options[clamped]);
      return;
    }
    if (event.key === "Tab") {
      // Tab moves on, and the list does not come with it.
      setOpen(false);
      setActiveIndex(0);
      return;
    }
    if (event.key === "Escape") {
      // Dismisses the list. Nothing is chosen by backing out of a list. A
      // dismissible field also empties, and keeps the focus where it was.
      if (dismissible && (open || query)) {
        event.preventDefault();
        setQuery("");
      }
      setOpen(false);
      setActiveIndex(0);
    }
  };

  /** The x: empty the field and shut the list, and let go of the focus so it does not reopen. */
  const dismiss = () => {
    setQuery("");
    setOpen(false);
    setActiveIndex(0);
    input.current?.blur();
  };

  const showList = open && options.length > 0;

  // A press anywhere outside the field and its list closes the list. Blur
  // alone is not enough: a tap on a non-focusable part of the page does not
  // always move the focus (iOS), so the pointer is watched while it is open.
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (root.current && event.target instanceof Node && root.current.contains(event.target)) return;
      setOpen(false);
      setActiveIndex(0);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  // A list that scrolls has to follow the keyboard: arrowing past the last
  // visible row would otherwise move the highlight out of sight.
  useEffect(() => {
    if (!showList) return;
    document.getElementById(`${baseId}-option-${clamped}`)?.scrollIntoView?.({ block: "nearest" });
  }, [showList, clamped, baseId]);

  return (
    <div
      ref={root}
      className="flex w-full flex-col gap-1.5"
      onBlur={(event) => {
        // Focus leaving the field and its list altogether: Tab, Shift+Tab,
        // a click on another control. A press that began on the list is
        // finishing a choice, not leaving.
        if (pressing.current || event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setFocused(false);
        setOpen(false);
        setActiveIndex(0);
      }}
    >
      <div className="relative">
      <TextField
        ref={input}
        size={size}
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-label={label}
        aria-activedescendant={showList ? `${baseId}-option-${clamped}` : undefined}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="words"
        spellCheck={false}
        placeholder={placeholder}
        autoFocus={autoFocus}
        value={query}
        className={dismissible ? "pr-11" : undefined}
        active={showList}
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
          setActiveIndex(0);
        }}
        onFocus={() => {
          setFocused(true);
          setOpen(true);
        }}
        // Back into a field that kept its focus (after Escape) opens it again.
        onClick={() => setOpen(true)}
        onKeyDown={onKeyDown}
      />
      {dismissible && (focused || query) ? (
        <button
          type="button"
          aria-label="Close exercise search"
          // Not a stop on the Tab path: Escape is the keyboard's way out and
          // Tab must go straight on. A press must not blur the field first.
          tabIndex={-1}
          onMouseDown={(event) => event.preventDefault()}
          onClick={dismiss}
          className="absolute right-1 top-1/2 flex size-10 -translate-y-1/2 items-center justify-center rounded-control text-muted transition-control hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent-line"
        >
          <span aria-hidden="true">&times;</span>
        </button>
      ) : null}
      </div>

      {hint ? <p className="m-0 text-label text-muted-2">{hint}</p> : null}

      {showList ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={`${label} results`}
          // A press on the list (its scrollbar, a row's padding) must not
          // take the focus off the field, nor count as leaving it.
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={() => {
            pressing.current = true;
            const release = () => setTimeout(() => (pressing.current = false), 0);
            document.addEventListener("pointerup", release, { once: true });
            document.addEventListener("pointercancel", release, { once: true });
          }}
          // Scrolls rather than clips: a library longer than the list was
          // unreachable by browsing, only by typing. Capped at half the
          // viewport so the page under it stays in view.
          className={cn(
            "m-0 flex max-h-[min(24rem,50vh)] list-none flex-col overflow-y-auto overscroll-contain rounded-control border border-border bg-surface p-0",
            "coach:origin-top coach:motion-safe:animate-pop-in",
          )}
        >
          {options.map((option, index) => {
            const active = index === clamped;
            const key =
              option.kind === "create" ? `create${option.cardio ? "-cardio" : ""}:${option.name}` : option.exercise.id;
            return (
              <li key={key} className="contents">
                <button
                  type="button"
                  id={`${baseId}-option-${index}`}
                  role="option"
                  // Reached with the arrows and Enter, never with Tab: Tab
                  // moves on past the field, it does not walk the rows.
                  tabIndex={-1}
                  aria-selected={active}
                  aria-label={
                    option.kind === "create"
                      ? `Add custom ${option.cardio ? "cardio " : ""}exercise: ${option.name}`
                      : `${option.exercise.name}${isCardioExercise(option.exercise) ? ", cardio" : ""}`
                  }
                  // Selection must survive the blur that a tap would otherwise
                  // fire first, closing the list before the click lands.
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(option)}
                  onMouseEnter={() => setActiveIndex(index)}
                  className={cn(
                    "flex min-h-[52px] w-full items-center justify-between gap-3 px-3 text-left",
                    "border-b border-border last:border-b-0",
                    "coach:relative coach:transition-control coach:rule-l coach:aria-selected:rule-on",
                    // The raised surface marks the active option. Accent is a
                    // line token here, never a fill behind a 13px name: it is
                    // 4.22:1 and the palette says so at the token.
                    active ? "bg-surface-2" : "bg-transparent",
                    option.kind === "create" && "border-l-2 border-l-accent-line",
                    "focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent-line",
                  )}
                >
                  {option.kind === "exercise" ? (
                    <>
                      <span className="text-body text-foreground">{option.exercise.name}</span>
                      {isCardioExercise(option.exercise) || !option.exercise.isGlobal ? (
                        // F23: cardio says so before it is picked, so nobody
                        // adds the Bike expecting a weight and reps.
                        <span className="font-mono text-label uppercase text-muted-2">
                          {[isCardioExercise(option.exercise) ? "cardio" : null, option.exercise.isGlobal ? null : "yours"]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      ) : null}
                    </>
                  ) : (
                    <>
                      {/*
                        The heading is generic rather than "Add bench", which
                        reads as a command built from half a typed word --
                        Joey's call, 14 Sep. The name still shows underneath,
                        because this row is one tap from putting a row in the
                        library forever and nothing should get there unseen.
                      */}
                      <span className="flex flex-col gap-0.5 py-2">
                        <span className="text-body text-foreground">
                          {option.cardio ? "Add as cardio" : "Add custom exercise"}
                        </span>
                        <span className="text-caption text-muted">&ldquo;{option.name}&rdquo;</span>
                      </span>
                      <span className="font-mono text-label uppercase text-muted-2">new</span>
                    </>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
