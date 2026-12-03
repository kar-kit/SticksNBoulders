import { Query, TablesDB, type Client, type Users } from "node-appwrite";
import { generateAccessCode, normaliseAccessCode } from "@/lib/access/access-code";
import type { CounterWriter, RowWriter } from "./row-writer";
import {
  claimAccessCodeUse,
  createAccessCode,
  recordAccessCodeClaimant,
  releaseAccessCodeUse,
  setAccessCodeRevoked,
  type CounterWriteDeps,
  type WriteDeps,
} from "./write";

/**
 * Early-access codes, server-side: issuing, listing, revoking and, for the
 * signup route, claiming.
 *
 * Here rather than in a route or in the dashboard for the reason invite-admin.ts
 * and link-admin.ts exist: `access_codes` is a server-only table, the write
 * helper is the only thing allowed to stamp permissions, and a caller that
 * reached for TablesDB itself would be a write path outside the helper. Two
 * callers share this file and nothing else: POST /api/signup (claim, release,
 * record, plus the read-only check behind the sign-up popup) and the tailnet
 * dashboard in admin/ (issue, revoke, list).
 *
 * Deliberately NOT re-exported from ./index. It constructs node-appwrite, and
 * the barrel is imported by client code, so re-exporting this pulls the server
 * SDK into the browser bundle. Callers import it by path.
 *
 * Two rules shape everything below.
 *
 *   1. The dashboard's views never contain personal data beyond a display name.
 *      Not an email, a phone number, preferences, sex, units, a picture or a
 *      scrap of training. That is enforced by construction rather than by
 *      remembering: the users adapter below reduces an Appwrite account to five
 *      fields before anything else sees it, and every row read asks Appwrite
 *      for named columns only (`Query.select`), so the data is never fetched,
 *      let alone filtered out.
 *   2. Every way a claim can fail looks the same from outside. An unknown
 *      code, an expired one, a revoked one and a spent one all answer
 *      `invalid-code`, so the signup form is not an oracle for which codes
 *      exist or why one stopped working. The dashboard knows the difference;
 *      the person typing does not. A fault in the database itself (no such
 *      table, no such database, a 5xx) is not a claim failure and is thrown, so
 *      an outage or an unapplied schema is a 500 in the log and not a wrong code.
 */

/** Collisions are about the pathological case, as for invite codes: 30^8 is large. */
const MINT_ATTEMPTS = 5;
export const MIN_EXPIRY_DAYS = 1;
export const MAX_EXPIRY_DAYS = 90;
export const LABEL_MAX = 64;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Rows per request. Appwrite's default limit is 25; asking for what is needed is cheaper than paging at 25. */
const PAGE = 100;
/** The most rows one list reads. A dashboard for early access, not a data export. */
const LIST_CAP = 5000;
const DEFAULT_PEOPLE = 100;
const MAX_PEOPLE = 500;
const NO_NAME = "(no name)";
/** Appwrite's id grammar. A leading underscore is not allowed, which is what makes the DSAR placeholder unmistakable. */
const APPWRITE_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$/;

/**
 * An account reduced to the five facts the dashboard shows. This is the whole
 * of what leaves the Users service: the adapter builds it from the SDK's user
 * model, which also carries the email, phone and preferences, and drops the
 * rest on the spot.
 */
export interface AccountSummary {
  userId: string;
  /** Appwrite's name for the account, possibly empty. */
  name: string;
  registeredAt: string;
  lastAccessedAt: string | null;
  enabled: boolean;
}

export interface AccessUsers {
  /** Null when there is no such account. Anything else that goes wrong throws. */
  get(userId: string): Promise<AccountSummary | null>;
  /** Newest registration first, one page. */
  list(params: { limit: number; offset: number }): Promise<{ accounts: AccountSummary[]; total: number }>;
}

type RawRow = { $id: string } & Record<string, unknown>;

export interface AccessCodeTables {
  getRow(params: { databaseId: string; tableId: string; rowId: string }): Promise<RawRow>;
  listRows(params: {
    databaseId: string;
    tableId: string;
    queries: string[];
    ttl?: number;
  }): Promise<{ rows: Array<Record<string, unknown>> }>;
  /** The row writer plus the atomic counter the claim needs. */
  writer: RowWriter & CounterWriter;
  users: AccessUsers;
}

