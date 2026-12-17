"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { SetRow, SetRowHeader } from "@/components/logging/set-row";
import { NumberPad } from "@/components/logging/number-pad";
import { RpeSheet } from "@/components/logging/rpe-sheet";
import { SetNoteField } from "@/components/logging/set-note-field";
import { AttachVideo } from "@/components/logging/attach-video";
import { useSession } from "@/lib/auth/session-context";
import { useExerciseLibrary } from "@/lib/exercises/library-context";
import { bodyweightLookup } from "@/lib/exercises/bodyweight";
import { cardioSeconds, canCompleteCardio, formatCardioTotal, isCardioSet } from "@/lib/logging/cardio";
import { useTrainingSessions } from "@/lib/logging/session-context";
import { fetchSetsForSessions, setsBySession, type HistorySet } from "@/lib/logging/history-store";
import { editSet, removeSet } from "@/lib/logging/set-store";
import { beginEdit, padValue, rpeAfterWarmupChange, type PadState } from "@/lib/logging/number-pad";
import { canComplete, type RpeValue } from "@/lib/logging/set";
import { formatDuration, formatTonnage } from "@/lib/logging/history";
import { sessionDateLabel, summariseSession, type SessionSet } from "@/lib/logging/session";
import { sessionTitle, totalsMatch, totalsOf } from "@/lib/logging/session-edit";
import {
  checkSessionDeletable,
  deleteSessionAndSets,
  reviseSession,
  reviseSessionTotals,
} from "@/lib/logging/session-edit-store";
import {
  mergeById,
  queuedClipChanges,
  queuedSetEdits,
  queuedSets,
  withQueuedClips,
  withSetEdits,
} from "@/lib/logging/offline-view";
import { noteOf } from "@/lib/logging/set-note";
import { useDayLabels } from "@/lib/logging/use-day-labels";
import { subscribeToQueue } from "@/lib/offline/client";
import type { QueuedOp } from "@/lib/offline/queue";
import { useUnits } from "@/lib/profile/units-context";
import { loadFromInput, loadIn } from "@/lib/units";
import { retireReplacedClip } from "@/lib/video/my-clips-store";
import { useLiveUploads } from "@/lib/video/use-clip-status";
import type { UploadResult } from "@/lib/video/upload";
import { DeleteSessionConfirm, SessionFieldsForm } from "./session-fields";

/**
 * One past session, every set as it was logged.
 *
 * This is also where editing lives, per the blueprint: fix a mistyped weight,
 * delete a set, mark something as a warm-up after the fact. Logged work being
 * immutable is a constraint on the *coach* -- a coach editing a block never
 * rewrites what an athlete already did -- not on the athlete correcting their
 * own log.
 *
 * The row being corrected uses the same component, in the same active state, as
 * the row being logged on the Log screen. An edit is the same gesture as an
 * entry, so it should not be a different-looking thing.
 *
 * The session itself is edited here too: its name and notes, and deleting it
 * whole. Every change to a set restates the session's stored totals behind
 * it, because the History card reads those and nothing else rewrites them.
 *
 * The athlete's note on each set (F11) shows in full under its row, and is
 * edited with the rest of the set: the same textarea as the Log's edit
 * sheet, saved through the same `editSet`. Edits still in the queue are laid
 * over what Appwrite returned, so a note written with no signal is on screen
 * after a reload rather than reappearing when the queue drains.
 *
 * A set's clip (F21) is added or replaced here too, however old the session:
 * the set being corrected gets a Video line with the Log's own camera
 * (`AttachVideo`), so the upload, resume, poster grab (F12) and the queued
 * `set.attachVideo` are exactly the Log's, and the coach's Review Queue picks
 * the clip up the way it picks up one filmed mid-session -- it reads every set
 * with a `video_file_id`, whenever it was logged, and a replaced clip comes
 * back to it because the file id changes (F15). Like the Log's edit sheet, a
 * clip is not part of the draft: it goes up the moment it is picked, and
 * Cancel does not take it back. A clip attached with no signal shows on its
 * row from the queue (`withQueuedClips`), as an edited note does.
 *
 * A cardio set (F23) reads "20 min · level 8" in its row -- time in the
 * weight column, level in the reps one -- and is corrected the same way, on
 * the same pad: tap it, retype the time or the level, add a note, Save or
 * Delete. The header counts cardio time apart from the sets and tonnage,
 * which are strength figures.
 *
 * Not here yet, and deliberately absent rather than faked: the prescription the
 * session ran against (Order 22) and the coach's comments threaded on the sets
 * they refer to (phase 3).
 */

