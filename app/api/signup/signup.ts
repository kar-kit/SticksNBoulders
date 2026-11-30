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
 *   - Users.create fails: release the claim, then say why. A taken email and a
 *     weak password are results; anything else is thrown to the route as a 500
 *     AFTER the release, so no failure path leaves a code burned.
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
  recordClaimant(code: string, userId: string): Promise<void>;
  /** Resolves with the link's status; `redeemInviteCode`'s vocabulary. */
  link(userId: string, coachId: string): Promise<{ status: string }>;
  log(message: string, error?: unknown): void;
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
  | { status: "weak-password" };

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
}

/**
 * What Users.create refusing means for the person typing, or null when it is
 * not a mistake of theirs. Mirrors lib/auth/errors.ts for the browser path:
 * `general_argument_invalid` is how Appwrite words a short password, and the
 * `password_*` types are its policy checks (personal data, dictionary,
 * history).
 */
export function refusalOf(error: unknown): "email-taken" | "weak-password" | null {
  const e = (error ?? {}) as AppwriteLikeError;
  if (e.type === "user_already_exists" || e.code === 409) return "email-taken";
  if (e.type === "general_argument_invalid" || (e.type ?? "").startsWith("password_")) return "weak-password";
  return null;
}

export async function performSignup(deps: SignupDeps, input: SignupInput): Promise<SignupResult> {
  const claim = await deps.claim(input.code);
  if (claim.status !== "claimed") return { status: "invalid-code" };

  let userId: string;
  try {
    ({ userId } = await deps.createUser({ email: input.email, password: input.password, name: input.name }));
  } catch (error) {
    // Released first, for every failure, including the ones that go on to be a
    // 500. A release that itself fails leaves the code burned, which is
    // visible on the dashboard as claimed with no claimant, and is logged.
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

  if (claim.coachId === null) return { status: "created", linked: false };

  try {
    const link = await deps.link(userId, claim.coachId);
    switch (link.status) {
      case "linked":
      case "already-linked":
        return { status: "created", linked: true };
      case "linked-not-visible":
        deps.log(`[signup] ${userId} is linked to coach ${claim.coachId} but the coach cannot see them yet`);
        return { status: "created", linked: true, linkStatus: "linked-not-visible" };
      default:
        // unknown-code, self, other-coach: none can happen for an account
        // made a moment ago, so one is a bug or a deleted coach.
        deps.log(`[signup] ${userId} was not linked to coach ${claim.coachId}: ${link.status}`);
        return { status: "created", linked: false };
    }
  } catch (error) {
    deps.log(`[signup] ${userId} created but linking to coach ${claim.coachId} failed`, error);
    return { status: "created", linked: false };
  }
}
