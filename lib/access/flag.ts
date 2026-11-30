/**
 * The early-access code gate ships dark, like the consent flow
 * (lib/legal/flag.ts).
 *
 * With NEXT_PUBLIC_ACCESS_CODE_GATE unset, which is how production runs, the
 * sign-up form is the one it always was: Google and Apple above the fold, and
 * "Create account" calls Appwrite's `account.create` from the browser. "on"
 * turns create mode into email, password and an early-access code, hides the
 * provider buttons there, and sends the sign-up to POST /api/signup, which
 * answers 404 while the flag is off.
 *
 * The flag moves the UI and the route together, but it is NOT what enforces
 * the gate. Enforcement is the project's Auth "Limit users" cap in the
 * Appwrite console, which refuses every public sign-up path (the browser
 * `account.create` and OAuth alike) while our server route creates users with
 * the API key, which the cap does not apply to. Flipping this flag on without
 * setting the cap leaves the door open; setting the cap without the flag
 * leaves the form pointing at a path that fails. See docs/access-codes.md.
 *
 * Build-time (NEXT_PUBLIC_), so flipping it is an env change plus a redeploy.
 * Read through a function rather than a constant so a test can stub the env.
 */
export function accessCodeGateOn(): boolean {
  return process.env.NEXT_PUBLIC_ACCESS_CODE_GATE === "on";
}
