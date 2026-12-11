import { circleTeamId } from "./circle";

/**
 * Who may do what to a row, per table.
 *
 * Appwrite has no row-level security policy to audit -- only the permissions
 * each row was stamped with at write time. So this file is the policy, and it
 * is the only place permission strings are constructed. A bug here is sev-1:
 * either the coach cannot see an athlete's work, or someone else can.
 *
 * Pure by design. No client, no network, no I/O -- so every rule below is
 * exhaustively testable, and the tests are the real specification.
 */

export type WritableTable =
  | "profiles"
  | "exercises"
  | "sessions"
  | "sets"
  | "set_reviews"
  | "set_comments"
  | "comment_reactions"
  | "thread_reads"
  | "bodyweight_entries"
  | "sick_days";
export type ServerTable =
  | "stats_rollups"
  | "coach_athlete_links"
  | "invite_codes"
  | "reference_maxes"
  | "push_subscriptions"
  | "api_tokens"
  | "api_requests"
  | "consents"
  | "access_codes"
  | "health_holds"
  | "early_access_requests"
  | "email_prefs"
  | "email_outbox"
  | ProgramTable;

/** The five tables a program is made of. One policy covers all of them. */
export type ProgramTable =
  | "programs"
  | "program_blocks"
  | "program_weeks"
  | "program_days"
  | "prescriptions";
export type PolicyTable = WritableTable | ServerTable;

/** Appwrite's wire format for permissions. Built here and nowhere else. */
const read = (role: string) => `read("${role}")`;
const update = (role: string) => `update("${role}")`;
const del = (role: string) => `delete("${role}")`;
const user = (id: string) => `user:${id}`;
const team = (id: string) => `team:${id}`;
const USERS = "users";

/**
 * The team that marks a row as the server's.
 *
 * It has no members and never will: `appwrite:setup` creates it with the API
 * key so nobody else can, and no session can stamp a `team:` role for a team
 * it is not in. So `update("team:library")` on a row is a mark only the server
 * can make -- which is what lets a reader tell a seeded library exercise from
 * one a signed-in stranger wrote with `is_global: true` and `read("users")`,
 * a stamp every session may make. See provenance.ts.
 */
export const LIBRARY_TEAM_ID = "library";

/**
 * The strongest read a stranger can stamp: every signed-in user. Appwrite lets
 * any session stamp `users` because every session holds it. No policy grants
 * it on an athlete-owned row; the audit uses it to forge as an attacker would.
 */
export const readableByAnySession = () => read(USERS);

/** The permission that proves the named user wrote the row. See provenance.ts. */
export const writtenByUser = (userId: string) => update(user(requireId(userId, "userId")));
/** The permission that proves the server wrote the row. See provenance.ts. */
export const writtenByServer = () => update(team(LIBRARY_TEAM_ID));

export interface RowOwner {
  /** The athlete the row belongs to. Never the coach, even on a coach action. */
  athleteId: string;
}

export interface ExerciseOwner extends RowOwner {
  /** A library exercise everyone shares, rather than one typed mid-session. */
  isGlobal: boolean;
}

export interface LinkParties {
  coachId: string;
  athleteId: string;
}

export interface CodeOwner {
  coachId: string;
}

export interface ReviewParties {
  athleteId: string;
  coachId: string;
}

export interface ProgramOwner {
  /** Who wrote it. Always the coach, including a self-coached athlete. */
  coachId: string;
  /** Who it is for, or null for a template nobody is assigned to yet. */
  athleteId: string | null;
}

export interface CommentAuthor {
  /** Whose set is being discussed. Never the author on a coach's comment. */
  athleteId: string;
  /** Who wrote it. Either party -- the coach opens, the athlete replies. */
  authorId: string;
}

function requireId(value: string, label: string): string {
  if (!value || typeof value !== "string") {
    throw new Error(`Permission policy: ${label} is required and was ${JSON.stringify(value)}`);
  }
  return value;
}