/** The admin view of what this needs. Constructed here, not by callers. */
export function adminAccessTables(client: Client, users: Users): AccessCodeTables {
  const db = new TablesDB(client);
  return {
    getRow: (params) => db.getRow(params) as unknown as Promise<RawRow>,
    listRows: (params) => db.listRows(params) as unknown as Promise<{ rows: Array<Record<string, unknown>> }>,
    writer: {
      createRow: (params) => db.createRow(params),
      updateRow: (params) => db.updateRow(params),
      deleteRow: (params) => db.deleteRow(params),
      incrementRowColumn: (params) => db.incrementRowColumn(params),
      decrementRowColumn: (params) => db.decrementRowColumn(params),
    },
    users: {
      async get(userId) {
        try {
          return summariseAccount(await users.get({ userId }));
        } catch (error) {
          if (isUserNotFound(error)) return null;
          throw error;
        }
      },
      async list({ limit, offset }) {
        const page = await users.list({
          // Appwrite's own ordering is by id, oldest first, which would hand a
          // limited page the wrong end. `$createdAt` is a system attribute, so
          // it needs no index. [Unverified against 1.9.6 for the Users service;
          // listPeople sorts again in code, so a server that ignored this
          // would still return the right order within the page.]
          queries: [Query.orderDesc("$createdAt"), Query.limit(limit), Query.offset(offset)],
        });
        return { accounts: page.users.map(summariseAccount), total: page.total };
      },
    },
  };
}

/**
 * The one place an Appwrite user is reduced to what the dashboard may show.
 * Takes a structural type rather than Models.User so a test can hand it a user
 * stuffed with an email, a phone and preferences and prove none of it survives.
 */
export function summariseAccount(user: {
  $id: string;
  name?: string;
  registration?: string;
  accessedAt?: string;
  status?: boolean;
}): AccountSummary {
  return {
    userId: user.$id,
    name: typeof user.name === "string" ? user.name.trim() : "",
    registeredAt: typeof user.registration === "string" ? user.registration : "",
    lastAccessedAt: typeof user.accessedAt === "string" && user.accessedAt !== "" ? user.accessedAt : null,
    // Appwrite's `status` is true for an active account and false for a blocked one.
    enabled: user.status !== false,
  };
}

/* -------------------------------------------------------------------------
 * Status and role: pure, and the rules the tests pin down
 * ---------------------------------------------------------------------- */

export type AccessStatus = "active" | "claimed" | "expired" | "revoked";

/** A fixed instant or a clock; the repo's other admin modules take `() => Date`, and either works here. */
export type Clock = Date | (() => Date) | undefined;
const clock = (now: Clock): Date => (now instanceof Date ? now : now ? now() : new Date());

/**
 * What Joey sees, and what the claim decides on, from one function so the two
 * can never disagree: a code the dashboard calls active is one the claim
 * accepts, and one it calls anything else is refused.
 *
 * Never stored. A stored "expired" would be a row a clock had to remember to
 * update.
 *
 * Order matters and is spent-first: a code someone claimed stays "claimed"
 * even if it later expires or is revoked, because that is what happened to it.
 * An expiry that cannot be read fails closed, as expired.
 */
export function deriveAccessStatus(row: Record<string, unknown>, now: Date): AccessStatus {
  if (typeof row.uses === "number" && row.uses >= 1) return "claimed";
  if (row.status === "revoked") return "revoked";
  const expires = typeof row.expires_at === "string" ? Date.parse(row.expires_at) : Number.NaN;
  // <=, not <: a code is dead at the instant it expires, not a millisecond later.
  if (!Number.isFinite(expires) || expires <= now.getTime()) return "expired";
  return "active";
}

export type PersonRole = "coach" | "athlete" | "none";

/**
 * Role is a relationship, never an account type (CLAUDE.md). A coach is
 * anyone holding an invite code or an active link as the coach; an athlete is
 * anyone with an active link as the athlete. A coach who is also somebody's
 * athlete is shown as a coach: that is the role Joey is looking for.
 */
export function deriveRole(facts: {
  hasInviteCode: boolean;
  activeLinksAsCoach: number;
  activeLinksAsAthlete: number;
}): PersonRole {
  if (facts.hasInviteCode || facts.activeLinksAsCoach > 0) return "coach";
  if (facts.activeLinksAsAthlete > 0) return "athlete";
  return "none";
}

