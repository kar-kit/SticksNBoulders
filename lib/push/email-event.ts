import { isAuthentic, type Row } from "@/appwrite/documents/provenance";
import { eventOp } from "./notify-event";

/**
 * Which database events can become an email (design F2 step 6). Pure, and the
 * email twin of `classifyEvent` beside it: that one decides what buzzes a
 * coach's phone, this one decides what may be written to the outbox.
 *
 * Three families, nothing else:
 *   - a session being finished       -> workout completed, to the coaches (3)
 *   - a set gaining a clip           -> clips ready, to the coaches, batched (5)
 *   - a comment in a clip's thread   -> coach comment to the athlete (6, 7b),
 *                                       athlete reply to the coaches (7a)
 *
 * What it carries is ids and timestamps. Never a note, never a comment body,
 * never a name: the outbox stores none of those (design D0), and the flusher
 * fetches what it renders at send time.
 *
 * It judges the ROW only. Whether the author is still linked to the athlete,
 * whether the set is really the athlete's, and consent are questions for the
 * producer, which can read the database. Forged rows are dropped here, as
 * `classifyEvent` drops them, so an email never goes out for a row that
 * validate-row is about to delete.
 */

export type EmailEvent =
  | { kind: "workout"; athleteId: string; sessionId: string; finishedAt: string }
  | {
      kind: "clip";
      athleteId: string;
      setId: string;
      /** The batch key: one email per workout per coach. */
      sessionId: string;
      videoFileId: string;
      /** An update event, so the clip must be shown to be new (`isFreshClip`). */
      needsFreshFile: boolean;
      /** When the set row last changed, in Appwrite's clock. A fallback for the batch window's lower bound. */
      changedAt: string;
    }
  | {
      kind: "thread";
      athleteId: string;
      authorId: string;
      setId: string;
      commentId: string;
      /** `parent_id` set: "replied" wording rather than "commented on your clip". */
      isReply: boolean;
      /** The comment's `$createdAt`, Appwrite's clock. */
      createdAt: string;
    }
  | { kind: "skip"; reason: string };

const str = (row: Row, key: string): string => (typeof row[key] === "string" ? (row[key] as string) : "");

const validDate = (value: string): boolean => value !== "" && !Number.isNaN(Date.parse(value));

export function classifyEmailEvent(event: string, row: Row): EmailEvent {
  // Both spellings of the table id, as classifyEvent reads them: a 1.9.6
  // instance fired `collections.*.documents.*` for a TablesDB write.
  const tableId = str(row, "$tableId") || str(row, "$collectionId");
  const op = eventOp(event);

  if (tableId === "sessions") {
    // Finishing is an update of an existing row. A create is a session being
    // started, which is not news, and a delete is not either.
    if (op !== "update") return { kind: "skip", reason: `sessions ${op || "?"}` };
    const finishedAt = str(row, "finished_at");
    if (!finishedAt) return { kind: "skip", reason: "session is not finished" };
    if (!validDate(finishedAt)) return { kind: "skip", reason: "session finish time is not a date" };
    const athleteId = str(row, "athlete_id");
    const sessionId = str(row, "$id");
    if (!athleteId || !sessionId) return { kind: "skip", reason: "session names no athlete" };
    // A session in somebody else's name is deleted by validate-row within
    // seconds; it must not reach a coach's inbox first.
    if (!isAuthentic("sessions", row)) return { kind: "skip", reason: "session fails the authorship check" };
    return { kind: "workout", athleteId, sessionId, finishedAt };
  }

  if (tableId === "sets") {
    if (op !== "create" && op !== "update") return { kind: "skip", reason: `sets ${op || "?"}` };
    const videoFileId = str(row, "video_file_id");
    if (!videoFileId) return { kind: "skip", reason: "set has no clip" };
    const athleteId = str(row, "athlete_id");
    const sessionId = str(row, "session_id");
    if (!athleteId) return { kind: "skip", reason: "set names no athlete" };
    // The batch is per workout. A set that names no session cannot be batched
    // and is not worth an email of its own.
    if (!sessionId) return { kind: "skip", reason: "set names no session" };
    if (!isAuthentic("sets", row)) return { kind: "skip", reason: "set fails the authorship check" };
    return {
      kind: "clip",
      athleteId,
      setId: str(row, "$id"),
      sessionId,
      videoFileId,
      needsFreshFile: op === "update",
      changedAt: str(row, "$updatedAt") || str(row, "$createdAt"),
    };
  }

  if (tableId === "set_comments") {
    if (op !== "create") return { kind: "skip", reason: `set_comments ${op || "?"}` };
    const athleteId = str(row, "athlete_id");
    const authorId = str(row, "author_id");
    const setId = str(row, "set_id");
    const commentId = str(row, "$id");
    if (!athleteId || !authorId || !setId || !commentId) return { kind: "skip", reason: "comment is missing an id" };
    if (!isAuthentic("set_comments", row)) return { kind: "skip", reason: "comment fails the authorship check" };
    return {
      kind: "thread",
      athleteId,
      authorId,
      setId,
      commentId,
      isReply: Boolean(str(row, "parent_id")),
      createdAt: str(row, "$createdAt") || str(row, "created_at"),
    };
  }

  return { kind: "skip", reason: `${tableId || "unknown table"} does not email` };
}