/**
 * The athlete always gets an explicit read alongside their circle's.
 *
 * Redundant while team membership is correct, and deliberately so: a bug in
 * membership sync must never be able to lock an athlete out of their own
 * training history mid-session.
 */
function athleteAndCircle(athleteId: string): string[] {
  return [read(user(athleteId)), read(team(circleTeamId(athleteId)))];
}

/**
 * Rows an athlete owns: their sessions, their sets, their rollups, their
 * profile. Readable by them and their coaches; writable by them alone.
 *
 * Coaches get no update anywhere. A coach editing a block mid-way never
 * rewrites what an athlete already did.
 */
function ownedByAthlete(athleteId: string, athleteMayWrite: boolean): string[] {
  const permissions = athleteAndCircle(athleteId);
  if (athleteMayWrite) {
    permissions.push(update(user(athleteId)), del(user(athleteId)));
  }
  return permissions;
}

export function profilePermissions({ athleteId }: RowOwner): string[] {
  return ownedByAthlete(requireId(athleteId, "athleteId"), true);
}

export function sessionPermissions({ athleteId }: RowOwner): string[] {
  return ownedByAthlete(requireId(athleteId, "athleteId"), true);
}

/**
 * A set stays editable by the athlete -- the blueprint allows correcting one
 * from History, which then recomputes e1RM and the rollup.
 */
export function setPermissions({ athleteId }: RowOwner): string[] {
  return ownedByAthlete(requireId(athleteId, "athleteId"), true);
}

/**
 * Written only by the rollup Function, which uses an API key and bypasses
 * permissions entirely. Nobody may write one: a forged rollup is a forged PR.
 */
export function rollupPermissions({ athleteId }: RowOwner): string[] {
  return ownedByAthlete(requireId(athleteId, "athleteId"), false);
}

export function exercisePermissions({ athleteId, isGlobal }: ExerciseOwner): string[] {
  // The shared library: readable by anyone signed in, editable by nobody who
  // holds a session. Curating it is an admin job, not something an athlete
  // does mid-set.
  //
  // The second entry grants nothing to anyone -- the team has no members. It
  // is the server's mark. `read("users")` alone is a stamp every session can
  // make, so a stranger could write `is_global: true` into every athlete's
  // typeahead and nothing stored on the row would tell it from a seeded one
  // (the 27 Sep finding in docs/permission-audit.md). A `team:` role for a
  // team the caller is not in is the one thing Appwrite refuses to stamp.
  if (isGlobal) return [read(USERS), writtenByServer()];
  return ownedByAthlete(requireId(athleteId, "athleteId"), true);
}

/**
 * Both parties see the link; neither may write it. Redemption runs in a
 * Function, or an athlete could grant themselves a coach -- or worse, grant
 * themselves as coach to someone else.
 */
export function linkPermissions({ coachId, athleteId }: LinkParties): string[] {
  return [
    read(user(requireId(athleteId, "athleteId"))),
    read(user(requireId(coachId, "coachId"))),
  ];
}

/**
 * A reference max: what a percentage is a percentage OF.
 *
 * Read by the athlete and their circle, written by nobody -- the same shape as
 * a rollup, and for a sharper reason.
 *
 * The coach is this table's author, which is the one place the product's usual
 * rule inverts: everywhere else the athlete writes because logged work is
 * theirs, but a training max is programming input and setting it is the
 * coaching. That made a client-side write look right, and it is not.
 *
 * Appwrite permissions constrain who may read a row; they cannot constrain
 * what a row says. With any table-level create, a signed-in stranger could
 * write a row carrying somebody else's `athlete_id`, stamp it `read("users")`
 * -- a role everybody holds -- and that forged number would appear in the
 * athlete's panel as the max their percentages resolve against. It is
 * `invite_codes` again: a code someone can mint for themselves is a code they
 * can mint naming somebody else as the coach.
 *
 * So writes go through the API key, behind a route that checks the caller is
 * the athlete or actively coaches them. See reference-max-admin.ts.
 *
 * No update permission either, and that one is about history rather than
 * forgery: the table is append-only, and a max edited in place would take the
 * record of what August's percentages meant with it.
 */
