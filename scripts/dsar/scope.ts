/**
 * Which rows and files are about a person, and what erasure does to each.
 *
 * Pure. Driven by the schema-as-code, so a table added later without a rule
 * here fails `npm test` (./scope.test.ts) instead of being silently skipped by
 * an access request or left behind by an erasure. docs/dsar-runbook.md has the
 * reasoning per table; this file is the decision.
 */
import { schema } from "../../appwrite/schema";
import { circleTeamId } from "../../appwrite/documents/circle";
import { programPermissions } from "../../appwrite/documents/policy";
import { personColumnsOf, principalOf } from "../e2e-fixture-scope";
import { subjectHash } from "./oplog";
import type { StoredRow } from "./store";

export type Action = "delete" | "anonymise" | "retain";

/**
 * What erasure does to a person's consent evidence. THE switch for Joey's
 * decision of 29 Nov 2026, pending a solicitor [SME to confirm]:
 *
 * - "minimise" (current): keep each row as evidence that a consent was given
 *   or withdrawn, but with `user_id` replaced by a hash (consentSubjectId)
 *   and the row's permissions emptied, so it names and grants nobody.
 * - "delete": delete every consent row like any other row.
 *
 * Flipping it is this one line; scope.test.ts covers both values.
 */
export type ConsentErasure = "minimise" | "delete";
export const CONSENTS_ON_ERASURE: ConsentErasure = "minimise";

/**
 * What an erased coach's id is overwritten with where another athlete's row
 * must keep a value: `reference_maxes.recorded_by` (required, so it cannot be
 * null). A leading underscore is not allowed in an Appwrite id, so this can
 * never be a real account's id, and lib/coach/athlete-view.ts reads any
 * recorder that is neither the viewer nor the athlete as somebody else.
 */
export const ERASED_PLACEHOLDER = "_erased_user";

/**
 * Per table, per person column: what happens to a row whose column names the
 * person being erased.
 *
 * - delete: the default. The person's own rows, and rows someone else wrote
 *   about them where the column is required and no placeholder is safe.
 * - anonymise: the row stays for somebody else's sake, with the person taken
 *   out of it (anonymisePatch):
 *   - program tables' `athlete_id`: a program a coach wrote for the person
 *     becomes that coach's unassigned template, its free-text notes and
 *     calendar dates cleared, structure kept (docs/coach-links.md);
 *   - `reference_maxes.recorded_by`: another athlete's max the person typed as
 *     coach keeps its number, with the recorder overwritten by
 *     ERASED_PLACEHOLDER;
 *   - `consents.user_id`, while CONSENTS_ON_ERASURE is "minimise";
 *   - `access_codes.claimed_by` and `access_codes.coach_id` (v29): a code is
 *     Joey's record of who he let in, so it survives the person it names, with
 *     that person overwritten by ERASED_PLACEHOLDER (and a claimant's label
 *     cleared, because it is his note about them: a first name or initials).
 * - retain: unused today; kept so a future rule can say so explicitly.
 *
 * When one row matches several columns, delete beats anonymise beats retain.
 *
 * No placeholder on comments, reactions, reviews or read marks: their author
 * column is what `provenance.ts` proves against the row's
 * update stamp for the author, so a placeholder author is a row every
 * reader drops and `validate-row` deletes. Deleting is the honest version.
 */
export function erasureRules(consents: ConsentErasure): Readonly<Record<string, Readonly<Record<string, Action>>>> {
  return {
    profiles: { user_id: "delete" },
    exercises: { owner_id: "delete" },
    sessions: { athlete_id: "delete" },
    sets: { athlete_id: "delete" },
    set_reviews: { athlete_id: "delete", coach_id: "delete" },
    set_comments: { athlete_id: "delete", author_id: "delete" },
    comment_reactions: { athlete_id: "delete", author_id: "delete" },
    thread_reads: { athlete_id: "delete", coach_id: "delete" },
    bodyweight_entries: { athlete_id: "delete" },
    stats_rollups: { athlete_id: "delete" },
    reference_maxes: { athlete_id: "delete", recorded_by: "anonymise" },
    programs: { coach_id: "delete", athlete_id: "anonymise" },
    program_blocks: { coach_id: "delete", athlete_id: "anonymise" },
    program_weeks: { coach_id: "delete", athlete_id: "anonymise" },
    program_days: { coach_id: "delete", athlete_id: "anonymise" },
    prescriptions: { coach_id: "delete", athlete_id: "anonymise" },
    invite_codes: { coach_id: "delete" },
    // Both columns are optional strings the placeholder fits. Unlike the coach's
    // invite code, which is the coach's own and goes with them, an access code
    // belongs to the issuer: erasing a coach must not erase the record that a
    // third person was let in, and erasing a claimant must not reopen the code.
    access_codes: { coach_id: "anonymise", claimed_by: "anonymise" },
    // v30. No person column: a request for early access is keyed by an email
    // address, not by an account, so no user id finds it and an account erasure
    // leaves it alone on purpose (a coach who asked for access and a coach with
    // an account are not necessarily the same address). Erasing one is the
    // dashboard's Delete button, docs/early-access.md.
    early_access_requests: {},
    coach_athlete_links: { athlete_id: "delete", coach_id: "delete" },
    push_subscriptions: { user_id: "delete" },
    // v34. Their own switches go with them. The outbox row names the recipient
    // only by id (no address, name or text), so erasing the recipient deletes
    // their planned and past emails; a row that merely concerns them as the
    // subject (a coach's "workout completed") names their session id, which the
    // flusher finds gone and skips as empty. Resend's own send log and a
    // mailbox are not ours to erase: docs/email-notifications.md.
    email_prefs: { user_id: "delete" },
    email_outbox: { recipient_id: "delete" },
    api_tokens: { owner_id: "delete" },
    api_requests: { owner_id: "delete" },
    sick_days: { athlete_id: "delete" },
    consents: { user_id: consents === "minimise" ? "anonymise" : "delete" },
    // v30: the athlete's own held notes and clip pointers. Their data, so it
    // goes with them; nobody else's row names them.
    health_holds: { athlete_id: "delete" },
  };
}