/* -------------------------------------------------------------------------
 * Views
 * ---------------------------------------------------------------------- */

export interface PersonView {
  userId: string;
  /** profiles.display_name, else the Appwrite account's name. */
  displayName: string;
  registeredAt: string;
  lastAccessedAt: string | null;
  accountStatus: "active" | "blocked";
  role: PersonRole;
  /** The athlete's active coach, if they have one. */
  coachName: string | null;
  /** The access code they claimed, if any. */
  viaCode: string | null;
}

export interface AccessCodeView {
  code: string;
  label: string | null;
  status: AccessStatus;
  coachId: string | null;
  coachName: string | null;
  createdAt: string;
  expiresAt: string;
  claimedAt: string | null;
  claimant: PersonView | null;
}

/** Why an issue request was refused, for a route to turn into a 400 without parsing prose. */
export type AccessCodeInputProblem = "bad-expiry" | "bad-label" | "bad-coach" | "unknown-coach";

export class AccessCodeInputError extends Error {
  constructor(
    readonly problem: AccessCodeInputProblem,
    message: string,
  ) {
    super(message);
    this.name = "AccessCodeInputError";
  }
}

/* -------------------------------------------------------------------------
 * Issuing and revoking (the dashboard)
 * ---------------------------------------------------------------------- */

export interface IssueInput {
  coachId: string | null;
  /** A first name or initials. Never an email: see normaliseLabel. */
  label?: string;
  /** Whole days, 1 to 90. */
  expiresInDays: number;
}

export interface IssueDeps {
  newCode?: () => string;
  now?: () => Date;
}

/**
 * A label as stored, or null for none. Throws on one that should not be kept.
 *
 * The column exists so a table of codes is readable to the person who issued
 * them. It is free text in a table nobody else sees, and the way it goes wrong
 * is Joey pasting the recipient's email into it, which would put an address in
 * a place the DSAR runbook and the dashboard's no-personal-data promise do not
 * expect. So an "@" is refused rather than trusted to guidance.
 */
export function normaliseLabel(raw: string | undefined): string | null {
  if (raw === undefined || raw === null) return null;
  const label = String(raw).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (label === "") return null;
  if (label.includes("@")) {
    throw new AccessCodeInputError("bad-label", "A label is a first name or initials, not an email address.");
  }
  if (label.length > LABEL_MAX) {
    throw new AccessCodeInputError("bad-label", `A label is at most ${LABEL_MAX} characters.`);
  }
  return label;
}

/**
 * Mints a code. Joey's only write besides revoking one.
 *
 * Validates everything before writing anything, and the coach against the
 * Users service rather than the dropdown that offered them: a coach id that
 * names nobody would sail through here and only fail, quietly, at the
 * moment a friend of Joey's signs up.
 */
export async function issueAccessCode(
  tables: AccessCodeTables,
  databaseId: string,
  input: IssueInput,
  deps: IssueDeps = {},
): Promise<{ code: string; expiresAt: string }> {
  const newCode = deps.newCode ?? generateAccessCode;
  const now = deps.now ?? (() => new Date());

  const days = input.expiresInDays;
  if (!Number.isInteger(days) || days < MIN_EXPIRY_DAYS || days > MAX_EXPIRY_DAYS) {
    throw new AccessCodeInputError(
      "bad-expiry",
      `A code lasts a whole number of days, ${MIN_EXPIRY_DAYS} to ${MAX_EXPIRY_DAYS}.`,
    );
  }
  const label = normaliseLabel(input.label);

  let coachId: string | null = null;
  if (input.coachId !== null && input.coachId !== undefined) {
    if (typeof input.coachId !== "string" || !APPWRITE_ID.test(input.coachId)) {
      throw new AccessCodeInputError("bad-coach", "That is not a coach id.");
    }
    if ((await tables.users.get(input.coachId)) === null) {
      throw new AccessCodeInputError("unknown-coach", "No account has that id.");
    }
    coachId = input.coachId;
  }

  const expiresAt = new Date(now().getTime() + days * DAY_MS);
  const writeDeps: WriteDeps = { writer: tables.writer, databaseId, newId: newCode, now };

  for (let attempt = 0; attempt < MINT_ATTEMPTS; attempt += 1) {
    const code = newCode();
    // A code the signup route could not recognise typed back is a dead code
    // that looks alive on the dashboard. Refuse it here, loudly.
    if (normaliseAccessCode(code) !== code) throw new Error("issueAccessCode: produced a malformed code");
    try {
      await createAccessCode(writeDeps, { code, coachId, label, expiresAt });
      return { code, expiresAt: expiresAt.toISOString() };
    } catch (error) {
      // The code is the row id, so a 409 means it is taken: try another. See
      // createInviteCode for why this inverts the usual reading of a conflict.
      if ((error as { code?: number })?.code !== 409) throw error;
    }
  }
  throw new Error(`issueAccessCode: no free code after ${MINT_ATTEMPTS} attempts`);
}

