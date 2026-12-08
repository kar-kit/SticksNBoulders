import type { Row } from "@/appwrite/documents/provenance";
import { PUSH_TABLE, prefsOf } from "@/appwrite/documents/push";
import { deliver, targetOf, type DeliverDeps, type DeliverResult } from "./deliver";
import { clipMessage, replyMessage, sickMessage, type PushMessage } from "./message";
import { classifyEvent, isFreshClip, recipientsFor } from "./notify-event";

/**
 * The notify Function's whole job, minus the transport (F27).
 *
 * functions/notify/src/main.ts wires this to fetch and web-push; the tests
 * wire it to fakes. One database event in, at most one message per coach
 * device out.
 */

export interface NotifyReader {
  /** Rows where every column equals the value given (an array is "any of"). */
  listRows(tableId: string, where: Readonly<Record<string, string | readonly string[]>>, limit: number): Promise<Row[]>;
  getRow(tableId: string, rowId: string): Promise<Row | null>;
  /** The file's `$createdAt`, or null when it cannot be read. */
  fileCreatedAt(bucketId: string, fileId: string): Promise<string | null>;
}

export interface DispatchDeps extends DeliverDeps {
  reader: NotifyReader;
  now: () => Date;
  /**
   * B1 (docs/health-consent-gate.md): whether the athlete holds the health
   * consent. Given only while HEALTH_CONSENT_GATE is on. A clip is health
   * data, so a clip notification for an athlete without it is not sent: the
   * coach cannot see the clip, and a lock screen must not say it exists.
   * Null (could not be read, or a wording this deploy does not know) is
   * decided by what the push carries (round-2 L2). A clip push carries the
   * athlete's name, the exercise and "ready to review": no health text, so it
   * still sends, as before, because a missed notification is a shrug. A reply
   * push carries the athlete's own words on the lock screen, which is health
   * text the sync would hide from the coach, so it fails closed: not sent.
   */
  healthConsent?: (athleteId: string) => Promise<boolean | null>;
}

export type DispatchResult =
  | { action: "skip"; reason: string }
  | ({ action: "sent"; kind: PushMessage["kind"]; tag: string; recipients: number; devices: number } & DeliverResult);

/** One athlete's coaches, at most. A coach with more than a handful of devices is not a case to page for. */
const LINKS_PAGE = 25;
const DEVICES_PAGE = 100;

const str = (row: Row | null, key: string): string | null =>
  row && typeof row[key] === "string" && row[key] ? (row[key] as string) : null;

export async function dispatch(deps: DispatchDeps, event: string, row: Row): Promise<DispatchResult> {
  const classified = classifyEvent(event, row);
  if (classified.kind === "skip") return { action: "skip", reason: classified.reason };

  // A reply is the athlete's own health text too: hidden from the coach, so
  // not announced to them. A call-in is not gated (its dates are the call-in).
  if ((classified.kind === "clip" || classified.kind === "reply") && deps.healthConsent) {
    const held = await deps.healthConsent(classified.athleteId);
    if (held === false) return { action: "skip", reason: "athlete does not hold the health consent" };
    if (held === null && classified.kind === "reply") {
      return { action: "skip", reason: "consent could not be read, and a reply carries the athlete's own words" };
    }
  }

  if (classified.kind === "clip" && classified.needsFreshFile) {
    const createdAt = await deps.reader.fileCreatedAt("set_videos", classified.videoFileId);
    if (!isFreshClip(createdAt, deps.now())) {
      return { action: "skip", reason: "set updated, clip is not new" };
    }
  }

  const links = await deps.reader.listRows(
    "coach_athlete_links",
    { athlete_id: classified.athleteId, status: "active" },
    LINKS_PAGE,
  );
  const coaches = recipientsFor(links, classified.athleteId);
  if (coaches.length === 0) return { action: "skip", reason: "no active coach to tell" };

  // A call-in sick has no switch of its own: a coach who muted clips or
  // replies must still hear that an athlete is ill, and every device that is
  // on at all gets it. [Inference] -- a third switch is one column on
  // push_subscriptions if Ruairi wants one (docs/call-in-sick.md).
  const wants = classified.kind === "clip" ? "clips" : classified.kind === "reply" ? "replies" : null;
  const devices = (await deps.reader.listRows(PUSH_TABLE, { user_id: coaches }, DEVICES_PAGE)).filter(
    // Belt and braces over the query, as for the links: only a recipient's
    // device, and only one that wants this kind.
    (device) => coaches.includes(device.user_id as string) && (wants === null || prefsOf(device)[wants]),
  );
  const targets = devices.map(targetOf).filter((t) => t !== null);
  if (targets.length === 0) return { action: "skip", reason: wants ? `no coach device wants ${wants}` : "no coach device is on" };

  const athleteName = str(await deps.reader.getRow("profiles", classified.athleteId).catch(() => null), "display_name");
  const message =
    classified.kind === "sick"
      ? sickMessage({
          athleteId: classified.athleteId,
          athleteName,
          sickId: classified.sickId,
          startsOn: classified.startsOn,
          endsOn: classified.endsOn,
        })
      : classified.kind === "clip"
      ? clipMessage({
          athleteId: classified.athleteId,
          athleteName,
          setId: classified.setId,
          videoFileId: classified.videoFileId,
          exerciseName: classified.exerciseId
            ? str(await deps.reader.getRow("exercises", classified.exerciseId).catch(() => null), "name")
            : null,
        })
      : replyMessage({
          athleteId: classified.athleteId,
          athleteName,
          setId: classified.setId,
          commentId: classified.commentId,
          body: classified.body,
        });

  const result = await deliver(deps, targets, message);
  return {
    action: "sent",
    kind: message.kind,
    tag: message.tag,
    recipients: coaches.length,
    devices: targets.length,
    ...result,
  };
}