export const ERASURE = erasureRules(CONSENTS_ON_ERASURE);

/**
 * The id a minimised consent row carries instead of the person's: "h" and
 * the first 35 hex characters of the operator log's subject hash, which is
 * the 36 characters `consents.user_id` holds. It matches the log line for the
 * same erasure by prefix, and is not a valid-looking account id (20 chars).
 */
export function consentSubjectId(userId: string): string {
  return `h${subjectHash(userId).slice("sha256:".length, "sha256:".length + 35)}`;
}

/**
 * The order rows are erased in: children before the rows they hang off, so a
 * run that stops half-way never leaves a reaction whose comment is gone, or a
 * prescription whose program is gone. Appwrite has no foreign keys, so this is
 * about what a reader meets after a partial failure, not about the database
 * refusing. `profiles` is last because it is what names the person on every
 * other screen. Links come after the programs a coach wrote, so a coach's
 * athletes stay listed for the operator until the very end.
 */
export const ERASE_ORDER: readonly string[] = [
  // Before the sets and sessions whose values it holds, so a stopped run never
  // leaves a hold pointing at nothing the operator can still see.
  "health_holds",
  "comment_reactions",
  "set_comments",
  "thread_reads",
  "set_reviews",
  "sets",
  "sessions",
  "stats_rollups",
  "bodyweight_entries",
  "sick_days",
  "reference_maxes",
  "prescriptions",
  "program_days",
  "program_weeks",
  "program_blocks",
  "programs",
  "exercises",
  "invite_codes",
  "access_codes",
  "early_access_requests",
  "coach_athlete_links",
  "push_subscriptions",
  "email_outbox",
  "email_prefs",
  "api_requests",
  "api_tokens",
  "consents",
  "profiles",
];

/**
 * The column naming who wrote a row, on tables where the writer is not simply
 * the row's subject. Used to flag rows somebody else wrote about the person
 * (a coach's comment, review or program) in the export.
 */
export const AUTHOR_COLUMN: Readonly<Record<string, string>> = {
  set_comments: "author_id",
  comment_reactions: "author_id",
  set_reviews: "coach_id",
  thread_reads: "coach_id",
  reference_maxes: "recorded_by",
  programs: "coach_id",
  program_blocks: "coach_id",
  program_weeks: "coach_id",
  program_days: "coach_id",
  prescriptions: "coach_id",
  invite_codes: "coach_id",
};

const WITHHELD = "[withheld: credential]";

/**
 * Columns that are the person's data but work as credentials, and so never go
 * into a file that is emailed. A token hash can be tested against guesses
 * offline (docs/read-api.md); a push endpoint plus its keys lets anyone send
 * the device notifications. The export says each one exists and withholds it.
 */
export const WITHHELD_COLUMNS: Readonly<Record<string, Readonly<Record<string, (value: unknown) => unknown>>>> = {
  api_tokens: { token_hash: () => WITHHELD },
  push_subscriptions: {
    endpoint: (value) => {
      try {
        return `${new URL(String(value)).origin}/[withheld]`;
      } catch {
        return WITHHELD;
      }
    },
    endpoint_hash: () => WITHHELD,
    p256dh: () => WITHHELD,
    auth: () => WITHHELD,
  },
};

export const BUCKET_IDS: readonly string[] = schema.buckets.map((b) => b.id);
export const TABLE_IDS: readonly string[] = schema.tables.map((t) => t.id);

/** Columns naming a person, per table, from the schema. */
export function personColumns(tableId: string): string[] {
  const table = schema.tables.find((t) => t.id === tableId);
  return table ? personColumnsOf(table) : [];
}