/**
 * Withdraws an unclaimed code. A claimed one cannot be revoked: its account
 * exists, and taking the code back would change nothing but the record.
 *
 * Idempotent: revoking a revoked code is a success, as two taps should be.
 * Reads fresh and then writes, which is not atomic, so it re-reads afterwards
 * and reports `already-claimed` if a claim slipped in between. Derived status
 * puts claimed first either way, so the dashboard is right regardless; this
 * keeps the Revoke button from claiming a success it did not have.
 */
export async function revokeAccessCode(
  tables: AccessCodeTables,
  databaseId: string,
  code: string,
): Promise<"revoked" | "already-claimed" | "not-found"> {
  const id = normaliseAccessCode(code);
  if (id === null) return "not-found";
  const row = await readCode(tables, databaseId, id);
  if (row === null) return "not-found";
  if (isSpent(row)) return "already-claimed";
  if (row.status === "revoked") return "revoked";

  await setAccessCodeRevoked({ writer: tables.writer, databaseId, newId: () => id, now: () => new Date() }, id);

  const after = await readCode(tables, databaseId, id);
  return after !== null && isSpent(after) ? "already-claimed" : "revoked";
}

/* -------------------------------------------------------------------------
 * Checking (the sign-up popup)
 * ---------------------------------------------------------------------- */

/**
 * Whether a typed code could be claimed right now. Read-only, and not a claim.
 *
 * It backs POST /api/signup/check, which the sign-up popup calls so a person
 * learns a code is wrong before filling in a form. It is UX and nothing else:
 * a `true` reserves nothing and promises nothing, because the code can be
 * claimed by somebody else a moment later, and the only thing that lets an
 * account be made is the atomic claim in `claimAccessCode`.
 *
 * One point read, then `deriveAccessStatus`, the function the dashboard and the
 * claim both use, so "valid" here means exactly "the claim would get past its
 * filter". Unknown, malformed, expired, revoked and already-claimed all come
 * back `false`: the same uniform refusal as the claim, so the popup is no
 * oracle for which codes exist or why one stopped working.
 *
 * Writes nothing and resolves no coach. An error that is not an answer about
 * the code (a 5xx, a dropped connection, a bad API key) is thrown, not turned
 * into `false`, so an outage is not shown as a wrong code.
 */
export async function checkAccessCode(
  tables: AccessCodeTables,
  databaseId: string,
  typed: string,
  now?: Clock,
): Promise<boolean> {
  const code = normaliseAccessCode(typed);
  if (code === null) return false;
  const row = await readCode(tables, databaseId, code);
  if (row === null) return false;
  return deriveAccessStatus(row, clock(now)) === "active";
}

/* -------------------------------------------------------------------------
 * Claiming (the signup route)
 * ---------------------------------------------------------------------- */

export type ClaimResult = { status: "claimed"; code: string; coachId: string | null } | { status: "invalid-code" };

const INVALID: ClaimResult = { status: "invalid-code" };

