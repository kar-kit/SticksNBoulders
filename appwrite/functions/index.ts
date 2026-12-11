import { HEALTH_CONSENT_VERSION } from "@/lib/legal/versions";
import { VALIDATED_TABLES } from "../documents/provenance";
import { DATABASE_ID } from "../schema";

/**
 * Appwrite Functions, as code.
 *
 * The same rule as the schema: never click one into existence in the console.
 * `npm run appwrite:functions` creates or updates each function below, bundles
 * its source, uploads a deployment and waits for the build -- one command,
 * idempotent, safe to re-run.
 */

export interface FunctionSpec {
  /** The function id on the instance. Fixed, so re-deploying finds it. */
  id: string;
  name: string;
  /** Why it exists, in the product's terms. */
  purpose: string;
  runtime: "node-22";
  /** Directory under functions/, holding src/main.ts. */
  dir: string;
  /** Events that trigger it. Both spellings: see docs/appwrite-events.md. */
  events: readonly string[];
  /** Scopes of the per-execution API key. The least that does the job. */
  scopes: readonly string[];
  timeoutSeconds: number;
  /** Environment variables the function reads. Never a secret; it has a dynamic key. */
  variables: Readonly<Record<string, string>>;
  /**
   * Variables whose VALUES are secrets (F27: the VAPID keys). Named here,
   * never valued: `appwrite:functions` copies each from the deploying shell's
   * environment into a secret Function variable, and refuses to deploy the
   * function if one is missing.
   */
  secrets?: readonly string[];
}

/**
 * Create AND update on every table a session can write. Both event spellings
 * because 1.9.6 fired the `collections.*.documents` form for a TablesDB write
 * (docs/appwrite-events.md); a later version may fire the other. The Function
 * filters by table itself, so a new writable table is covered the day it is
 * added to USER_WRITABLE_TABLES.
 */
const rowEvents = (op: "create" | "update") => [
  `databases.${DATABASE_ID}.collections.*.documents.*.${op}`,
  `databases.${DATABASE_ID}.tables.*.rows.*.${op}`,
];

/**
 * Deletes of comments only, never of every table (F25). The one delete the
 * Function acts on is a comment's, to take its reactions with it
 * (provenance.ts, `cascadeFor`), and subscribing to every delete in the
 * database would run an execution per removed set, review and weigh-in to do
 * nothing. Both spellings, for the reason `rowEvents` carries both.
 */
/**
 * B1 (docs/health-consent-gate.md): a clip or a poster uploaded. The Function
 * removes one whose athlete does not hold the health consent, but only while
 * HEALTH_CONSENT_GATE is "on"; off, which is how it is deployed, it answers
 * "skip" and does nothing. Creates only, in the two buckets an athlete writes
 * to: the proxy bucket is the worker's, and an update or delete is not news.
 */
const healthUploadEvents = ["set_videos", "set_video_posters"].map(
  (bucket) => `buckets.${bucket}.files.*.create`,
);

/**
 * B1: a set or a session deleted while its note or clip was held. The Function
 * removes the hold and the held files with it (health-gate-fn.ts
 * `cascadeHeldDelete`). Only with the gate on: one execution per deleted set
 * is a cost nobody should pay for a gate that is off.
 */
const healthCascadeEvents = ["sets", "sessions", "sick_days"].flatMap((table) => [
  `databases.${DATABASE_ID}.collections.${table}.documents.*.delete`,
  `databases.${DATABASE_ID}.tables.${table}.rows.*.delete`,
]);

const commentDeleteEvents = [
  `databases.${DATABASE_ID}.collections.set_comments.documents.*.delete`,
  `databases.${DATABASE_ID}.tables.set_comments.rows.*.delete`,
];

/**
 * F27. A set gaining a clip arrives as a create (rare: the offline queue
 * writes the set first) or as an update (attachVideo), and an athlete's reply
 * as a comment create. Sets, comments and (F31) sick days only, never every
 * table: this one does network I/O per execution, and an execution per
 * weigh-in or rollup to do nothing is waste. Both spellings, for the reason
 * `rowEvents` has both.
 */
const notifyEvents = [
  ...(["create", "update"] as const).flatMap((op) => [
    `databases.${DATABASE_ID}.collections.sets.documents.*.${op}`,
    `databases.${DATABASE_ID}.tables.sets.rows.*.${op}`,
  ]),
  `databases.${DATABASE_ID}.collections.set_comments.documents.*.create`,
  `databases.${DATABASE_ID}.tables.set_comments.rows.*.create`,
  // F31: an athlete calling in sick. Creates only: ending or cancelling one
  // is an update or a delete, and neither is news.
  `databases.${DATABASE_ID}.collections.sick_days.documents.*.create`,
  `databases.${DATABASE_ID}.tables.sick_days.rows.*.create`,
];

/**
 * Email producers, kinds 3 (workout completed), 5 (clips ready), 6 and 7
 * (comments). Sets and comments are already in `notifyEvents`; the one new
 * subscription is a session being UPDATED, which is how `finishSession`
 * arrives (the athlete's browser writes it directly, so no server route sees
 * it). Updates only: starting a session is not news. Both spellings, for the
 * reason `rowEvents` has both.
 *
 * Present only when the deploying shell sets EMAIL_PRODUCERS=on. A session is
 * updated a few times per athlete per day, and an execution per update to do
 * nothing is waste while the email flusher is not live.
 */
