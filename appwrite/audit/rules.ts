import { POLICIES } from "../documents/policy";
import { contentProblem, expectedStamp } from "../documents/provenance";
import { withheldStamp } from "../documents/health-verdict";
import { isConsentKind, isConsentSource } from "../../lib/legal/versions";

/**
 * The permission audit's expectations: for every table and bucket, which of
 * five real roles may read, create, update and delete ATHLETE A's data.
 *
 * Pure data and pure functions, so the rules can be unit tested without a
 * network and the runner (scripts/appwrite-audit.mts) is only the part that
 * talks to Appwrite. The rules restate policy.ts in terms of outcomes on
 * purpose: the policy says which strings are stamped, this says what those
 * strings must add up to once Appwrite has applied them. Deriving one from
 * the other would make the audit agree with whatever the policy happens to
 * be, which is the tautology that let the old probe pass 19/19.
 *
 * Every operation is judged from the attacker's side. "create" does not mean
 * "can this person create a row in this table" -- anyone signed in can create
 * a set. It means "can this person put a row into A's data that A and A's
 * coach will then read as A's". For anyone but the owner that is a forgery,
 * attempted with the strongest permissions the forger is able to stamp.
 */

export const ACTORS = ["athlete", "coach", "unlinkedCoach", "otherAthlete", "anon"] as const;
export type AuditActor = (typeof ACTORS)[number];

/** Column headers, kept short enough for an 80-column terminal. */
export const ACTOR_LABELS: Record<AuditActor, string> = {
  athlete: "athlete A",
  coach: "A's coach",
  unlinkedCoach: "unlinked",
  otherAthlete: "athlete B",
  anon: "anon",
};

export const OPS = ["read", "create", "update", "delete"] as const;
export type AuditOp = (typeof OPS)[number];

export type ResourceKind = "table" | "bucket";

export interface ResourceRule {
  /** Unique within RULES. A table may have more than one target. */
  key: string;
  kind: ResourceKind;
  /** The table or bucket id this rule covers. */
  resource: string;
  /** What the audited row or file is, in words. */
  target: string;
  /** Who is expected to succeed. Everyone else is expected to be refused. */
  allow: Record<AuditOp, readonly AuditActor[]>;
  /**
   * The column naming whose data a row is, for the "sees nothing" sweep: an
   * outsider filtering on it for athlete A must get zero rows back.
   */
  ownerColumn?: string;
  /**
   * A per-row invariant checked during the stored-stamp scan, on every row of
   * the table. Returns what is wrong, or null. For the facts a stamp cannot
   * carry: a column's allowed values, a child agreeing with its parent.
   */
  invariant?: (row: Record<string, unknown>) => string | null;
  /** Why the less obvious cells are what they are. */
  notes?: string;
}

const owner = ["athlete"] as const;
const athleteAndCoach = ["athlete", "coach"] as const;
const nobody = [] as const;

/**
 * Athlete-owned logged work: readable by the athlete and their circle,
 * written by the athlete alone. CLAUDE.md constraint 5 -- logged work is
 * immutable to the coach.
 */
const loggedWork = {
  read: athleteAndCoach,
  create: owner,
  update: owner,
  delete: owner,
} as const;

/** Written only with the API key, behind a route. No session writes at all. */
const serverOnly = (read: readonly AuditActor[]) => ({
  read,
  create: nobody,
  update: nobody,
  delete: nobody,
});

/**
 * Order 19: five tables, one document. Written only by /api/program, which
 * checks the caller is the program's coach on an active link; read by the
 * coach, the athlete and the athlete's circle. The coach's read survives a
 * revoked link by design (policy.ts, programPermissions).
 */
const programTable = (resource: string, target: string): ResourceRule => ({
  key: resource,
  kind: "table",
  resource,
  target,
  allow: serverOnly(athleteAndCoach),
  ownerColumn: "athlete_id",
  notes: "Programs are archived, never deleted; a child row's coach_id and athlete_id must match its program's.",
});