export function referenceMaxPermissions({ athleteId }: RowOwner): string[] {
  return ownedByAthlete(requireId(athleteId, "athleteId"), false);
}

/**
 * Any row of a program: the program itself, a block, a week, a day, or a
 * prescription line. One policy for all five, because they are one document
 * split for Appwrite's sake, and a day readable by someone who cannot read its
 * program is a bug with no upside.
 *
 * The coach who wrote it reads it by name. That grant survives a revoked link
 * on purpose: the block is the coach's own work product, like a comment, and
 * a coach who loses an athlete does not lose the record of what they wrote.
 * The athlete it is for reads it, and so does their circle -- a second coach
 * at the same gym (Ruairi and Louis both coach at Uxbridge) sees the program
 * the athlete is on.
 *
 * A template carries the coach's read and nothing else. Nobody is assigned,
 * so nobody else has a reason to see it.
 *
 * No update or delete for anyone, the coach included. Like reference_maxes,
 * this is programming input written with the API key behind a route that
 * checks the caller really coaches this athlete: Appwrite polices who reads a
 * row, not what a row claims, so a table-level create would let a stranger
 * write a day carrying somebody else's athlete_id and put it on their Today.
 *
 * Draft versus published is deliberately NOT a permission. Hiding a draft
 * from the athlete would mean re-stamping every row of a block on publish --
 * hundreds of writes, any of which can fail halfway -- to hide the athlete's
 * own program from the athlete. The read path filters on status instead. See
 * docs/programs.md.
 */
export function programPermissions({ coachId, athleteId }: ProgramOwner): string[] {
  const permissions = [read(user(requireId(coachId, "coachId")))];
  if (athleteId === null) return permissions;
  const athlete = requireId(athleteId, "athleteId");
  // A self-coached athlete is both, and Appwrite rejects a duplicate grant no
  // more than it rejects a single one -- but a clean list is easier to audit.
  if (athlete !== coachId) permissions.push(read(user(athlete)));
  permissions.push(read(team(circleTeamId(athlete))));
  return permissions;
}

/**
 * A coach reads their own code and nobody else reads it at all.
 *
 * Not because the code is a secret from the athlete -- the coach is about to
 * text it to them -- but because a signed-in user who could list this table
 * could link themselves to every coach on the instance. The athlete never
 * reads a row here: redemption at Order 16 looks the code up with the API key,
 * which bypasses permissions, and answers with the coach's name rather than
 * with the row.
 *
 * No write for anyone, including the coach. A code someone can mint for
 * themselves is a code they can mint naming somebody else as the coach.
 */
export function invitePermissions({ coachId }: CodeOwner): string[] {
  return [read(user(requireId(coachId, "coachId")))];
}

/**
 * A clip on a set.
 *
 * Stamped per file, the same shape as the set it belongs to, because it is the
 * same fact: the athlete's work, readable by whoever coaches them. A video is
 * more revealing than a row of numbers, so it gets no wider audience than the
 * numbers do -- the circle and nobody else.
 *
 * The athlete may delete. Deleting a set should take its clip with it, and an
 * athlete who filmed something they would rather not share must be able to
 * remove it without asking. The coach may not: a clip is evidence of what
 * happened, and a review tool whose reviewer can destroy the thing under
 * review is the wrong shape.
 *
 * Not in POLICIES, which is keyed by table. A bucket is not a table, and
 * pretending otherwise to satisfy a lookup would put a file policy where the
 * next person looks for a row policy.
 */
export function videoPermissions({ athleteId }: RowOwner): string[] {
  const id = requireId(athleteId, "athleteId");
  return [...athleteAndCircle(id), del(user(id))];
}

