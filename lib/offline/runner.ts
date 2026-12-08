"use client";

import { browserWriteDeps } from "@/appwrite/documents/browser-writer";
import {
  callInSick,
  createExercise,
  createSession,
  createSet,
  attachVideo,
  deleteExercise,
  deleteSession,
  deleteSet,
  endSick,
  finishSession,
  renameExercise,
  setExerciseBodyweight,
  setExerciseKind,
  updateSession,
  updateSet,
  posterIdFor,
  isDayKey,
  sickRangeProblem,
  type Actor,
} from "@/appwrite/documents";
import { ensureMyCircle } from "@/lib/auth/circle";
import { ensureMyProfile } from "@/lib/profile/profile-store";
import { refreshRollup } from "@/lib/strength/rollup-client";
import { fetchCommentsForSets } from "@/lib/review/comment-store";
import { exerciseInUse } from "@/lib/exercises/usage-store";
import { sessionHasSets } from "@/lib/logging/history-store";
import { deleteClipIfUnused } from "@/lib/video/clip-cleanup";
import { isHealthConsentRequired } from "@/lib/legal/health-gate-error";
import type { QueuedOp } from "./queue";

/**
 * Turning a queued op back into the write it was.
 *
 * The only place the four offline writes touch Appwrite. Everything above this
 * deals in ops; everything below is the ordinary document helper, unchanged --
 * the queue did not get its own write path, which is the property that keeps
 * permission stamping in one reviewed file.
 */

const asString = (value: unknown): string => (typeof value === "string" ? value : "");
const asNumber = (value: unknown): number => (typeof value === "number" ? value : 0);
const asDate = (value: unknown): Date => new Date(asString(value));
const isNotFound = (error: unknown): boolean => (error as { code?: unknown })?.code === 404;
/** A payload that can never be written: a 400, which `classify` keeps as evidence instead of retrying. */
const unwritable = (message: string) => Object.assign(new Error(message), { code: 400 });

/**
 * A set op's cardio values (F23), only when it carries them: a number
 * duration makes it cardio, and the level rides with it (null for none). An
 * op with neither key is a strength set and gets neither, so `createSet` and
 * `updateSet` take their strength path exactly as before v21.
 */
function cardioOf(p: Record<string, unknown>): { durationSeconds?: number; level?: number | null } {
  if (typeof p.durationSeconds !== "number") return {};
  return { durationSeconds: p.durationSeconds, level: typeof p.level === "number" ? p.level : null };
}

/**
 * Runs one op. Throws whatever Appwrite threw, for `classify` to read.
 *
 * The circle is ensured first, every time. It is memoised after the first
 * success, so this costs one promise read -- and without it the first write
 * after a cold load comes back 401, because Appwrite rejects a team permission
 * from someone the team has never heard of.
 *
 * The profile is ensured beside it, and is deliberately allowed to fail. It is
 * not a precondition of writing anything -- it is what makes this athlete have
 * a NAME, which `fetchAthleteNames` reads for the coach's rail and the Review
 * Queue. Before Order 35 nothing ever created one, so every athlete showed up
 * to their coach as "Unnamed athlete". Here because this is the moment an
 * athlete first writes something a coach will read, and a set arriving from
 * nobody is the state this prevents.
 */