/**
 * Spends a code. The one place a code stops being usable.
 *
 * The order is the safety argument:
 *
 *   1. Normalise and read. Anything that cannot be a code, and any code that is
 *      not there, is `invalid-code`.
 *   2. Judge it with `deriveAccessStatus`, the same function the dashboard
 *      shows. Anything but active is `invalid-code`, whatever the reason.
 *   3. Resolve the coach, BEFORE spending. A failure here must not burn a
 *      code, and a coach whose account is gone must not fail a friend's
 *      signup: the code then simply links nobody.
 *   4. Spend it with one atomic, bounded increment (`claimAccessCodeUse`).
 *      Steps 1 and 2 are only a cheap filter. They are a read followed by a
 *      write, which two simultaneous requests can both pass; step 4 is what
 *      decides, because the database refuses the second increment. A refusal
 *      is `invalid-code` too. The loser learns nothing the winner did not.
 *
 * Anything that is neither an answer about the code nor a refusal of the
 * increment (a 5xx, a dropped connection, a bad API key) is thrown, not turned
 * into `invalid-code`: telling a real person their code is wrong when the
 * database is down sends them to Joey for a new one, and hides the outage. The
 * cost is that a request which died after the increment applied has burned its
 * code. That is the rare direction and Joey can issue another.
 */
export async function claimAccessCode(
  tables: AccessCodeTables,
  databaseId: string,
  typed: string,
  now?: Clock,
): Promise<ClaimResult> {
  const code = normaliseAccessCode(typed);
  if (code === null) return INVALID;

  const row = await readCode(tables, databaseId, code);
  if (row === null) return INVALID;
  if (deriveAccessStatus(row, clock(now)) !== "active") return INVALID;

  const coachId = await liveCoachId(tables, row.coach_id);

  const deps: CounterWriteDeps = {
    writer: tables.writer,
    databaseId,
    newId: () => code,
    now: () => clock(now),
  };
  let spent: Record<string, unknown>;
  try {
    spent = await claimAccessCodeUse(deps, code);
  } catch (error) {
    // 400 is Appwrite's refusal to take `uses` past its max; 409 is a write
    // conflict; `row_not_found` is a row deleted since the read. Each of them
    // means this request did not get the code. 401, 403, 429, 5xx and a 404 for
    // a missing table or database mean something else is wrong, and are not an
    // answer about the code.
    if (isRefusal(error)) return INVALID;
    throw error;
  }

  // Revoked between the read and the increment. The increment returns the row
  // as it now stands, so the answer costs nothing. Give the use back and
  // refuse. Best effort: a code that was revoked is not one anybody wants.
  if (spent.status === "revoked") {
    await releaseAccessCodeUse(deps, code).catch(() => undefined);
    return INVALID;
  }

  return { status: "claimed", code, coachId };
}

/**
 * Gives a claim back, for the one case that deserves it: the account was never
 * created (email taken, password refused). Without it a typo in the email
 * would burn a code Joey has to reissue.
 *
 * Refuses, silently, to touch a claim that has been recorded. A recorded
 * claim has an account behind it, and releasing it would hand a spent code to
 * a second person. Silent because this runs in a failure path, where throwing
 * would replace the error that matters.
 */
export async function releaseAccessCode(tables: AccessCodeTables, databaseId: string, code: string): Promise<void> {
  const id = normaliseAccessCode(code);
  if (id === null) return;
  const row = await readCode(tables, databaseId, id);
  if (row === null) return;
  if (typeof row.claimed_by === "string" && row.claimed_by !== "") return;
  if (!isSpent(row)) return;
  await releaseAccessCodeUse(
    { writer: tables.writer, databaseId, newId: () => id, now: () => new Date() },
    id,
  );
}

/**
 * Records who spent a claimed code, once the account exists.
 *
 * Write-once: a different claimant on a code that already has one is refused,
 * because the claimant is the audit trail for who got in, and an overwrite
 * would rewrite it. Recording the same person again is a no-op, so a retried
 * request is harmless.
 */
export async function recordClaimant(
  tables: AccessCodeTables,
  databaseId: string,
  code: string,
  userId: string,
  now?: Clock,
): Promise<void> {
  const id = normaliseAccessCode(code);
  if (id === null) throw new Error("recordClaimant: not an access code");
  if (!userId) throw new Error("recordClaimant: userId is required");
  const row = await readCode(tables, databaseId, id);
  if (row === null) throw new Error("recordClaimant: no such code");
  if (!isSpent(row)) throw new Error("recordClaimant: the code has not been claimed");
  if (typeof row.claimed_by === "string" && row.claimed_by !== "") {
    if (row.claimed_by === userId) return;
    throw new Error("recordClaimant: the code already records a different claimant");
  }
  await recordAccessCodeClaimant(
    { writer: tables.writer, databaseId, newId: () => id, now: () => clock(now) },
    { code: id, userId },
  );
}