/**
 * A clip's poster: the still a thumbnail shows (F12, schema v17).
 *
 * Exactly the clip's own stamp, and deliberately so rather than by
 * coincidence. A poster is a frame OF the clip, so anyone who could not watch
 * the clip must not see the frame either, and anyone who can watch it gains
 * nothing by being refused the frame. Defined as the same function rather than
 * a copy so the two can never drift: a test asserts they are equal, and a
 * change to who may see a clip is a change to who may see its poster.
 *
 * The athlete may delete, for the clip's reason -- deleting a set or replacing
 * a clip takes its poster with it. The coach may not.
 */
export function posterPermissions(owner: RowOwner): string[] {
  return videoPermissions(owner);
}

/**
 * A clip's proxy: the normalised H.264 copy the players load (schema v22).
 *
 * The clip's own stamp, for the poster's reason, only more so: a proxy is the
 * same footage at a lower bitrate, so its audience is the clip's by
 * definition. The athlete may delete it -- deleting a set or replacing a clip
 * takes the proxy too (lib/video/clip-cleanup.ts) -- and the coach may not.
 * Only the server writes one; the bucket grants create to nobody.
 */
export function proxyPermissions(owner: RowOwner): string[] {
  return videoPermissions(owner);
}

/**
 * A profile picture.
 *
 * The audience of the profile row that points at it, and deliberately no
 * wider: the owner and their circle read it, so a coach sees each athlete's
 * face and nobody else on the instance does. `read("users")` is what a
 * stranger would stamp and is never granted here -- the audit flags it as
 * squattable, and a face is not something to show a whole instance.
 *
 * The owner alone may change or remove it. No coach update or delete: whose
 * face appears beside a name is that person's call.
 *
 * The coach-to-athlete direction does not come from this stamp. An athlete is
 * not in their coach's circle, the same reason they cannot read the coach's
 * profile row, so the coach's picture reaches them the way the coach's name
 * does: through /api/link/coach/avatar, which checks the active link.
 *
 * Not in POLICIES, which is keyed by table, for the reason `videoPermissions`
 * is not.
 */
export function avatarPermissions({ userId }: { userId: string }): string[] {
  const id = requireId(userId, "userId");
  return [...athleteAndCircle(id), update(user(id)), del(user(id))];
}

/**
 * A coach's record that they have cleared a clip.
 *
 * Read through the circle team and NOT through `read("user:<athleteId>")`,
 * which looks like the obvious spelling and is the one Appwrite refuses. A
 * caller may only stamp roles it holds itself, so a coach cannot grant the
 * athlete anything by name -- the lesson Order 17 learned the expensive way.
 * The circle is the role they share, so the circle is what the row is stamped
 * with, and both of them read it because both are in it.
 *
 * Written from the coach's browser rather than a server route. That is NOT
 * safe on its own, and this comment used to say it was: a stranger -- or the
 * athlete, stamping their own circle -- can create a row naming the real
 * coach, stamped `read("users")`, a role every session holds, and the coach's
 * queue reads it as their own clearance. Found by the audit, 27 Sep 2026.
 * What makes it safe is provenance.ts: a reader only trusts a review carrying
 * `update("user:<coach_id>")`, which only that coach can stamp, and the
 * validate-row Function deletes anything that lacks it.
 *
 * The athlete never writes one: update and delete are the coach's alone, and
 * a row the athlete forges carries no coach stamp and is never read as a
 * review. Clearing a coach's queue is not something the person being coached
 * gets to do.
 */
export function reviewPermissions({ athleteId, coachId }: ReviewParties): string[] {
  return [
    read(team(circleTeamId(requireId(athleteId, "athleteId")))),
    update(user(requireId(coachId, "coachId"))),
    del(user(requireId(coachId, "coachId"))),
  ];
}

/**
 * A comment on a set.
 *
 * Stamped by whoever wrote it, and the shape is deliberately symmetric: the
 * circle reads, the author edits and deletes. That symmetry is the whole
 * reason the athlete's reply at Order 34 needs no second policy -- both
 * parties are circle members, so both can stamp this, and neither can stamp
 * anything naming the other by name.
 *
 * The author owns their own words and nobody else's. A coach cannot delete an
 * athlete's reply and an athlete cannot delete a coach's correction: this is a
 * record of what was said, and a record one side can edit is not one.
 */