interface Draft {
  loadKg: number | null;
  reps: number | null;
  rpe: RpeValue | null;
  isWarmup: boolean;
  /** F19: the athlete missed it; reps are the ones completed, 0 allowed. */
  failed: boolean;
  /** The note as typed. Blank is none; `noteOf` decides what is stored. */
  notes: string;
  /** F23: the set is cardio, fixed when editing starts; its time and level. */
  cardio?: boolean;
  durationSeconds?: number | null;
  level?: number | null;
}

/** What a set looks like as a draft, so opening a set and checking for changes agree. */
function draftOf(set: HistorySet): Draft {
  return {
    loadKg: set.loadKg,
    reps: set.reps,
    rpe: (set.rpe as RpeValue | null) ?? null,
    isWarmup: set.isWarmup,
    failed: set.failed === true,
    notes: set.notes ?? "",
    ...(isCardioSet(set) ? { cardio: true, durationSeconds: set.durationSeconds ?? null, level: set.level ?? null } : {}),
  };
}

/** Whether two drafts would save the same set. A blank note and no note are the same. */
function sameDraft(a: Draft, b: Draft): boolean {
  return (
    a.loadKg === b.loadKg &&
    a.reps === b.reps &&
    a.rpe === b.rpe &&
    a.isWarmup === b.isWarmup &&
    a.failed === b.failed &&
    noteOf(a.notes) === noteOf(b.notes) &&
    (a.durationSeconds ?? null) === (b.durationSeconds ?? null) &&
    (a.level ?? null) === (b.level ?? null)
  );
}