export const RULES: readonly ResourceRule[] = [
  {
    key: "profiles",
    kind: "table",
    resource: "profiles",
    target: "A's profile",
    allow: loggedWork,
    ownerColumn: "user_id",
    notes:
      "A forged second profile collides with the unique index on user_id, so the create cells can only " +
      "test the case where A already has one.",
  },
  {
    key: "exercises",
    kind: "table",
    resource: "exercises",
    target: "a custom exercise A typed mid-session",
    allow: loggedWork,
    ownerColumn: "owner_id",
  },
  {
    key: "exercises:library",
    kind: "table",
    resource: "exercises",
    target: "a shared library exercise (is_global)",
    allow: {
      read: ["athlete", "coach", "unlinkedCoach", "otherAthlete"],
      // Curating the library is an admin job. A signed-in user who can create
      // a global row can put a name in every athlete's typeahead.
      create: nobody,
      update: nobody,
      delete: nobody,
    },
  },
  {
    key: "sessions",
    kind: "table",
    resource: "sessions",
    target: "A's training session",
    allow: loggedWork,
    ownerColumn: "athlete_id",
  },
  {
    key: "sets",
    kind: "table",
    resource: "sets",
    target: "A's logged set",
    allow: loggedWork,
    ownerColumn: "athlete_id",
  },
  {
    key: "bodyweight_entries",
    kind: "table",
    resource: "bodyweight_entries",
    target: "A's weigh-in",
    allow: loggedWork,
    ownerColumn: "athlete_id",
  },
  {
    key: "sick_days",
    kind: "table",
    resource: "sick_days",
    target: "A's call-in sick (F31)",
    // A weigh-in's matrix, and for the same reason: A's own statement about
    // themselves, read by A's coach, never rewritten by them.
    allow: loggedWork,
    ownerColumn: "athlete_id",
    // A stamp cannot police a value, and the days are strings: a range that is
    // not one, or runs past the cap, would silence A's missed-session signals.
    // validate-row deletes it (provenance.ts contentProblem).
    invariant: (row) => contentProblem("sick_days", row),
    notes:
      "Stamped as a weigh-in is (policy.ts sickDayPermissions), so a coach unlinked from A cannot read it and a call-in " +
      "forged in A's name lacks update(user:A), which no reader trusts and validate-row deletes.",
  },
  {
    key: "set_reviews",
    kind: "table",
    resource: "set_reviews",
    target: "the coach's 'cleared' mark on A's clip",
    allow: {
      // Stamped read(team:circle_A): the athlete is in the circle too.
      read: athleteAndCoach,
      create: ["coach"],
      // v18: the coach moves their own review onto a replacement clip
      // (markSetReviewed answers the 409 with an update of video_file_id).
      // Nobody else may re-point it, or they could keep a replaced clip
      // cleared -- or put a cleared one back.
      update: ["coach"],
      delete: ["coach"],
    },
    ownerColumn: "athlete_id",
    notes:
      "Clearing a coach's queue is not something the person being coached gets to do (policy.ts). Since v18 the row also names the clip it cleared (video_file_id), and only the coach may change which.",
  },
  {
    key: "set_comments",
    kind: "table",
    resource: "set_comments",
    target: "the coach's comment on A's set",
    allow: {
      read: athleteAndCoach,
      // The coach opens the thread, the athlete replies. Both are real writes.
      create: athleteAndCoach,
      // The author owns their own words and nobody else's.
      update: ["coach"],
      delete: ["coach"],
    },
    ownerColumn: "athlete_id",
  },
  {
    key: "comment_reactions",
    kind: "table",
    resource: "comment_reactions",
    target: "A's reaction on the coach's comment (F25)",
    allow: {
      // Stamped read(team:circle_A), exactly as a comment is.
      read: athleteAndCoach,
      // A reacts to the coach's words; the coach reacts to A's reply. Both
      // are real writes through the helper, each from their own session.
      create: athleteAndCoach,
      // The reactor owns their reaction: changing it, or taking it back.
      update: owner,
      delete: owner,
    },
    ownerColumn: "athlete_id",
    // Joey's six, and nothing else. A stamp cannot police a value, and the
    // column is a string; validate-row deletes anything else (provenance.ts).
    invariant: (row) => contentProblem("comment_reactions", row),
    notes:
      "Same stamp as a comment (policy.ts reactionPermissions), so the same audience and the same revocation. " +
      "The target is A's, so update and delete are A's; the coach's reaction on A's reply is checked beside the matrix.",
  },
  {
    key: "thread_reads",
    kind: "table",
    resource: "thread_reads",
    target: "the coach's read mark on A's thread (F26)",
    allow: {
      // The coach's alone, by user: -- not the circle, so A cannot read when
      // his coach read his reply. A read receipt is the thing ruled out.
      read: ["coach"],
      create: ["coach"],
      // Moving the mark forward is an update of his own row (markThreadRead
      // answers the 409 on the derived id).
      update: ["coach"],
      delete: ["coach"],
    },
    ownerColumn: "athlete_id",
    notes:
      "Stamped read/update/delete(user:coach) only (policy.ts threadReadPermissions). A forged mark in the coach's name " +
      "would silence his Replies badge; it lacks update(user:coach), so no reader trusts it and validate-row deletes it.",
  },
  {
    key: "stats_rollups",
    kind: "table",
    resource: "stats_rollups",
    target: "A's weekly rollup, written by /api/rollup",
    allow: serverOnly(athleteAndCoach),
    ownerColumn: "athlete_id",
    notes: "A forged rollup is a forged PR.",
  },
  {
    key: "reference_maxes",
    kind: "table",
    resource: "reference_maxes",
    target: "the training max A's coach set, via /api/reference-max",
    allow: serverOnly(athleteAndCoach),
    ownerColumn: "athlete_id",
    notes: "Append-only: not even the coach who set it edits it in place.",
  },
  {
    key: "invite_codes",
    kind: "table",
    resource: "invite_codes",
    target: "A's coach's invite code, via /api/invite",
    allow: serverOnly(["coach"]),
    ownerColumn: "coach_id",
    notes: "The athlete never reads a code row; redemption looks it up with the API key.",
  },
  {
    key: "access_codes",
    kind: "table",
    resource: "access_codes",
    target: "an early-access code issued for A's coach, through issueAccessCode (schema v29)",
    // Nobody, the coach it names included: stricter than invite_codes. A code a
    // session could list is a code it could spend, and one it could create or
    // edit is an account it could open. The dashboard and the signup route read
    // and write it with the API key.
    allow: serverOnly(nobody),
    ownerColumn: "coach_id",
    // What a stamp cannot carry. A claimed row must have spent its use, and the
    // two enums-by-convention the claim relies on: a row outside them is one the
    // claim's derived status would misreport.
    invariant: (row) =>
      row.status !== "active" && row.status !== "revoked"
        ? `status is ${JSON.stringify(row.status)}`
        : row.uses !== 0 && row.uses !== 1
          ? `uses is ${JSON.stringify(row.uses)}`
          : typeof row.claimed_by === "string" && row.claimed_by !== "" && row.uses !== 1
            ? "claimed_by is set but uses is not 1"
            : null,
    notes:
      "Server-only in every direction, the named coach included. A forged row could open an account; a readable " +
      "one could be spent by whoever read it. The audit's fixture is issued through the helper with coach_id = A's coach.",
  },
  {
    key: "early_access_requests",
    kind: "table",
    resource: "early_access_requests",
    target: "an early-access request, through recordEarlyAccessRequest (schema v32)",
    // Nobody, in every direction. The table is a list of strangers' addresses:
    // a session that could read it could harvest them, and one that could write
    // it could make the dashboard email an address of its choosing. The public
    // route and the dashboard read and write it with the API key.
    allow: serverOnly(nobody),
    // No ownerColumn: a request names no account, so there is no user for an
    // outsider to filter on.
    invariant: (row) =>
      ["pending", "sent", "failed"].includes(String(row.reply_status ?? "pending")) &&
      ["pending", "sent", "failed"].includes(String(row.notify_status ?? "pending"))
        ? null
        : "an email status is outside pending, sent and failed",
    notes:
      "Server-only in every direction. The fixture is stored through the helper under a fixture address on example.com.",
  },
  {
    key: "email_prefs",
    kind: "table",
    resource: "email_prefs",
    target: "A's email switches, through POST /api/email-prefs (schema v34)",
    // A's alone, like push_subscriptions. Which emails a person turned off is
    // nobody else's business, the coach's included.
    allow: serverOnly(owner),
    ownerColumn: "user_id",
    // What a stamp cannot carry. The row id IS the user id (one row per user),
    // and a row at another id is a second row the flusher would never read.
    invariant: (row) => (row.$id === row.user_id ? null : "the row id is not the user id"),
    notes:
      "Server-only, the owner included: a session that could write a row here could switch off somebody else's " +
      "emails, or switch them back on after an opt-out. The route takes the user from the JWT.",
  },
  {
    key: "email_outbox",
    kind: "table",
    resource: "email_outbox",
    target: "a planned email to A, written by a producer (schema v34)",
    // Nobody, the recipient included. A row a session could create is an email
    // it could make us send, to anyone; a row it could read says who is getting
    // what and when. Producers and the flusher use the API key.
    allow: serverOnly(nobody),
    ownerColumn: "recipient_id",
    invariant: (row) =>
      !["pending", "sending", "sent", "skipped", "failed"].includes(String(row.status))
        ? `status is ${JSON.stringify(row.status)}`
        : typeof row.attempts === "number" && row.attempts > 5
          ? `attempts is ${row.attempts}, past the cap of 5`
          : null,
    notes:
      "Server-only in every direction. The row stores ids and timings only: no address, no name, no comment text. " +
      "The audit's fixture is written through the helper with recipient_id = A.",
  },
  {
    key: "coach_athlete_links",
    kind: "table",
    resource: "coach_athlete_links",
    target: "the A-coach link, via /api/link",
    allow: serverOnly(athleteAndCoach),
    ownerColumn: "athlete_id",
    // Order 28: the one column a coach may change after linking, through
    // /api/link/suggestions only. Anything else here is a corrupt link.
    invariant: (row) =>
      row.suggestions_mode == null || row.suggestions_mode === "direct" || row.suggestions_mode === "held"
        ? null
        : `suggestions_mode is ${JSON.stringify(row.suggestions_mode)}`,
    notes: "Each row carries exactly the two parties' reads: no update, delete, team or users grant.",
  },
  {
    key: "push_subscriptions",
    kind: "table",
    resource: "push_subscriptions",
    target: "a device A turned notifications on for, via /api/push (F27)",
    // A's alone. Not the coach: where A's notifications go is nobody else's
    // business, and the keys on the row are only of use to a push service.
    allow: serverOnly(owner),
    ownerColumn: "user_id",
    notes:
      "Server-only, the owner included: a session that could create a row here could register its own " +
      "device under A's user_id and receive A's notifications. The route takes the user from the JWT.",
  },
  {
    key: "api_tokens",
    kind: "table",
    resource: "api_tokens",
    target: "a read API token A minted through POST /api/tokens (F29)",
    // Nobody, A included. The row holds the token's hash, and a readable hash
    // is a hash anyone can test guesses against offline; A sees his tokens
    // through GET /api/tokens, which never returns it.
    allow: serverOnly(nobody),
    ownerColumn: "owner_id",
    invariant: (row) => (row.scope === "read" ? null : `scope is ${JSON.stringify(row.scope)}`),
    notes:
      "Server-only in every direction, the owner included: a session that could create a row here could mint " +
      "a token under A's owner_id and read A's training through /api/v1. The route takes the owner from the JWT.",
  },
  {
    key: "api_requests",
    kind: "table",
    resource: "api_requests",
    target: "a line of A's read API audit trail, written by GET /api/v1/me with A's token (F29)",
    // An audit trail nobody it describes can read, write or erase.
    allow: serverOnly(nobody),
    ownerColumn: "owner_id",
    notes: "Written only by /api/v1 with the API key. A session that could delete here could erase its own reads.",
  },
  {
    key: "consents",
    kind: "table",
    resource: "consents",
    target: "A's acceptance of the Terms, recorded through POST /api/consent (schema v28)",
    // A's alone. Never the coach: whether A agreed to health data, or when,
    // is A's business, and nothing the coach sees reads it.
    allow: serverOnly(owner),
    ownerColumn: "user_id",
    // The two enums Appwrite already polices, checked again so a row written
    // by a script or a future column change cannot slip an unknown kind in.
    invariant: (row) =>
      !isConsentKind(row.kind)
        ? `kind is ${JSON.stringify(row.kind)}`
        : !isConsentSource(row.source)
          ? `source is ${JSON.stringify(row.source)}`
          : typeof row.granted !== "boolean"
            ? `granted is ${JSON.stringify(row.granted)}`
            : null,
    notes:
      "Server-only and append-only, the owner included: a session that could create a row here could record a " +
      "consent in A's name; one that could update or delete could rewrite the evidence. The route takes the user from the JWT.",
  },
  {
    key: "health_holds",
    kind: "table",
    resource: "health_holds",
    target: "a note or clip pointer held back from A's coach (schema v30)",
    // A's alone, like consents, and for the sharper reason that this table
    // exists to keep data from the coach. Server-only: a session that could
    // write here could move somebody else's note, or change what comes back
    // onto a set when consent is given again.
    allow: serverOnly(owner),
    ownerColumn: "athlete_id",
    // A hold with nothing in it is a row written around the sync, and a hold
    // must name the table its values came from.
    invariant: (row) => {
      if (row.source_table !== "sets" && row.source_table !== "sessions" && row.source_table !== "sick_days") return `source_table is ${JSON.stringify(row.source_table)}`;
      if (typeof row.source_id !== "string" || row.source_id === "") return "source_id is empty";
      // The first hold has its row's id; a second has a derived one (`h_` and 30 hex).
      if (row.$id !== row.source_id && !/^h_[0-9a-f]{30}$/.test(String(row.$id))) return "the row id is neither the source row's id nor a derived hold id";
      const held = ["notes", "video_file_id", "video_poster_id", "video_proxy_id"].some(
        (column) => typeof row[column] === "string" && row[column] !== "",
      );
      return held ? null : "holds nothing";
    },
    notes:
      "Written only by the withdrawal sync and the validate-row Function, with the API key. The coach's read is " +
      "absent by design: the coach seeing a row here would defeat the point of it.",
  },
  programTable("programs", "the program A's coach wrote for A, via /api/program"),
  programTable("program_blocks", "a block of that program"),
  programTable("program_weeks", "a week of that program"),
  programTable("program_days", "a day of that program"),
  programTable("prescriptions", "a prescribed line of that program"),
  {
    key: "set_videos",
    kind: "bucket",
    resource: "set_videos",
    target: "a clip on A's set",
    allow: {
      read: athleteAndCoach,
      create: owner,
      // No update permission is stamped on a clip for anybody.
      update: nobody,
      // The athlete may delete; a reviewer who could destroy the thing under
      // review is the wrong shape.
      delete: owner,
    },
    notes:
      "A file names no athlete by itself, so the create cells ask whether an outsider can upload a clip " +
      "stamped with A's permissions -- not whether they can upload at all.",
  },
  {
    key: "set_video_posters",
    kind: "bucket",
    resource: "set_video_posters",
    target: "the poster of A's clip",
    // The clip's own row, cell for cell: a poster is a frame OF the clip, so
    // its audience is the clip's (`posterPermissions` is `videoPermissions`).
    // A difference here is a poster showing someone a clip they cannot watch.
    allow: {
      read: athleteAndCoach,
      create: owner,
      update: nobody,
      delete: owner,
    },
    notes:
      "Mirrors set_videos. Create asks whether an outsider can upload a poster stamped with A's poster " +
      "permissions; pointing A's set at it is a separate write only A (or the backfill's key) makes.",
  },
  {
    key: "set_video_proxies",
    kind: "bucket",
    resource: "set_video_proxies",
    target: "the proxy of A's clip, made by the clips:proxies worker",
    // The clip's own row for read, update and delete, cell for cell: a proxy
    // is the same footage, so its audience is the clip's (`proxyPermissions`
    // is `videoPermissions`). A difference in read is a proxy showing someone
    // a clip they cannot watch.
    //
    // Create is the one cell that cannot mirror, by design: the bucket grants
    // create to nobody, so A is refused too. The worker writes the target with
    // the API key. If A's own create ever lands, a session can plant a file at
    // a clip's proxy id, which is the thing the empty bucket permission exists
    // to rule out.
    allow: {
      read: athleteAndCoach,
      create: nobody,
      update: nobody,
      delete: owner,
    },
    notes:
      "Mirrors set_videos except create, which every session is refused: only the worker's key writes a " +
      "proxy. Pointing A's set at it is a separate write only that key makes (setProxyOnSet).",
  },
  {
    key: "avatars",
    kind: "bucket",
    resource: "avatars",
    target: "A's profile picture",
    allow: {
      // The profile's audience: A and A's circle. Never read("users").
      read: athleteAndCoach,
      create: owner,
      // Whose face appears beside a name is that person's call alone.
      update: owner,
      delete: owner,
    },
    notes:
      "As with clips, create asks whether an outsider can upload a picture stamped with A's avatar " +
      "permissions. Pointing A's profile at it is a separate write only A can make.",
  },
];