export function commentPermissions({ athleteId, authorId }: CommentAuthor): string[] {
  return [
    read(team(circleTeamId(requireId(athleteId, "athleteId")))),
    update(user(requireId(authorId, "authorId"))),
    del(user(requireId(authorId, "authorId"))),
  ];
}

/**
 * A reaction on a comment (F25, schema v23): one of six emoji, by one person,
 * on somebody else's message.
 *
 * Exactly a comment's stamp, and the same function rather than a copy so the
 * two cannot drift -- a test asserts they are equal, the way a poster's stamp
 * is a clip's. A reaction is a very small comment, and every reason the
 * comment's shape is right holds for it:
 *
 *   - Read through the circle. Both parties are in it, so either can stamp
 *     it, and neither has to name the other by `user:` -- the role Appwrite
 *     refuses to let one session stamp for another (Order 17). Revoking the
 *     link takes the reactions with the thread, for free: the ex-coach leaves
 *     the circle and can read neither.
 *   - Update and delete for the reactor alone. Changing the emoji is an
 *     update of their own row; taking it back is a delete. Nobody else can
 *     do either: a coach cannot remove the athlete's question mark from a
 *     correction, and that question mark is the athlete's to withdraw.
 *   - `update("user:<author_id>")` is the provenance proof, as on a comment
 *     (provenance.ts), so a reaction in somebody else's name is never read
 *     and validate-row deletes it.
 *
 * One consequence, recorded because it shapes deleting a comment: the
 * comment's author cannot delete the reactions on it. They were stamped by
 * the other party, and no session can stamp a delete for somebody else. So
 * the cascade runs server-side, in validate-row, on the comment's delete
 * event -- and every reader ignores a reaction whose comment it cannot see,
 * so the cascade is a tidy-up, never what keeps an orphan off a screen.
 */
export function reactionPermissions(author: CommentAuthor): string[] {
  return commentPermissions(author);
}

export interface ThreadReader {
  /** The coach who read the thread. The only person who ever sees the row. */
  coachId: string;
}

/**
 * A coach's read mark on one set's thread (F26, schema v24): how far into
 * the thread he has read, so the athlete's replies after it light his
 * Replies badge on every device he signs in on.
 *
 * Read, update and delete for the coach by `user:`, and for nobody else --
 * not the circle, which is the stamp on every other row about a set. That
 * is the point of the row rather than an oversight. A read mark the athlete
 * could read is a read receipt, and the blueprint rules those out; it is why
 * the athlete's own "seen" lives in localStorage (lib/review/feedback-seen.ts).
 * The coach stamping his own `user:` role is a role he holds, so this is a
 * stamp a browser can make (Order 17's rule is about naming somebody ELSE).
 *
 * Nobody else needs it either. The row says which set he opened and when,
 * and nothing in it is read by anyone but him. A revoked link leaves his
 * marks behind and harmless: they name sets he can no longer read, and the
 * reader drops a mark for an athlete he no longer coaches.
 *
 * `update("user:<coach_id>")` is the provenance proof, as on a review, so a
 * mark planted in his name -- the way to silence a coach's badge -- is never
 * read and validate-row deletes it.
 */
export function threadReadPermissions({ coachId }: ThreadReader): string[] {
  const id = requireId(coachId, "coachId");
  return [read(user(id)), update(user(id)), del(user(id))];
}

/**
 * A weigh-in.
 *
 * Exactly the shape of a session or a set, and deliberately so: it is the
 * athlete's own record of their own body, written by them and read by whoever
 * coaches them. The coach reading it is the entire feature -- Ruairi asked for
 * this because he currently has to ask -- and the coach not writing it is the
 * same rule as everywhere else, because a coach who could edit a bodyweight
 * could edit a DOTS score.
 */