export function SessionDetail({ sessionId }: { sessionId: string }) {
  const router = useRouter();
  const { state: sessionState } = useSession();
  const { state: library } = useExerciseLibrary();
  const { state: training, patch, drop } = useTrainingSessions();
  /** Corrections are typed in the athlete's unit and stored in kilos. */
  const { unit } = useUnits();

  const [sets, setSets] = useState<HistorySet[] | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  /** The open set as it was when it opened: what "changed" is measured against. */
  const [original, setOriginal] = useState<Draft | null>(null);
  /**
   * Taps on another set while the open one has unsaved changes (E1). Counts up
   * so each blocked tap scrolls the notice into view again; zero is none.
   */
  const [blockedTaps, setBlockedTaps] = useState(0);
  const [pad, setPad] = useState<PadState | null>(null);
  const [rpeOpen, setRpeOpen] = useState(false);
  /**
   * The note's textarea is showing. Opened by "Add a note", or straight away
   * on a set that already has one: the pad stays the first thing a
   * correction meets, and the keyboard only comes up when asked for.
   */
  const [noteOpen, setNoteOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ops, setOps] = useState<QueuedOp[]>([]);
  const [editingFields, setEditingFields] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /**
   * Clips sending right now, from the global store, not from this screen's
   * state. Delete set waits for its own set's clip, as on the Log and the Clips
   * screen: a finished upload would otherwise re-attach a clip to the set just
   * deleted. The screen can be left and opened again while the upload carries
   * on, and the store is what still knows.
   */
  const liveUploads = useLiveUploads();
  /** The set read failed, so the screen cannot know what a delete would leave behind. */
  const [loadFailed, setLoadFailed] = useState(false);

  const signedIn = sessionState.status === "signed-in";
  const athleteId = sessionState.status === "signed-in" ? sessionState.user.id : null;
  const session = training.sessions.find((s) => s.id === sessionId) ?? null;
  const dayLabels = useDayLabels([session?.programDayId]);
  const heading = session
    ? sessionTitle(session, session.programDayId ? (dayLabels.get(session.programDayId) ?? null) : null)
    : null;

  useEffect(() => subscribeToQueue(setOps), []);

  const load = useCallback(async () => {
    const loaded = await fetchSetsForSessions([sessionId]).catch(() => null);
    setLoadFailed(loaded === null);
    setSets(loaded ?? []);
  }, [sessionId]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const loaded = await fetchSetsForSessions([sessionId]).catch(() => null);
      if (cancelled) return;
      setLoadFailed(loaded === null);
      setSets(loaded ?? []);
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionId]);

  const nameOf = useMemo(() => {
    const names = new Map(library.exercises.map((e) => [e.id, e.name]));
    return (id: string) => names.get(id) ?? id;
  }, [library.exercises]);
  /** Whether a correction may go to 0 kg (F20): only on a bodyweight exercise, as when it was logged. */
  const bodyweightOf = useMemo(() => bodyweightLookup(library.exercises), [library.exercises]);

  const ordered = useMemo(
    () =>
      withQueuedClips(
        withSetEdits(setsBySession(sets ?? []).get(sessionId) ?? [], queuedSetEdits(ops)),
        queuedClipChanges(ops),
      ),
    [sets, sessionId, ops],
  );

  /** Totals from the sets on screen, because this screen is the set list. */
  const summary = useMemo(
    () =>
      summariseSession(
        ordered.map<SessionSet>((set) => ({ ...set, exerciseName: nameOf(set.exerciseId) })),
      ),
    [ordered, nameOf],
  );

  const blocks = useMemo(() => {
    const byExercise: Array<{ exerciseId: string; name: string; sets: HistorySet[] }> = [];
    for (const set of ordered) {
      const existing = byExercise.find((block) => block.exerciseId === set.exerciseId);
      if (existing) existing.sets.push(set);
      else byExercise.push({ exerciseId: set.exerciseId, name: nameOf(set.exerciseId), sets: [set] });
    }
    return byExercise;
  }, [ordered, nameOf]);

  const editingSet = ordered.find((set) => set.clientSetId === editingId) ?? null;

  /**
   * The open set's Cancel/Delete and its pad or RPE chips. They render under
   * the row, so on a long session they can still start below the fold: bring
   * them up when the pad or sheet opens or the field changes. `nearest` moves
   * nothing when they are already wholly in view. Optional-called because
   * jsdom has no scrollIntoView.
   */
  const controlsRef = useRef<HTMLDivElement>(null);
  const padField = pad?.field ?? null;
  useEffect(() => {
    if (padField === null && !rpeOpen) return;
    const reduce =
      typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    controlsRef.current?.scrollIntoView?.({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [editingId, padField, rpeOpen]);

  /** The open set has typed changes that no Save has written. */
  const dirty = draft !== null && original !== null && !sameDraft(draft, original);
  const switchHintRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (blockedTaps === 0) return;
    // The open card may be off screen: a tap that only changed something up
    // there would look dead.
    switchHintRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [blockedTaps]);

  /**
   * Sets of this session still on the phone. Not drawn -- History shows what
   * Appwrite has -- but counted, so restating the totals from the server's
   * sets alone cannot undercount a session whose last sets have not synced.
   */
  const unsynced = useMemo(() => queuedSets(ops, sessionId), [ops, sessionId]);

  /**
   * Restates the stored totals from the sets as they now are.
   *
   * The fix for History cards that kept their finish-time totals after a set
   * was corrected or deleted: `finishSession` was the only writer of
   * `set_count` and `tonnage_kg`. Patched on screen at once, queued behind the
   * set write it follows.
   */
  const restateTotals = async (next: readonly HistorySet[]) => {
    if (!session) return;
    // The failed flag and the cardio columns travel too: a missed 0-rep set
    // (F19) still counts, and a cardio set (F23) never does -- totalsOf
    // fails closed on a 0-rep set it cannot place, so both have to be said.
    const counted = mergeById(
      next.map(({ clientSetId, exerciseId, loadKg, reps, rpe, isWarmup, failed, durationSeconds, level, loggedAt }) => ({
        clientSetId, exerciseId, loadKg, reps, rpe, isWarmup, failed, durationSeconds, level, loggedAt,
      })),
      unsynced.map(({ clientSetId, exerciseId, loadKg, reps, rpe, isWarmup, failed, durationSeconds, level, loggedAt }) => ({
        clientSetId, exerciseId, loadKg, reps, rpe, isWarmup, failed, durationSeconds, level, loggedAt,
      })),
      (set) => set.clientSetId,
    );
    const totals = totalsOf(counted);
    if (totalsMatch(session, totals)) return;
    patch(sessionId, totals);
    await reviseSessionTotals(sessionId, totals).catch(() => {});
  };

  const saveFields = async (change: { name: string | null; notes: string | null }) => {
    if (!session) return;
    setEditingFields(false);
    const before = { name: session.name ?? null, notes: session.notes ?? null };
    patch(sessionId, change);
    try {
      await reviseSession(sessionId, change);
    } catch {
      // Not written to the phone, so not saved: put it back rather than show a
      // name that will be gone after a reload.
      patch(sessionId, before);
      setNotice("That change wasn't saved — this phone couldn't store it. Try again.");
    }
  };

  const deleteWhole = async () => {
    if (!athleteId) return;
    if (loadFailed) {
      // An empty list here means "could not read", not "no sets": deleting on
      // it would skip every set's coach-comment check and orphan the sets.
      setConfirmingDelete(false);
      setNotice("Deleting a session needs signal, to load its sets first. Try again in a moment.");
      return;
    }
    setBusy(true);
    setNotice(null);
    const landed = sets ?? [];
    const check = await checkSessionDeletable(athleteId, landed.map((set) => set.clientSetId));
    if (!check.ok) {
      setConfirmingDelete(false);
      setBusy(false);
      setNotice(check.message);
      return;
    }
    try {
      await deleteSessionAndSets(sessionId, [
        ...landed,
        ...unsynced.filter((queued) => !landed.some((set) => set.clientSetId === queued.clientSetId)),
      ]);
    } catch {
      setBusy(false);
      setConfirmingDelete(false);
      setNotice("That session wasn't deleted — this phone couldn't store the change. Try again.");
      return;
    }
    drop(sessionId);
    router.push("/history");
  };

  const startEditing = (set: HistorySet) => {
    setEditingId(set.clientSetId);
    const cardio = isCardioSet(set);
    const opened = draftOf(set);
    setDraft(opened);
    setOriginal(opened);
    setBlockedTaps(0);
    // A cardio set opens on its time (F23), a lift on its weight.
    setPad(cardio ? beginEdit("duration", set.durationSeconds ?? null) : beginEdit("load", loadIn(set.loadKg, unit), unit));
    setRpeOpen(false);
    setNoteOpen(Boolean(set.notes?.trim()));
  };

  const stopEditing = () => {
    setEditingId(null);
    setDraft(null);
    setOriginal(null);
    setBlockedTaps(0);
    setPad(null);
    setRpeOpen(false);
    setNoteOpen(false);
  };

  const focusField = (field: "load" | "reps" | "rpe" | "duration" | "level") => {
    if (!draft) return;
    if (field === "duration" || field === "level") {
      setRpeOpen(false);
      setPad(beginEdit(field, field === "duration" ? (draft.durationSeconds ?? null) : (draft.level ?? null)));
      return;
    }
    if (field === "rpe") {
      if (draft.isWarmup) return; // Warm-ups never ask.
      setPad(null);
      setRpeOpen(true);
      return;
    }
    setRpeOpen(false);
    setPad(
      field === "load"
        ? beginEdit("load", draft.loadKg === null ? null : loadIn(draft.loadKg, unit), unit)
        : beginEdit("reps", draft.reps),
    );
  };

  const applyPad = (next: PadState) => {
    setPad(next);
    const typed = padValue(next);
    const value = next.field === "load" && typed !== null ? loadFromInput(typed, next.unit ?? "kg") : typed;
    const key = { load: "loadKg", reps: "reps", duration: "durationSeconds", level: "level" }[next.field];
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const save = async () => {
    if (!editingSet || !draft) return;
    if (draft.cardio ? !canCompleteCardio(draft) : !canComplete({ ...draft, isBodyweight: bodyweightOf(editingSet.exerciseId) })) {
      return;
    }
    setBusy(true);
    // A cardio correction (F23) is its time and level, with the inert
    // strength values the write helper stores anyway.
    const corrected = draft.cardio
      ? {
          loadKg: 0,
          reps: 0,
          rpe: null,
          isWarmup: false,
          failed: false,
          notes: noteOf(draft.notes),
          durationSeconds: draft.durationSeconds as number,
          level: draft.level ?? null,
        }
      : {
          loadKg: draft.loadKg as number,
          reps: draft.reps as number,
          rpe: draft.rpe,
          isWarmup: draft.isWarmup,
          failed: draft.failed,
          notes: noteOf(draft.notes),
        };
    // Shown corrected straight away. The write is queued, so waiting for it
    // would be waiting for the gym's wifi to agree.
    const next = (sets ?? []).map((set) =>
      set.clientSetId === editingSet.clientSetId ? { ...set, ...corrected } : set,
    );
    setSets(next);
    stopEditing();
    try {
      await editSet(editingSet.clientSetId, corrected, {
        exerciseId: editingSet.exerciseId,
        loggedAt: editingSet.loggedAt,
      });
      await restateTotals(next);
    } catch {
      await load();
    } finally {
      setBusy(false);
    }
  };

  /**
   * A clip on its way to `setId` from this screen (F21). Once its attach is
   * queued (`ok`) the set names the new file here too, so the row keeps its
   * clip after the queue drains and a later Delete set takes the right file;
   * the poster is unknown until the next read, so the placeholder until then,
   * as on the Clips screen. A replacement retires the file it replaced only
   * then, for the reason the Log and the Clips screen wait (docs/video.md,
   * F13): queued any earlier, the cleanup would find the set still naming the
   * old file and keep it for good. A clip still uploading (`pending`) leaves
   * the old file for the sweep.
   */
  const clipAttached = (setId: string, oldFileId: string | null) => (result: UploadResult) => {
    if (!result.ok) return;
    setSets((prev) =>
      prev
        ? prev.map((set) =>
            set.clientSetId === setId ? { ...set, videoFileId: result.fileId, videoPosterId: null } : set,
          )
        : prev,
    );
    if (oldFileId && result.fileId !== oldFileId) void retireReplacedClip(setId, oldFileId).catch(() => {});
  };

  const remove = async () => {
    if (!editingSet) return;
    setBusy(true);
    const next = (sets ?? []).filter((set) => set.clientSetId !== editingSet.clientSetId);
    setSets(next);
    stopEditing();
    try {
      await removeSet(editingSet.clientSetId, {
        exerciseId: editingSet.exerciseId,
        loggedAt: editingSet.loggedAt,
        // History knows the clip, so it goes with the set rather than waiting
        // for the sweep.
        videoFileId: editingSet.videoFileId ?? null,
      });
      await restateTotals(next);
    } catch {
      await load();
    } finally {
      setBusy(false);
    }
  };

  if (!signedIn) return null;

  return (
    <div className="pt-8 flex flex-1 flex-col gap-5 pb-6">
      <header className="flex flex-col items-start gap-1">
        <Button variant="ghost" size="sm" className="min-h-11" onClick={() => router.push("/history")} aria-label="Back to History">
          ← History
        </Button>
        <div className="flex w-full items-start justify-between gap-3">
          <h1 className="m-0 min-w-0 break-words text-display font-semibold">{heading ? heading.title : "Session"}</h1>
          {session && !editingFields ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                stopEditing();
                setConfirmingDelete(false);
                setEditingFields(true);
              }}
              aria-label="Edit name and notes"
            >
              Edit
            </Button>
          ) : null}
        </div>
        {session ? (
          <p className="m-0 font-mono text-meta text-muted-2">
            {heading?.named ? `${sessionDateLabel(session.startedAt)} · ` : ""}
            {session.finishedAt ? formatDuration(session.finishedAt.getTime() - session.startedAt.getTime()) : "running"}
            {` · ${summary.setCount} set${summary.setCount === 1 ? "" : "s"}`}
            {summary.tonnageKg > 0 ? ` · ${formatTonnage(loadIn(summary.tonnageKg, unit))} ${unit}` : ""}
            {summary.cardioSeconds ? ` · ${formatCardioTotal(summary.cardioSeconds)} cardio` : ""}
          </p>
        ) : null}
        {session?.notes && !editingFields ? <p className="m-0 text-body text-muted">{session.notes}</p> : null}
      </header>

      {notice ? (
        <div role="status" className="flex items-center justify-between gap-3 rounded-card border border-border bg-surface p-3">
          <p className="m-0 text-caption text-foreground">{notice}</p>
          <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>
            OK
          </Button>
        </div>
      ) : null}

      {session && editingFields ? (
        <SessionFieldsForm
          name={session.name ?? null}
          notes={session.notes ?? null}
          fallbackTitle={sessionTitle({ ...session, name: null }, session.programDayId ? (dayLabels.get(session.programDayId) ?? null) : null).title}
          onSave={(change) => void saveFields(change)}
          onCancel={() => setEditingFields(false)}
        />
      ) : null}

      {sets === null ? null : blocks.length === 0 ? (
        <EmptyState title="Nothing in this session" body="No sets were logged against it." />
      ) : (
        <div className="flex flex-col gap-6">
          {blocks.map((block) => {
            // A block of cardio (F23): every set in it has a duration. Its
            // header is not a link -- Lift Detail is records and e1RM.
            const cardioBlock = block.sets.every(isCardioSet);
            return (
              <section key={block.exerciseId} aria-label={block.name} className="flex flex-col gap-2">
                {/* Lift Detail is reached from here rather than from the tab bar:
                    it answers a question you arrive with about one lift. */}
                <h2 className="m-0 text-body font-semibold">
                  {cardioBlock ? (
                    <span className="text-foreground">
                      {block.name}{" "}
                      <span className="font-mono text-label font-normal text-muted-2">
                        CARDIO · {formatCardioTotal(cardioSeconds(block.sets))}
                      </span>
                    </span>
                  ) : (
                    <Link
                      href={`/lift/${block.exerciseId}`}
                      className="text-foreground no-underline"
                      aria-label={`${block.name} progression`}
                    >
                      {block.name} <span aria-hidden className="text-muted-2">›</span>
                    </Link>
                  )}
                </h2>
                <SetRowHeader unit={unit} cardio={cardioBlock} />
                <div className="flex flex-col gap-1.5">
                  {block.sets.map((set, at) => {
                    const index = set.isWarmup
                      ? ("W" as const)
                      : block.sets.slice(0, at + 1).filter((s) => !s.isWarmup).length;
                    const active = editingId === set.clientSetId;
                    return active && draft ? (
                      <div key={set.clientSetId} className="flex flex-col gap-2">
                        <SetRow
                          index={draft.isWarmup ? "W" : index}
                          // The confirm square here is Save: 0 kg only on a
                          // bodyweight exercise (F20), and the row says why not.
                          set={{ ...draft, isBodyweight: bodyweightOf(block.exerciseId), isCardio: draft.cardio === true }}
                          cardio={draft.cardio === true}
                          state="active"
                          onPressLoad={() => focusField("load")}
                          onPressReps={() => focusField("reps")}
                          onPressRpe={() => focusField("rpe")}
                          onPressDuration={() => focusField("duration")}
                          onPressLevel={() => focusField("level")}
                          onConfirm={save}
                          unit={unit}
                        />
                        {blockedTaps > 0 && dirty ? (
                          <div
                            ref={switchHintRef}
                            role="status"
                            className="flex items-center justify-between gap-3 rounded-card border border-accent-line bg-surface py-1 pr-1 pl-3"
                          >
                            <p className="m-0 text-caption text-foreground">
                              {`You changed ${draft.isWarmup || index === "W" ? "the warm-up set" : `set ${index}`}. Save or Cancel first.`}
                            </p>
                            <Button
                              variant="ghost"
                              size="sm"
                              className="min-h-11"
                              onClick={stopEditing}
                              disabled={busy}
                              aria-label={`Cancel changes to ${draft.isWarmup || index === "W" ? "the warm-up set" : `set ${index}`}`}
                            >
                              Cancel
                            </Button>
                          </div>
                        ) : null}
                        {/* Typing a note puts the keyboard up, so the pad and the
                            chips step aside rather than stacking under it. */}
                        {noteOpen ? (
                          <div
                            onFocusCapture={() => {
                              setPad(null);
                              setRpeOpen(false);
                            }}
                          >
                            <SetNoteField
                              value={draft.notes}
                              onChange={(notes) => setDraft((prev) => (prev ? { ...prev, notes } : prev))}
                              setLabel={index === "W" || draft.isWarmup ? "Warm-up set" : `Set ${index}`}
                              autoFocus={!draft.notes}
                            />
                          </div>
                        ) : (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="self-start"
                            onClick={() => setNoteOpen(true)}
                            aria-label={`Add a note to ${index === "W" || draft.isWarmup ? "warm-up set" : `set ${index}`}`}
                          >
                            + Add a note
                          </Button>
                        )}
                        {athleteId && !draft.cardio ? (
                          // Nothing films a cardio set in this version (F23),
                          // so its row has no Video line to add one by.
                          <div role="group" aria-label="Video" className="flex items-center justify-between gap-3">
                            <p className="m-0 flex min-w-0 flex-col text-caption">
                              <span className="font-mono text-label-xs text-muted-2">VIDEO</span>
                              <span className="text-muted">Goes up straight away, not on Save.</span>
                            </p>
                            <AttachVideo
                              key={set.clientSetId}
                              setId={set.clientSetId}
                              athleteId={athleteId}
                              hasVideo={Boolean(set.videoFileId)}
                              onAttached={clipAttached(set.clientSetId, set.videoFileId ?? null)}
                            />
                          </div>
                        ) : null}
                        {/* Under the open set, not after the last exercise: on a long
                            session the pad used to open far below the row it types
                            into. Scrolled into view when it opens (see controlsRef). */}
                        <div ref={controlsRef} className="flex flex-col gap-3">
                          <div className="flex gap-3">
                            <Button block variant="secondary" onClick={stopEditing} disabled={busy}>
                              Cancel
                            </Button>
                            {/* Deleting is deliberately one tap with no confirmation dialog: it
                                is the fix for a set that should not be there, and the queue can
                                be watched to see it go. */}
                            <Button block variant="danger" onClick={remove} disabled={busy || liveUploads.has(set.clientSetId)}>
                              Delete set
                            </Button>
                          </div>

                          {pad !== null && draft.cardio ? (
                            // A cardio correction's pad (F23): time, then level, then done.
                            <NumberPad
                              state={pad}
                              onChange={applyPad}
                              onNext={() => (pad.field === "duration" ? focusField("level") : setPad(null))}
                              nextLabel={pad.field === "duration" ? "Level" : "Done"}
                              onDismiss={pad.field === "duration" ? () => setPad(null) : undefined}
                            />
                          ) : pad !== null ? (
                            <NumberPad
                              state={pad}
                              onChange={applyPad}
                              onNext={() => (pad.field === "load" ? focusField("reps") : focusField("rpe"))}
                              nextLabel={pad.field === "load" ? "Reps" : draft.isWarmup ? "Done" : "RPE"}
                              isWarmup={draft.isWarmup}
                              onToggleWarmup={(isWarmup) =>
                                setDraft((prev) =>
                                  prev ? { ...prev, isWarmup, rpe: rpeAfterWarmupChange(isWarmup, prev.rpe) } : prev,
                                )
                              }
                              failed={draft.failed}
                              onToggleFailed={(failed) => setDraft((prev) => (prev ? { ...prev, failed } : prev))}
                              onDismiss={() => setPad(null)}
                            />
                          ) : null}

                          {rpeOpen ? (
                            <RpeSheet
                              // The number the athlete calls this set: working sets
                              // before it, plus one. Not `index`, which reads "W" on a
                              // logged warm-up the athlete has just switched to working.
                              setIndex={block.sets.slice(0, at).filter((s) => !s.isWarmup).length + 1}
                              value={draft.rpe}
                              onSelect={(value) => {
                                setDraft((prev) => (prev ? { ...prev, rpe: value } : prev));
                                setRpeOpen(false);
                              }}
                              failed={draft.failed}
                              onToggleFailed={(failed) => setDraft((prev) => (prev ? { ...prev, failed } : prev))}
                            />
                          ) : null}
                        </div>
                      </div>
                    ) : (
                      <button
                        key={set.clientSetId}
                        type="button"
                        onClick={() => {
                          // E1: another set is open with changes. Switching would drop
                          // them without a word, and saving for the athlete would
                          // rewrite logged numbers silently, so say so and stay.
                          if (editingId !== null && dirty) {
                            setBlockedTaps((taps) => taps + 1);
                            return;
                          }
                          setConfirmingDelete(false);
                          setEditingFields(false);
                          startEditing(set);
                        }}
                        // A button's content is not read inside its name, so the
                        // Failed mark (F19) is said here as well.
                        aria-label={`Edit ${index === "W" ? "warm-up set" : `set ${index}`} of ${block.name}${set.failed ? ", failed" : ""}`}
                        className="w-full text-left"
                      >
                        <SetRow
                          index={index}
                          set={{ ...set, rpe: (set.rpe as RpeValue | null) ?? null }}
                          cardio={isCardioSet(set)}
                          state="logged"
                          unit={unit}
                          athleteNote={set.notes ?? null}
                          athleteNoteFull
                          clip={set.videoFileId ? { posterId: set.videoPosterId ?? null } : null}
                        />
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <div className="mt-auto flex flex-col gap-3">
        {session && !editingSet && !editingFields ? (
          confirmingDelete ? (
            <DeleteSessionConfirm
              setCount={ordered.length}
              busy={busy}
              onConfirm={() => void deleteWhole()}
              onCancel={() => setConfirmingDelete(false)}
            />
          ) : (
            // Not until the sets have loaded: a delete that did not know them
            // would skip their coach-comment check and orphan them.
            <Button
              block
              variant="secondary"
              onClick={() => setConfirmingDelete(true)}
              disabled={busy || sets === null}
            >
              Delete session
            </Button>
          )
        ) : null}
      </div>
    </div>
  );
}