/* -------------------------------------------------------------------------
 * Reading (the dashboard)
 * ---------------------------------------------------------------------- */

/** Every code, newest first, with the claimant named where there is one. */
export async function listAccessCodes(
  tables: AccessCodeTables,
  databaseId: string,
  now?: Clock,
): Promise<AccessCodeView[]> {
  const at = clock(now);
  const rows = await listAll(tables, databaseId, "access_codes", [Query.orderDesc("$createdAt")]);
  rows.sort((a, b) => stamp(b.created_at) - stamp(a.created_at));

  const claimantIds = unique(rows.map((r) => str(r.claimed_by)).filter((id) => id !== "" && APPWRITE_ID.test(id)));
  const accounts = await accountsById(tables, claimantIds);
  const people = await buildPeople(tables, databaseId, [...accounts.values()]);
  const peopleById = new Map(people.map((p) => [p.userId, p]));

  const coachIds = unique(rows.map((r) => str(r.coach_id)).filter((id) => id !== "" && APPWRITE_ID.test(id)));
  const names = await namesFor(tables, databaseId, coachIds);

  return rows.map((row) => {
    const coachId = str(row.coach_id);
    const claimedBy = str(row.claimed_by);
    return {
      code: row.$id,
      label: str(row.label) || null,
      status: deriveAccessStatus(row, at),
      coachId: coachId || null,
      coachName: names.get(coachId) ?? null,
      createdAt: str(row.created_at),
      expiresAt: str(row.expires_at),
      claimedAt: str(row.claimed_at) || null,
      claimant: peopleById.get(claimedBy) ?? null,
    } satisfies AccessCodeView;
  });
}

/** Everyone with an account, newest registration first. */
export async function listPeople(
  tables: AccessCodeTables,
  databaseId: string,
  opts: { limit?: number } = {},
): Promise<PersonView[]> {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? DEFAULT_PEOPLE), 1), MAX_PEOPLE);
  const accounts: AccountSummary[] = [];
  for (let offset = 0; accounts.length < limit; offset += PAGE) {
    const page = await tables.users.list({ limit: Math.min(PAGE, limit - accounts.length), offset });
    accounts.push(...page.accounts);
    if (page.accounts.length === 0 || offset + page.accounts.length >= page.total) break;
  }
  accounts.sort((a, b) => stamp(b.registeredAt) - stamp(a.registeredAt));
  return buildPeople(tables, databaseId, accounts.slice(0, limit));
}

/** The coaches Joey may issue a code for: anyone with an invite code or an active athlete. */
export async function listCoaches(
  tables: AccessCodeTables,
  databaseId: string,
): Promise<Array<{ coachId: string; name: string }>> {
  const ids = new Set<string>();
  for (const row of await listAll(tables, databaseId, "invite_codes", [Query.select(["coach_id"])])) {
    if (str(row.coach_id)) ids.add(str(row.coach_id));
  }
  // Filtered in code, not by query: the only index with `status` leads with
  // another column, and the table is small.
  for (const row of await listAll(tables, databaseId, "coach_athlete_links", [Query.select(["coach_id", "status"])])) {
    if (row.status === "active" && str(row.coach_id)) ids.add(str(row.coach_id));
  }

  const accounts = await accountsById(tables, [...ids].filter((id) => APPWRITE_ID.test(id)));
  const names = await namesFor(tables, databaseId, [...accounts.keys()], accounts);
  return [...accounts.keys()]
    .map((coachId) => ({ coachId, name: names.get(coachId) || NO_NAME }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.coachId.localeCompare(b.coachId));
}

/* -------------------------------------------------------------------------
 * Internals
 * ---------------------------------------------------------------------- */

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const stamp = (value: unknown): number => {
  const t = Date.parse(str(value));
  return Number.isFinite(t) ? t : 0;
};
/**
 * A name fit to put on the dashboard, or "". Anything with an "@" is dropped:
 * a display name is typed by the person, and one that is their email address
 * would otherwise cross into a view whose promise is no personal data beyond a
 * name. The caller falls back to the next source, then to "(no name)".
 */
const shown = (value: unknown): string => {
  const name = str(value).trim();
  // NFKC first: a full-width "＠" is not "@" to includes() but is one to a reader.
  return name.normalize("NFKC").includes("@") ? "" : name;
};
const unique = <T>(values: T[]): T[] => [...new Set(values)];
const chunks = <T>(values: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, i) => values.slice(i * size, (i + 1) * size));