export function bodyweightPermissions({ athleteId }: RowOwner): string[] {
  return ownedByAthlete(requireId(athleteId, "athleteId"), true);
}

/**
 * An athlete calling in sick (F31, schema v27): a range of calendar days, an
 * optional note.
 *
 * Exactly a weigh-in's stamp, and a test asserts the two are equal so they
 * cannot drift: it is the athlete's own statement about themselves, written by
 * them and read by whoever coaches them, and the coach seeing it is the entire
 * feature. Read for the athlete and their circle; update and delete for the
 * athlete alone.
 *
 *   - Read through the circle, so a coach unlinked from the athlete leaves the
 *     team and can no longer read a call-in they were once told about, and an
 *     unlinked coach never could. Nothing here names the coach.
 *   - The athlete may end it (an update that shortens it) or cancel it (a
 *     delete): "I'm better" is theirs to say. A coach cannot edit or clear
 *     it, for the reason a coach cannot edit a bodyweight: what somebody says
 *     about their own body is not the coach's to rewrite.
 *   - `update("user:<athlete_id>")` is the provenance proof, as on a set, so a
 *     call-in written in somebody else's name -- the way to put an athlete
 *     "off sick" on their coach's roster, or to hide their missed sessions --
 *     is never read and validate-row deletes it.
 */
export function sickDayPermissions({ athleteId }: RowOwner): string[] {
  return ownedByAthlete(requireId(athleteId, "athleteId"), true);
}

/**
 * A device a user turned push notifications on for (F27, schema v25).
 *
 * Read by its owner and nobody else -- not the circle, not a coach. It says
 * where this person's notifications go and carries the keys they are
 * encrypted with; nobody else has a use for either.
 *
 * Written by nobody from a session, the owner included. A row here decides
 * whose notifications land on which device, so a session that could create
 * one could register its own browser under somebody else's user_id and read
 * their athletes' names off the lock screen. /api/push writes it with the API
 * key, taking the user from the JWT; the notify Function deletes it when the
 * push service says the device is gone. The owner turning a device off goes
 * through the same route.
 */
export function pushSubscriptionPermissions({ userId }: { userId: string }): string[] {
  return [read(user(requireId(userId, "userId")))];
}

/**
 * A personal access token for the read API (F29, schema v26).
 *
 * No permission at all: not the owner, not the circle, nobody. The row holds
 * the token's sha256, and a hash anyone can read is a hash anyone can test
 * guesses against offline; the owner sees their tokens through
 * GET /api/tokens, which never returns it. A row here also decides whose data
 * a token reads, so a session that could create one could mint a token for
 * somebody else. /api/tokens writes it with the API key, owner from the JWT.
 *
 * The owner is still required, so a row with no owner is refused here rather
 * than stored as nobody's.
 */
export function apiTokenPermissions({ ownerId }: { ownerId: string }): string[] {
  requireId(ownerId, "ownerId");
  return [];
}

/**
 * One call to the read API, for the audit trail (F29, schema v26).
 *
 * No permission at all, for the reason an audit trail exists: nobody it
 * describes may read, write or erase it. Only /api/v1 writes it, with the API
 * key; only an admin reads it.
 */
export function apiRequestPermissions({ ownerId }: { ownerId: string }): string[] {
  requireId(ownerId, "ownerId");
  return [];
}

/**
 * One row of consent evidence (schema v28, docs/consent.md).
 *
 * Read by its owner and nobody else. What someone agreed to, and especially
 * whether they agreed to health data, is theirs: a coach never reads it, and
 * nothing a coach sees is decided by it in this version.
 *
 * Written by nobody from a session, the owner included. A row here is the
 * evidence a consent was given; a session that could create one could record
 * a consent in somebody else's name, and one that could update or delete could
 * rewrite the history the table exists to keep. POST /api/consent writes it
 * with the API key, the user from the JWT; nothing updates or deletes it.
 */
export function consentPermissions({ userId }: { userId: string }): string[] {
  return [read(user(requireId(userId, "userId")))];
}