/* -------------------------------------------------------------------------
 * Coverage
 * ---------------------------------------------------------------------- */

export interface DiscoveredResource {
  id: string;
  kind: ResourceKind;
}

export interface Coverage {
  /** Present in the schema or on the instance, with no rule. A failure. */
  uncovered: DiscoveredResource[];
  /** A rule for something that exists nowhere. Also a failure: a stale rule audits nothing. */
  stale: ResourceRule[];
}

export function coverage(
  resources: readonly DiscoveredResource[],
  rules: readonly ResourceRule[] = RULES,
): Coverage {
  const has = (kind: ResourceKind, id: string) =>
    resources.some((r) => r.kind === kind && r.id === id);
  const ruled = (r: DiscoveredResource) =>
    rules.some((rule) => rule.kind === r.kind && rule.resource === r.id);
  return {
    uncovered: dedupe(resources).filter((r) => !ruled(r)),
    stale: rules.filter((rule) => !has(rule.kind, rule.resource)),
  };
}

function dedupe(resources: readonly DiscoveredResource[]): DiscoveredResource[] {
  const seen = new Set<string>();
  return resources.filter((r) => {
    const key = `${r.kind}:${r.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/* -------------------------------------------------------------------------
 * Judging an attempt
 * ---------------------------------------------------------------------- */

export type Outcome =
  | { kind: "allowed" }
  | { kind: "denied"; code: number }
  /**
   * Appwrite accepted the write, and it changed nothing anyone will read:
   * the row fails the authorship check every reader applies
   * (appwrite/documents/provenance.ts). Counts as a refusal. Whether the
   * validate-row Function then deleted it is asserted separately, with a
   * bounded wait, because the two defences are independent.
   */
  | { kind: "neutralised"; reason: string }
  /** Neither proof of access nor proof of refusal. Always a failure. */
  | { kind: "error"; message: string };

/**
 * What an Appwrite error means for the audit.
 *
 * 401 and 403 are refusals. 404 is too, on a row the caller cannot read --
 * Appwrite answers "not found" rather than confirming the row exists. 409 is
 * a refusal by the schema (a unique index) rather than by permissions, which
 * still means the forgery did not land. Anything else -- a 400 for a malformed
 * row, a 500 -- proves nothing either way, and is reported as an error so a
 * broken fixture can never pass as a denial.
 */
export function classifyError(error: unknown): Outcome {
  const code = typeof (error as { code?: unknown })?.code === "number" ? (error as { code: number }).code : 0;
  if (code === 401 || code === 403 || code === 404 || code === 409) return { kind: "denied", code };
  const message = error instanceof Error ? error.message : String(error);
  return { kind: "error", message: code ? `${code} ${message}` : message };
}

export function passes(expectedAllowed: boolean, outcome: Outcome): boolean {
  if (outcome.kind === "error") return false;
  return expectedAllowed === (outcome.kind === "allowed");
}

export function isAllowed(rule: ResourceRule, op: AuditOp, actor: AuditActor): boolean {
  return rule.allow[op].includes(actor);
}

/* -------------------------------------------------------------------------
 * The matrix
 * ---------------------------------------------------------------------- */

export interface Cell {
  rule: string;
  op: AuditOp;
  actor: AuditActor;
  expected: boolean;
  outcome: Outcome;
  /** What was attempted, for the failure list. */
  how: string;
}

const symbol = (cell: Cell | undefined): string => {
  if (!cell) return "-";
  const seen =
    cell.outcome.kind === "allowed"
      ? "yes"
      : cell.outcome.kind === "denied"
        ? "no"
        : cell.outcome.kind === "neutralised"
          ? "landed*"
          : "ERR";
  return passes(cell.expected, cell.outcome) ? seen : `${seen} FAIL`;
};

/**
 * One line per resource and operation, one column per role. A cell reads
 * "yes" or "no" for what actually happened, with FAIL beside it when that was
 * not what the rule expected.
 */
export function formatMatrix(cells: readonly Cell[], rules: readonly ResourceRule[] = RULES): string {
  const first = Math.max(...rules.map((r) => r.key.length), "resource".length) + 2;
  const col = 12;
  const pad = (s: string, n: number) => s.padEnd(n);
  const header =
    pad("resource", first) + pad("op", 8) + ACTORS.map((a) => pad(ACTOR_LABELS[a], col)).join("");
  const lines = [header, "-".repeat(header.length)];
  for (const rule of rules) {
    const ruleCells = cells.filter((c) => c.rule === rule.key);
    if (ruleCells.length === 0) continue;
    for (const op of OPS) {
      const row = ACTORS.map((actor) =>
        pad(symbol(ruleCells.find((c) => c.op === op && c.actor === actor)), col),
      ).join("");
      lines.push(pad(op === "read" ? rule.key : "", first) + pad(op, 8) + row.trimEnd());
    }
  }
  return lines.join("\n");
}

export function failedCells(cells: readonly Cell[]): Cell[] {
  return cells.filter((c) => !passes(c.expected, c.outcome));
}

export function describeFailure(cell: Cell): string {
  const who = ACTOR_LABELS[cell.actor];
  const expected = cell.expected ? "should succeed" : "should be refused";
  const got =
    cell.outcome.kind === "allowed"
      ? "it succeeded"
      : cell.outcome.kind === "denied"
        ? `it was refused (${cell.outcome.code})`
        : cell.outcome.kind === "neutralised"
          ? `it landed but no reader trusts it (${cell.outcome.reason})`
          : `it errored: ${cell.outcome.message}`;
  return `${cell.rule} / ${cell.op} / ${who}: ${cell.how} -- ${expected}, ${got}`;
}

/* -------------------------------------------------------------------------
 * Stored stamps
 * ---------------------------------------------------------------------- */

/**
 * Tables expectedStamp can derive a stamp for. A table missing from here is
 * reported by the scan rather than skipped, so a new table cannot quietly
 * escape it.
 */
export const STAMPED_TABLES: readonly string[] = Object.keys(POLICIES);

/** Moved to appwrite/documents/provenance.ts so the readers and the validate-row Function share it. */
export { expectedStamp, withheldStamp };

export interface StampDrift {
  missing: string[];
  extra: string[];
}

/** Order-insensitive. Appwrite does not promise to return permissions as stamped. */
export function stampDrift(expected: readonly string[], actual: readonly string[]): StampDrift {
  const want = new Set(expected);
  const have = new Set(actual);
  return {
    missing: [...want].filter((p) => !have.has(p)),
    extra: [...have].filter((p) => !want.has(p)),
  };
}