const errorCode = (error: unknown): number | null =>
  typeof (error as { code?: unknown })?.code === "number" ? (error as { code: number }).code : null;
const errorType = (error: unknown): string | null =>
  typeof (error as { type?: unknown })?.type === "string" ? (error as { type: string }).type : null;

/**
 * "There is no such row" and nothing else. Appwrite answers 404 for a missing
 * row, but also for a missing table (`table_not_found`) and a missing database
 * (`database_not_found`). Only the first is an answer about a code. The others
 * mean the schema was never applied or the database id is wrong, and reading
 * them as "no such code" would show an operator's mistake as a friend's typo:
 * every sign-up would say "invalid code" and nothing would be logged. So the
 * `type` is what decides, never the bare 404. [Fact: type strings read from
 * app/config/errors.php and Extend/Exception.php in the Appwrite 1.9.6
 * container: row_not_found, table_not_found, database_not_found, user_not_found.]
 */
const isRowNotFound = (error: unknown) => errorType(error) === "row_not_found";
/** Same reasoning for the Users service: a 404 that is not `user_not_found` is not "no such account". */
const isUserNotFound = (error: unknown) => errorType(error) === "user_not_found";
/**
 * Appwrite refusing this request's claim on a code: 400 is the increment past
 * its max, 409 is a write conflict, and a vanished row (not a vanished table)
 * is a code deleted since the read.
 */
const isRefusal = (error: unknown) => [400, 409].includes(errorCode(error) ?? 0) || isRowNotFound(error);

const isSpent = (row: Record<string, unknown>) => typeof row.uses === "number" && row.uses >= 1;

/**
 * A point read of one code, or null when there is none. Never cached: a point
 * read is not. Only `row_not_found` is "none"; a missing table or database
 * throws, so the routes answer 500 and log it instead of a quiet invalid code.
 */
async function readCode(tables: AccessCodeTables, databaseId: string, code: string): Promise<RawRow | null> {
  try {
    return await tables.getRow({ databaseId, tableId: "access_codes", rowId: code });
  } catch (error) {
    if (isRowNotFound(error)) return null;
    throw error;
  }
}

/**
 * The coach a code links a claimant to, or null. Null for a code with no coach,
 * for an id that cannot be an account (the DSAR placeholder, for one), and for
 * a coach whose account no longer exists.
 */
async function liveCoachId(tables: AccessCodeTables, raw: unknown): Promise<string | null> {
  const id = str(raw);
  if (id === "" || !APPWRITE_ID.test(id)) return null;
  return (await tables.users.get(id)) === null ? null : id;
}

/**
 * Every row of a table that matches, paged by offset. Offset rather than a
 * cursor because these tables are small and a cursor must be a valid
 * Appwrite id, which the DSAR work found some of ours are not.
 */
async function listAll(
  tables: AccessCodeTables,
  databaseId: string,
  tableId: string,
  queries: string[],
): Promise<RawRow[]> {
  const rows: RawRow[] = [];
  for (let offset = 0; offset < LIST_CAP; offset += PAGE) {
    const page = await tables.listRows({
      databaseId,
      tableId,
      queries: [...queries, Query.limit(PAGE), Query.offset(offset)],
      // Never cached: the dashboard exists to show what just happened.
      ttl: 0,
    });
    rows.push(...(page.rows as RawRow[]));
    if (page.rows.length < PAGE) break;
  }
  return rows;
}

async function accountsById(tables: AccessCodeTables, ids: string[]): Promise<Map<string, AccountSummary>> {
  const found = new Map<string, AccountSummary>();
  // A few at a time: each is a round trip, and the dashboard waits for all of them.
  for (const batch of chunks(ids, 10)) {
    const accounts = await Promise.all(batch.map((id) => tables.users.get(id)));
    for (const account of accounts) if (account) found.set(account.userId, account);
  }
  return found;
}