/**
 * One early-access code (schema v29, docs/access-codes.md).
 *
 * Read by NOBODY. Not the coach it names, not the person who claimed it: the
 * stricter sibling of `invitePermissions`, which lets a coach read their own
 * code. Here the row is the gate, and a code a session could list is a code it
 * could spend, so the stamp is empty and the only readers are the signup route
 * and the tailnet dashboard, both with the API key (which bypasses row
 * permissions and so needs none stamped).
 *
 * Takes no owner on purpose. Every other policy derives its stamp from a
 * column the row names, which is what makes a stamp checkable against the row
 * (provenance.ts). An access code's coach_id and claimed_by are data about who
 * the code is FOR and who SPENT it, not who may read it, and tying a stamp to
 * either would be the first step towards letting them.
 *
 * No update or delete for anyone, for the reason `invite_codes` has none: a row
 * that decides who may create an account is not something a session edits.
 */
export function accessCodePermissions(): string[] {
  return [];
}

/**
 * A weigh-in while its athlete does not hold the health consent (schema v30,
 * docs/health-consent-gate.md): the athlete's own stamp with the circle's read
 * taken off, so a coach, including one who skips the app and asks Appwrite
 * directly, can no longer read it. Everything else about the row is as
 * `bodyweightPermissions` has it. `update("user:<athlete_id>")` stays, because
 * it is the proof of authorship (provenance.ts), and the athlete keeps the
 * delete.
 *
 * Applied by the withdrawal sync and by validate-row; undone by the same sync
 * when consent is held again. Never stamped at create time by the browser:
 * the browser stamps the full policy, and the server narrows it.
 */
export function withheldBodyweightPermissions({ athleteId }: RowOwner): string[] {
  const id = requireId(athleteId, "athleteId");
  return [read(user(id)), update(user(id)), del(user(id))];
}

/**
 * An athlete's own reply on a clip thread while the athlete does not hold the
 * health consent (docs/health-consent-gate.md): the comment's stamp with the
 * circle's read taken off. `update` and `delete` stay with the author (the
 * athlete), because `update("user:<author_id>")` is the proof of authorship
 * (provenance.ts). Only ever applied to a comment whose author is the athlete;
 * a coach's own comment is never withheld.
 */
export function withheldCommentPermissions({ athleteId, authorId }: CommentAuthor): string[] {
  const id = requireId(athleteId, "athleteId");
  const author = requireId(authorId, "authorId");
  return [read(user(id)), update(user(author)), del(user(author))];
}

/**
 * A clip, poster or proxy while its athlete does not hold the health
 * consent: the athlete's read and delete, no circle. Storage checks this
 * stamp on every read, so the coach's player gets a 404 for the file even
 * with a playback ticket in hand (app/api/clip/[fileId]/route.ts asks
 * Appwrite as the coach).
 */
export function withheldVideoPermissions({ athleteId }: RowOwner): string[] {
  const id = requireId(athleteId, "athleteId");
  return [read(user(id)), del(user(id))];
}

/** Whether a stamp lets the athlete's circle (their coaches) read the row. */
export function circleCanRead(athleteId: string, permissions: readonly string[]): boolean {
  return permissions.includes(read(team(circleTeamId(requireId(athleteId, "athleteId")))));
}

/**
 * One row of health data held back from the coach (schema v30,
 * docs/health-consent-gate.md): a set's or a session's note and clip
 * pointers, moved out of the shared row while the athlete does not hold the
 * consent.
 *
 * Read by its athlete and nobody else, so the athlete keeps what they wrote
 * and can export it, and a coach never can. Written by nobody from a session,
 * the athlete included: a row here says "this was moved", and a session that
 * could create or edit one could move somebody else's note, or put words in
 * the athlete's mouth when the row is restored. The withdrawal sync writes it
 * with the API key, behind POST /api/consent.
 *
 * Takes the athlete and no coach, on purpose: the coach is exactly who this
 * table keeps data from.
 */