export async function runOp(actor: Actor, op: QueuedOp): Promise<void> {
  await ensureMyCircle();
  // Not awaited into the failure path: a profile that cannot be written must
  // never stop a set from being logged.
  void ensureMyProfile().catch(() => {});
  const p = op.payload;

  switch (op.kind) {
    case "session.create": {
      const sessionId = asString(p.sessionId);
      await createSession(browserWriteDeps(() => sessionId), actor, {
        clientSessionId: sessionId,
        startedAt: asDate(p.startedAt),
        programDayId: asString(p.programDayId) || null,
      });
      return;
    }
    case "session.finish": {
      const sessionId = asString(p.sessionId);
      await finishSession(browserWriteDeps(() => sessionId), actor, {
        sessionId,
        finishedAt: asDate(p.finishedAt),
        setCount: asNumber(p.setCount),
        tonnageKg: asNumber(p.tonnageKg),
      });
      return;
    }
    case "set.create": {
      const setId = asString(p.setId);
      await createSet(browserWriteDeps(() => setId), actor, {
        sessionId: asString(p.sessionId),
        exerciseId: asString(p.exerciseId),
        setIndex: asNumber(p.setIndex),
        loadKg: asNumber(p.loadKg),
        reps: asNumber(p.reps),
        rpe: typeof p.rpe === "number" ? p.rpe : null,
        isWarmup: p.isWarmup === true,
        // F19. Absent on an op queued by a client from before v19, which could
        // not have failed a set: false.
        failed: p.failed === true,
        clientSetId: setId,
        loggedAt: asDate(p.loggedAt),
        prescriptionId: asString(p.prescriptionId) || null,
        prescribed: asString(p.prescribed) || null,
        // F23: a cardio set. Absent on every strength op and on every op a
        // client before v21 queued, so those stay strength sets.
        ...cardioOf(p),
        // e1RM is computed and stored at write time from Order 11, and the
        // rebuild script backfills every set once the formula is verified.
      });
      return;
    }
    case "exercise.create": {
      const exerciseId = asString(p.exerciseId);
      await createExercise(browserWriteDeps(() => exerciseId), actor, {
        name: asString(p.name),
        // F23. Only "cardio" is ever queued; absent is strength.
        ...(p.kind === "cardio" ? { kind: "cardio" as const } : {}),
      });
      return;
    }
    case "set.update": {
      const setId = asString(p.setId);
      await updateSet(browserWriteDeps(() => setId, undefined, actor.userId), actor, {
        rowId: setId,
        loadKg: asNumber(p.loadKg),
        reps: asNumber(p.reps),
        rpe: typeof p.rpe === "number" ? p.rpe : null,
        isWarmup: p.isWarmup === true,
        // F19. An update queued before v19 restated a set that could not have
        // been failed, so absent is false.
        failed: p.failed === true,
        // The athlete's note (F11), only when the edit carried one: a key
        // that is absent leaves the column alone, null clears it.
        ...("notes" in p && { notes: typeof p.notes === "string" ? p.notes : null }),
        // F23: a cardio correction restates its duration and level.
        ...cardioOf(p),
      });
      return;
    }
    case "rollup.refresh": {
      // Not a row write, so it does not go through the document helper: the
      // server route does, on the other side. It is an op rather than a
      // fire-and-forget call because a rollup that silently fails to update
      // looks exactly like a correct one, and the queue is what makes a failure
      // retry and, eventually, show up.
      await refreshRollup(asString(p.exerciseId), asString(p.loggedAt));
      return;
    }
    case "set.delete": {
      const setId = asString(p.setId);
      try {
        await deleteSet(browserWriteDeps(() => ""), actor, setId, {
          // Checked here, at the last moment before the row goes, rather than
          // when the athlete tapped: a delete queued in a basement may run an
          // hour later, after the coach has watched the clip.
          othersCommented: async () =>
            (await fetchCommentsForSets([setId])).some((comment) => comment.authorId !== actor.userId),
        });
      } catch (error) {
        // Already gone is what a delete wants. It happens when the athlete
        // deleted the same set from History on another device, or a first
        // attempt landed with the response lost.
        if (isNotFound(error)) return;
        throw error;
      }
      return;
    }
    case "session.update": {
      const sessionId = asString(p.sessionId);
      // Each field only when the op carries it: a rename must not clear the
      // notes, and a totals refresh must not clear the name.
      await updateSession(browserWriteDeps(() => sessionId, undefined, actor.userId), actor, {
        sessionId,
        ...("name" in p && { name: typeof p.name === "string" ? p.name : null }),
        ...("notes" in p && { notes: typeof p.notes === "string" ? p.notes : null }),
        ...(typeof p.setCount === "number" &&
          typeof p.tonnageKg === "number" && { totals: { setCount: p.setCount, tonnageKg: p.tonnageKg } }),
      });
      return;
    }
    case "session.delete": {
      const sessionId = asString(p.sessionId);
      try {
        await deleteSession(browserWriteDeps(() => ""), actor, sessionId, {
          // The set deletes ran in front of this. Any set still there had its
          // delete refused -- a coach commented on it -- and keeps its session.
          setsRemain: () => sessionHasSets(sessionId),
        });
      } catch (error) {
        if (isNotFound(error)) return;
        throw error;
      }
      return;
    }
    case "exercise.rename": {
      const exerciseId = asString(p.exerciseId);
      await renameExercise(browserWriteDeps(() => exerciseId), actor, { rowId: exerciseId, name: asString(p.name) });
      return;
    }
    case "exercise.kind": {
      // F23. Its own op, like the bodyweight flag, for the same reason: an
      // op from before v21 never reads as a kind, and a rename never restates
      // one. Anything but "cardio" writes strength.
      const exerciseId = asString(p.exerciseId);
      await setExerciseKind(browserWriteDeps(() => exerciseId), actor, {
        rowId: exerciseId,
        kind: p.kind === "cardio" ? "cardio" : "strength",
      });
      return;
    }
    case "exercise.bodyweight": {
      // F20. Its own op rather than a field on the rename, so an op queued
      // by a client from before v20 never reads as clearing the flag, and a
      // rename never has to restate it.
      const exerciseId = asString(p.exerciseId);
      await setExerciseBodyweight(browserWriteDeps(() => exerciseId), actor, {
        rowId: exerciseId,
        isBodyweight: p.isBodyweight === true,
      });
      return;
    }
    case "exercise.delete": {
      const exerciseId = asString(p.exerciseId);
      try {
        await deleteExercise(browserWriteDeps(() => ""), actor, exerciseId, {
          inUse: () => exerciseInUse(actor.userId, exerciseId),
        });
      } catch (error) {
        if (isNotFound(error)) return;
        throw error;
      }
      return;
    }
    case "clip.delete": {
      // Not a row write: a file in storage, deleted with the athlete's own
      // session, which the file's stamp allows and the coach's does not.
      await deleteClipIfUnused(asString(p.setId), asString(p.fileId));
      return;
    }
    case "sick.create": {
      // F31. Checked here, before the helper: it refuses a range that is not
      // one with a plain Error, which the queue would classify as retryable,
      // and one bad payload would then wedge every set queued behind it. A
      // 400 is permanent: the op is kept as evidence and the queue moves on.
      const startsOn = asString(p.startsOn);
      const endsOn = asString(p.endsOn);
      const sickId = asString(p.sickId);
      const problem = sickRangeProblem(startsOn, endsOn) ?? (sickId ? null : "a call-in needs an id");
      if (problem) throw unwritable(problem);
      // B1: with the consent not held the call-in goes through and its note
      // is left out (the sick day's note is health text, the call-in is not).
      await callInSick(browserWriteDeps(() => sickId, undefined, actor.userId), actor, {
        sickId,
        startsOn,
        endsOn,
        note: typeof p.note === "string" ? p.note : null,
      });
      return;
    }
    case "sick.end": {
      const sickId = asString(p.sickId);
      // Null is a real value: it deletes the call-in outright.
      const endsOn = typeof p.endsOn === "string" ? p.endsOn : null;
      if (!sickId || (endsOn !== null && !isDayKey(endsOn))) throw unwritable("a call-in end needs an id and a day or null");
      try {
        await endSick(browserWriteDeps(() => ""), actor, { sickId, endsOn });
      } catch (error) {
        // Gone already: cancelled from another device, or a first attempt
        // that landed with the response lost. That is what an end wants.
        if (isNotFound(error)) return;
        throw error;
      }
      return;
    }
    case "set.attachVideo": {
      // The upload already happened; this is the durable record of it. Null is
      // a real value here -- detaching a clip has to clear the id, not leave
      // it pointing at a file that is gone.
      const videoFileId = typeof p.videoFileId === "string" ? p.videoFileId : null;
      // The poster (F12) is checked here rather than trusted: `attachVideo`
      // refuses a poster that is not this clip's own with a plain Error, which
      // the queue classifies as retryable -- one bad payload would wedge every
      // set queued behind it. A poster that does not match is dropped and the
      // clip still attaches; a clip without a thumbnail is the fallback anyway.
      const videoPosterId =
        videoFileId !== null && p.videoPosterId === posterIdFor(videoFileId) ? posterIdFor(videoFileId) : null;
      try {
        await attachVideo(browserWriteDeps(() => "", undefined, actor.userId), actor, {
          rowId: asString(p.setId),
          videoFileId,
          videoPosterId,
        });
      } catch (error) {
        // B1: consent was withdrawn between the upload finishing and this
        // write running (queued offline, say). The clip never reached a set,
        // so it is not stored: the op is done, and the file is removed rather
        // than left where a coach could list the bucket. A 400 would keep the
        // op as evidence forever, which helps nobody here.
        if (isHealthConsentRequired(error) && videoFileId) {
          await deleteClipIfUnused(asString(p.setId), videoFileId).catch(() => {});
          return;
        }
        // The set was deleted while its clip was still uploading. There is
        // nothing to attach to, and a permanent failure here would tell the
        // athlete a set did not reach their coach when they removed it on
        // purpose. The file is left for the orphan sweep, like any detach.
        if (isNotFound(error)) return;
        throw error;
      }
      return;
    }
  }
}