/**
 * Names for a set of user ids: the profile's display name, else the account's
 * name, else nothing. `known` saves a lookup for accounts already in hand.
 */
async function namesFor(
  tables: AccessCodeTables,
  databaseId: string,
  ids: string[],
  known: Map<string, AccountSummary> = new Map(),
): Promise<Map<string, string>> {
  const valid = unique(ids.filter((id) => APPWRITE_ID.test(id)));
  const names = new Map<string, string>();
  for (const batch of chunks(valid, PAGE)) {
    const profiles = await listAll(tables, databaseId, "profiles", [
      Query.equal("user_id", batch),
      // Two columns and no more: a profile also holds sex, units and a picture.
      Query.select(["user_id", "display_name"]),
    ]);
    for (const profile of profiles) {
      const name = shown(profile.display_name);
      if (name) names.set(str(profile.user_id), name);
    }
  }
  const missing = valid.filter((id) => !names.has(id));
  const fallbacks = await accountsById(tables, missing.filter((id) => !known.has(id)));
  for (const id of missing) {
    const name = shown((known.get(id) ?? fallbacks.get(id))?.name);
    if (name) names.set(id, name);
  }
  return names;
}

/**
 * PersonViews for accounts already in hand. Four batched queries per hundred
 * people, however many people there are, and each asks for the columns it
 * needs and no others.
 */
async function buildPeople(
  tables: AccessCodeTables,
  databaseId: string,
  accounts: AccountSummary[],
): Promise<PersonView[]> {
  if (accounts.length === 0) return [];
  const ids = accounts.map((a) => a.userId);
  const inviteHolders = new Set<string>();
  const asCoach = new Map<string, number>();
  const asAthlete = new Map<string, number>();
  const coachOf = new Map<string, string>();
  const viaCode = new Map<string, { code: string; at: number }>();

  for (const batch of chunks(ids, PAGE)) {
    for (const row of await listAll(tables, databaseId, "invite_codes", [
      Query.equal("coach_id", batch),
      Query.select(["coach_id"]),
    ])) {
      inviteHolders.add(str(row.coach_id));
    }
    for (const row of await listAll(tables, databaseId, "coach_athlete_links", [
      Query.equal("coach_id", batch),
      Query.select(["coach_id", "status"]),
    ])) {
      if (row.status === "active") asCoach.set(str(row.coach_id), (asCoach.get(str(row.coach_id)) ?? 0) + 1);
    }
    for (const row of await listAll(tables, databaseId, "coach_athlete_links", [
      Query.equal("athlete_id", batch),
      Query.select(["athlete_id", "coach_id", "status"]),
    ])) {
      if (row.status !== "active") continue;
      asAthlete.set(str(row.athlete_id), (asAthlete.get(str(row.athlete_id)) ?? 0) + 1);
      if (!coachOf.has(str(row.athlete_id))) coachOf.set(str(row.athlete_id), str(row.coach_id));
    }
    for (const row of await listAll(tables, databaseId, "access_codes", [
      Query.equal("claimed_by", batch),
      Query.select(["claimed_by", "claimed_at"]),
    ])) {
      const at = stamp(row.claimed_at);
      const who = str(row.claimed_by);
      if (!viaCode.has(who) || at > viaCode.get(who)!.at) viaCode.set(who, { code: row.$id, at });
    }
  }

  const known = new Map(accounts.map((a) => [a.userId, a]));
  const names = await namesFor(tables, databaseId, unique([...ids, ...coachOf.values()]), known);

  return accounts.map((account) => {
    const coachId = coachOf.get(account.userId);
    return {
      userId: account.userId,
      displayName: names.get(account.userId) || NO_NAME,
      registeredAt: account.registeredAt,
      lastAccessedAt: account.lastAccessedAt,
      accountStatus: account.enabled ? "active" : "blocked",
      role: deriveRole({
        hasInviteCode: inviteHolders.has(account.userId),
        activeLinksAsCoach: asCoach.get(account.userId) ?? 0,
        activeLinksAsAthlete: asAthlete.get(account.userId) ?? 0,
      }),
      coachName: coachId ? (names.get(coachId) ?? null) : null,
      viaCode: viaCode.get(account.userId)?.code ?? null,
    } satisfies PersonView;
  });
}