const emailSessionEvents = [
  `databases.${DATABASE_ID}.collections.sessions.documents.*.update`,
  `databases.${DATABASE_ID}.tables.sessions.rows.*.update`,
];

/**
 * The Function specs for a deploy.
 *
 * B1 (docs/health-consent-gate.md): everything the health gate adds, namely
 * the upload and delete events, the file scopes and the HEALTH_CONSENT_GATE
 * variable, is present only when the deploying shell says so. Run
 * `npm run appwrite:functions` with HEALTH_CONSENT_GATE unset and the specs
 * are what they were before B1; with `HEALTH_CONSENT_GATE=on` they gain it;
 * with `=off` the variable is written as "off" (how a gate is switched off
 * again after it was on). Events and scopes are deploy-time configuration, so
 * this is the only place they can be conditional.
 */
export function buildFunctions(env: Record<string, string | undefined> = process.env): readonly FunctionSpec[] {
  const gate = env.HEALTH_CONSENT_GATE;
  const on = gate === "on";
  // Email producers: off unless the deploying shell says `on`. With `off` the
  // variable is written as "off", which is how they are switched off again
  // after they were on (and the sessions subscription goes with them).
  const emailProducers = env.EMAIL_PRODUCERS;
  const emailsOn = emailProducers === "on";
  const emailVariable: Record<string, string> =
    emailProducers === "on" || emailProducers === "off" ? { EMAIL_PRODUCERS: emailProducers } : {};
  // With the gate named, the wording the app asks for travels with it, from
  // lib/legal/versions.ts, so a wording bump is one redeploy and the Functions
  // never read a valid new grant as "outdated" (round-2 L3). Unset, nothing
  // is written: the specs are what they were before B1.
  const gateVariable: Record<string, string> =
    gate === "on" || gate === "off" ? { HEALTH_CONSENT_GATE: gate, HEALTH_CONSENT_VERSION } : {};
  return [
  {
    id: "validate-row",
    name: "validate-row",
    purpose:
      `Deletes a row in ${VALIDATED_TABLES.join(", ")} whose stored permissions do not prove its ` +
      "owner wrote it, or that carries a value no honest write produces (a reaction outside the six, a " +
      "sick range that is not a range). " +
      "Appwrite polices who reads a row, not what the row claims; this is the server half of the fix " +
      "for the 27 Sep 2026 forgery finding (docs/permission-audit.md). Since F25 it also removes a " +
      "deleted comment's reactions, which its author has no right to delete themselves.",
    runtime: "node-22",
    dir: "validate-row",
    events: [
      ...rowEvents("create"),
      ...rowEvents("update"),
      ...commentDeleteEvents,
      ...(on ? [...healthUploadEvents, ...healthCascadeEvents] : []),
    ],
    // Rows. With the health gate on (B1), also files: it re-stamps a clip that
    // a held row points at and removes one uploaded without consent. Not a
    // user, not a team.
    scopes: [
      "rows.read",
      "rows.write",
      "documents.read",
      "documents.write",
      ...(on ? ["files.read", "files.write"] : []),
    ],
    timeoutSeconds: 15,
    variables: {
      // "true" logs the verdict and deletes nothing. The kill switch for a bad
      // policy change: flip it in the console or re-run appwrite:functions.
      VALIDATOR_DRY_RUN: "false",
      ...gateVariable,
    },
  },
  // Created after validate-row and must stay after it: the worker runs the
  // Functions for one event in creation order, and a failure re-throws out of
  // the loop (docs/appwrite-events.md). notify never fails an execution, but
  // the validator is the one that must not depend on that.
  {
    id: "notify",
    name: "notify",
    purpose:
      "Web push to a coach's devices when an athlete puts a clip on a set, replies in a thread (F27) or " +
      "calls in sick (F31). " +
      "Recipients are the coaches on an active link to the athlete, never the athlete themselves; " +
      "collapse per athlete happens in the service worker. Removes a device the push service says is gone " +
      "(docs/push-notifications.md). With EMAIL_PRODUCERS=on it also PLANS notification emails (a finished " +
      "workout, clips ready, a coach's comment, an athlete's reply) as email_outbox rows, ids and timings only; " +
      "it sends none and reads no address (docs/email-producers.md).",
    runtime: "node-22",
    dir: "notify",
    events: [...notifyEvents, ...(emailsOn ? emailSessionEvents : [])],
    // Read the link, the profile, the exercise and the coach's devices; write
    // a device row (a timestamp, or its removal) and, with EMAIL_PRODUCERS on,
    // an email_outbox row. No users scope: the Function never reads an
    // address, the flusher does. files.read is for the
    // clip's $createdAt, which is how an update that attached a clip is told
    // from one that edited reps.
    scopes: ["rows.read", "rows.write", "documents.read", "documents.write", "files.read"],
    timeoutSeconds: 15,
    variables: {
      // "true" classifies and logs, sends and writes nothing.
      NOTIFY_DRY_RUN: "false",
      ...gateVariable,
      ...emailVariable,
    },
    secrets: ["NEXT_PUBLIC_VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"],
  },
  ];
}

export const FUNCTIONS: readonly FunctionSpec[] = buildFunctions();
