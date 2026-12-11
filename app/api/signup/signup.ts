/**
 * The order of operations behind POST /api/signup, with every side effect
 * injected.
 *
 * Split from the route for two reasons. A Next route file may only export its
 * handlers, so the logic has nowhere to be tested from there. And this is the
 * one place where the ORDER is the security property: the code is claimed
 * before the account exists, so two people cannot both spend it, and released
 * if the account cannot be made, so a typo in an email does not burn a code
 * Joey has to re-issue by hand.
 *
 *   claim -> create the user -> record who claimed it -> link the coach
 *
 * Failure policy, step by step:
 *
 *   - Claim refused: `invalid-code`, whatever the reason (unknown, expired,
 *     revoked, already claimed). One answer, so the route is not an oracle for
 *     which codes exist.
 *   - Users.create refused (a taken email, a refused password or email): the
 *     request was rejected before any account was made, so release the claim,
 *     then say why. Anything Appwrite refuses that this does not recognise is
 *     thrown to the route as a 500 after the release.
 *   - Users.create failed in a way that says nothing about whether the account
 *     exists (a timeout, a dropped response, a 5xx): the account may have been
 *     made. Look the address up first. If it is there, keep the claim: releasing
 *     would hand a code with an account behind it to a second person. If the
 *     lookup finds nobody, release as before. If the lookup itself fails the
 *     answer is unknown, and the code stays burned, which Joey can repair and a
 *     double-spent code he cannot. Always a 500 to the route.
 *   - Recording the claimant fails: the account exists and the code is spent,
 *     which is the truth. Logged, not surfaced; the only loss is the
 *     dashboard's "claimed by" name.
 *   - Linking fails after the user exists: keep the claim and the account
 *     (rolling either back would be a second thing that can fail), report
 *     `linked: false`, and log it. link-admin writes the row first and the
 *     circle membership second, so `linked-not-visible` means the athlete is
 *     linked but the coach sees nothing yet; redeeming the coach's own invite
 *     code repairs it.
 *
 * Nothing here logs a password, an email address or a whole code.
 */

export type ClaimOutcome =
  | { status: "claimed"; code: string; coachId: string | null }
  | { status: "invalid-code" };

export interface SignupDeps {
  claim(code: string): Promise<ClaimOutcome>;
  /** Compensating write for a claim whose account was never made. */
  release(code: string): Promise<void>;
  /** Admin `Users.create`. Rejects with the SDK's error, `type` and `code` intact. */
  createUser(input: { email: string; password: string; name: string }): Promise<{ userId: string }>;
  /**
   * Admin Users list filtered on the normalised address: whether an account
   * with it exists now. For the one question a failed `createUser` cannot
   * answer, whether it failed before or after the account was made.
   */
  findUser(email: string): Promise<{ userId: string } | null>;
  recordClaimant(code: string, userId: string): Promise<void>;
  /** Resolves with the link's status; `redeemInviteCode`'s vocabulary. */
  link(userId: string, coachId: string): Promise<{ status: string }>;
  log(message: string, error?: unknown): void;
  /**
   * Called once, after an account exists and the link outcome is known, with
   * what the notification emails need (lib/email/producers/signup-events.ts).
   * Optional, and never allowed to affect the result: a throw or a rejection
   * is logged and swallowed. It may hand the work to `after()`, so it is not
   * awaited for longer than it takes to schedule.
   */
  onCreated?(event: { userId: string; coachId: string | null; code: string; linkStatus: string | null }): void | Promise<void>;
}

export interface SignupInput {
  /** Already normalised, EA-XXXXXXXX. */
  code: string;
  /** Already normalised and shaped like an address. */
  email: string;
  password: string;
  name: string;
}

export type SignupResult =
  | { status: "created"; linked: boolean; linkStatus?: "linked-not-visible" }
  | { status: "invalid-code" }
  | { status: "email-taken" }
  | { status: "weak-password" }
  /** Appwrite refused the address's shape. The route answers it as a 400, like its own check. */
  | { status: "invalid-email" };

/**
 * A code for a log line. Enough to find the row by eye, not enough to redeem
 * anything: the first characters are the constant prefix and the last two are
 * 2 of 8 random ones. Never log the whole thing; the logs are not where
 * secrets live.
 */
export function maskCode(code: string): string {
  return `${code.slice(0, 3)}******${code.slice(-2)}`;
}

interface AppwriteLikeError {
  code?: number;
  type?: string;
  message?: string;
}

/**
 * True when Appwrite rejected the request before making any account, so a
 * release is safe without looking anything up: a taken address (409), a
 * password policy refusal (`password_*`), a user argument refusal
 * (`user_invalid_*`), or a malformed argument (`general_argument_invalid`).
 * Anything else, a timeout above all, proves nothing about whether the account
 * exists.
 */
function refusedBeforeCreating(error: unknown): boolean {
  const e = (error ?? {}) as AppwriteLikeError;
  const type = e.type ?? "";
  return (
    e.code === 409 ||
    type === "user_already_exists" ||
    type === "general_argument_invalid" ||
    type.startsWith("password_") ||
    type.startsWith("user_invalid_")
  );
}