export function actionFor(tableId: string, matchedColumns: readonly string[]): Action {
  const rules = ERASURE[tableId];
  if (!rules) throw new Error(`No erasure rule for table ${tableId}. Add one to scripts/dsar/scope.ts.`);
  const actions = matchedColumns.map((column) => {
    const action = rules[column];
    if (!action) throw new Error(`No erasure rule for ${tableId}.${column}. Add one to scripts/dsar/scope.ts.`);
    return action;
  });
  if (actions.includes("delete")) return "delete";
  if (actions.includes("anonymise")) return "anonymise";
  return "retain";
}

/** Date columns that place an unassigned template on somebody's calendar. */
const CALENDAR_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  programs: ["start_on"],
  program_days: ["scheduled_on"],
};

const PROGRAM_TABLES = new Set(["programs", "program_blocks", "program_weeks", "program_days", "prescriptions"]);

/**
 * What an anonymised row becomes, per table. Every column touched is one the
 * schema allows (nullable, or a required string given a value), and every
 * stamp is one a later `appwrite:backup` can validate: left alone, a row
 * still granting `user:<erased>` or `team:circle_<erased>` makes every dump
 * refuse itself (appwrite/backup/restore.ts validateBackup).
 */
export function anonymisePatch(
  tableId: string,
  row: StoredRow,
  userId: string,
): { data: Record<string, unknown>; permissions: string[] } {
  if (PROGRAM_TABLES.has(tableId)) {
    const coachId = row.coach_id;
    if (typeof coachId !== "string" || !coachId) {
      throw new Error(`${tableId}/${row.$id} has no coach_id; cannot turn it into a template.`);
    }
    // Unassigned, off the calendar, and without the coach's free text, which
    // is where a note about this athlete would be. `notes` is nullable on
    // all five. Names, labels and the lines themselves are the structure the
    // coach keeps.
    const data: Record<string, unknown> = { athlete_id: null, notes: null };
    for (const column of CALENDAR_COLUMNS[tableId] ?? []) data[column] = null;
    return { data, permissions: programPermissions({ coachId, athleteId: null }) };
  }
  if (tableId === "reference_maxes") {
    // The athlete's own stamp (athlete and circle) never named the recorder,
    // so it stays as it is.
    return { data: { recorded_by: ERASED_PLACEHOLDER }, permissions: [...row.$permissions] };
  }
  if (tableId === "access_codes") {
    // Only the columns that name this person. A code can name two people (a
    // coach it was issued for, and the athlete who spent it), and the other
    // one is not being erased. Permissions are already empty and stay so.
    const data: Record<string, unknown> = {};
    if (row.claimed_by === userId) {
      data.claimed_by = ERASED_PLACEHOLDER;
      // Joey's note about who the code was for, written before they signed up:
      // a first name or initials, which is the person.
      data.label = null;
    }
    if (row.coach_id === userId) data.coach_id = ERASED_PLACEHOLDER;
    if (Object.keys(data).length === 0) throw new Error(`access_codes/${row.$id} is not this person's.`);
    return { data, permissions: [] };
  }
  if (tableId === "consents") {
    // The table's other columns are already the minimum: kind, version,
    // granted, accepted_at, and `source` (a required enum naming the screen,
    // which cannot be nulled). Permissions emptied: only the API key reads it.
    if (row.user_id !== userId) throw new Error(`consents/${row.$id} is not this person's.`);
    return { data: { user_id: consentSubjectId(userId) }, permissions: [] };
  }
  throw new Error(`No anonymisation for ${tableId}. Add one to scripts/dsar/scope.ts.`);
}

export type FileVerdict = { ok: true } | { ok: false; reason: string };

/**
 * Whether a file is the person's to export or delete, from its stamp alone.
 *
 * Every clip, poster, proxy and picture is stamped to its owner and their
 * circle (appwrite/documents/policy.ts videoPermissions, avatarPermissions).
 * A set row only claims a clip id; a file is acted on only when its own stamp
 * names this person and no other `user:` or `team:`, so a set pointed at
 * somebody else's clip can never get that clip exported or deleted.
 */
export function fileBelongsTo(userId: string, permissions: readonly string[]): FileVerdict {
  const circle = circleTeamId(userId);
  let named = false;
  for (const permission of permissions) {
    const principal = principalOf(permission);
    if (principal === null) return { ok: false, reason: `unparseable permission ${permission}` };
    const [kind, rest = ""] = principal.split(":", 2);
    if (!rest) continue; // any, users, guests: roles, not people
    const id = rest.split("/")[0];
    if (kind === "user" && id === userId) named = true;
    else if (kind === "team" && id === circle) named = true;
    else return { ok: false, reason: `also grants ${kind}:${id}` };
  }
  return named ? { ok: true } : { ok: false, reason: "not stamped to this person" };
}