export function healthHoldPermissions({ athleteId }: RowOwner): string[] {
  return [read(user(requireId(athleteId, "athleteId")))];
}

/**
 * A request for early access (schema v32): a stranger's email address, written
 * by the public route with the API key and read by the tailnet dashboard with
 * the same key. The key bypasses row permissions, so nothing needs stamping,
 * and nothing may be: no session may read this list, the person it names
 * included, and none may write to it, because a row a session could create is
 * an address it could make the dashboard email.
 *
 * Takes no owner for the reason accessCodePermissions takes none: the row is
 * data about a person, not a grant to them.
 */
export function earlyAccessPermissions(): string[] {
  return [];
}

/**
 * One user's email switches (schema v34, docs/email-notifications.md).
 *
 * Read by its owner, so Me could show it straight from Appwrite, and by
 * nobody else: not the coach, not the circle. Which emails a person turned
 * off is theirs. Written by nobody from a session, the owner included: a
 * session that could write a row here could switch off somebody else's emails,
 * or switch them back on after an opt-out. POST/PUT /api/email-prefs and the
 * unsubscribe route write it with the API key, the user from the JWT or from
 * a verified token, never from a body.
 */
export function emailPrefsPermissions({ userId }: { userId: string }): string[] {
  return [read(user(requireId(userId, "userId")))];
}

/**
 * One planned email (schema v34). No permission at all, not even for the
 * recipient: a row a session could create is an email it could make us send,
 * and the row names who gets what and when. Producers and the flusher write
 * it with the API key, which bypasses row permissions and so needs none
 * stamped. Takes no owner on purpose, for the reason `accessCodePermissions`
 * takes none: `recipient_id` says who the row is ABOUT, not who may read it.
 */
export function emailOutboxPermissions(): string[] {
  return [];
}

/** Every policy in one place, so a table can never be added without one. */
export const POLICIES = {
  profiles: profilePermissions,
  exercises: exercisePermissions,
  sessions: sessionPermissions,
  sets: setPermissions,
  set_reviews: reviewPermissions,
  set_comments: commentPermissions,
  comment_reactions: reactionPermissions,
  thread_reads: threadReadPermissions,
  bodyweight_entries: bodyweightPermissions,
  sick_days: sickDayPermissions,
  stats_rollups: rollupPermissions,
  coach_athlete_links: linkPermissions,
  invite_codes: invitePermissions,
  reference_maxes: referenceMaxPermissions,
  push_subscriptions: pushSubscriptionPermissions,
  api_tokens: apiTokenPermissions,
  api_requests: apiRequestPermissions,
  consents: consentPermissions,
  access_codes: accessCodePermissions,
  health_holds: healthHoldPermissions,
  early_access_requests: earlyAccessPermissions,
  email_prefs: emailPrefsPermissions,
  email_outbox: emailOutboxPermissions,
  programs: programPermissions,
  program_blocks: programPermissions,
  program_weeks: programPermissions,
  program_days: programPermissions,
  prescriptions: programPermissions,
} as const satisfies Record<PolicyTable, (owner: never) => string[]>;

/** Tables a signed-in user may write to at all. */
export const USER_WRITABLE_TABLES: readonly WritableTable[] = [
  "profiles",
  "exercises",
  "sessions",
  "sets",
  "set_reviews",
  "set_comments",
  "comment_reactions",
  "thread_reads",
  "bodyweight_entries",
  "sick_days",
];

export const PROGRAM_TABLES: readonly ProgramTable[] = [
  "programs",
  "program_blocks",
  "program_weeks",
  "program_days",
  "prescriptions",
];

export const SERVER_ONLY_TABLES: readonly ServerTable[] = [
  "stats_rollups",
  "coach_athlete_links",
  "invite_codes",
  "reference_maxes",
  "push_subscriptions",
  "api_tokens",
  "api_requests",
  "consents",
  "access_codes",
  "health_holds",
  "early_access_requests",
  "email_prefs",
  "email_outbox",
  ...PROGRAM_TABLES,
];