/**
 * What Users.create refusing means for the person typing, or null when it is
 * not a mistake of theirs. Mirrors lib/auth/errors.ts for the browser path,
 * except where that one is coarser than it can afford to be here.
 *
 * `general_argument_invalid` is one type for every argument Appwrite refuses,
 * so the type alone cannot say which. Its message names the parameter
 * ("Invalid `email` param: ..."), and that is what is read: `password` is a
 * weak password, `email` is an unusable address (a 400 from the route, not a
 * password complaint under the wrong field). An argument this does not
 * recognise, or a message that names none, is null: a 500 in the log, not a
 * guess shown to the person. The `password_*` types are Appwrite's policy
 * checks (personal data, dictionary, history).
 */
export function refusalOf(error: unknown): "email-taken" | "weak-password" | "invalid-email" | null {
  const e = (error ?? {}) as AppwriteLikeError;
  if (e.type === "user_already_exists" || e.code === 409) return "email-taken";
  if ((e.type ?? "").startsWith("password_")) return "weak-password";
  if (e.type === "general_argument_invalid") {
    const message = e.message ?? "";
    if (message.includes("`password`")) return "weak-password";
    if (message.includes("`email`")) return "invalid-email";
  }
  return null;
}

export async function performSignup(deps: SignupDeps, input: SignupInput): Promise<SignupResult> {
  const claim = await deps.claim(input.code);
  if (claim.status !== "claimed") return { status: "invalid-code" };

  let userId: string;
  try {
    ({ userId } = await deps.createUser({ email: input.email, password: input.password, name: input.name }));
  } catch (error) {
    if (!refusedBeforeCreating(error)) {
      // A timeout or a dropped response can arrive after the account was made.
      // Releasing then would give a code with an account behind it to a second
      // person, so the address is looked up first.
      let exists: boolean;
      try {
        exists = (await deps.findUser(input.email)) !== null;
      } catch (lookupError) {
        deps.log(
          `[signup] Users.create failed and the address could not be looked up; claim ${maskCode(claim.code)} left burned`,
          lookupError,
        );
        throw error;
      }
      if (exists) {
        // No claimant is recorded: the account may be someone else's from
        // before, and the claimant is an audit trail that must not be guessed.
        // The code shows as claimed with no claimant, which is the dashboard's
        // existing sign for "look at this one".
        deps.log(
          `[signup] Users.create failed but an account with that address exists; claim ${maskCode(claim.code)} kept, not released`,
          error,
        );
        throw error;
      }
    }

    // Released for every failure that is known to have made no account,
    // including the ones that go on to be a 500. A release that itself fails
    // leaves the code burned, which is visible on the dashboard as claimed with
    // no claimant, and is logged.
    try {
      await deps.release(claim.code);
    } catch (releaseError) {
      deps.log(`[signup] could not release claim ${maskCode(claim.code)} after a failed Users.create`, releaseError);
    }
    const refusal = refusalOf(error);
    if (refusal) return { status: refusal };
    throw error;
  }

  try {
    await deps.recordClaimant(claim.code, userId);
  } catch (error) {
    deps.log(`[signup] account ${userId} created but the claim on ${maskCode(claim.code)} was not recorded`, error);
  }

  const { result, linkStatus } = await linkNewAccount(deps, claim, userId);
  if (deps.onCreated) {
    try {
      await deps.onCreated({ userId, coachId: claim.coachId, code: claim.code, linkStatus });
    } catch (error) {
      // A notification that could not be queued is not a reason to fail a
      // signup that has made an account and spent a code.
      deps.log(`[signup] account ${userId} created but the notification hook failed`, error);
    }
  }
  return result;
}

/** The link step, with the raw status it ended on (null when none was tried or the call threw). */
async function linkNewAccount(
  deps: SignupDeps,
  claim: { code: string; coachId: string | null },
  userId: string,
): Promise<{ result: SignupResult; linkStatus: string | null }> {
  if (claim.coachId === null) return { result: { status: "created", linked: false }, linkStatus: null };

  try {
    const link = await deps.link(userId, claim.coachId);
    switch (link.status) {
      case "linked":
      case "already-linked":
        return { result: { status: "created", linked: true }, linkStatus: link.status };
      case "linked-not-visible":
        deps.log(`[signup] ${userId} is linked to coach ${claim.coachId} but the coach cannot see them yet`);
        return { result: { status: "created", linked: true, linkStatus: "linked-not-visible" }, linkStatus: link.status };
      default:
        // unknown-code, self, other-coach: none can happen for an account
        // made a moment ago, so one is a bug or a deleted coach.
        deps.log(`[signup] ${userId} was not linked to coach ${claim.coachId}: ${link.status}`);
        return { result: { status: "created", linked: false }, linkStatus: link.status };
    }
  } catch (error) {
    deps.log(`[signup] ${userId} created but linking to coach ${claim.coachId} failed`, error);
    return { result: { status: "created", linked: false }, linkStatus: null };
  }
}
