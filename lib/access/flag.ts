/**
 * The early-access code gate is ON by default.
 *
 * Every new account needs an early-access code. With NEXT_PUBLIC_ACCESS_CODE_GATE
 * unset, which is how production runs, choosing "Create account" opens a popup
 * that asks for the code before any create-account field can be used, Google and
 * Apple are hidden in create mode, and the sign-up goes to POST /api/signup,
 * which spends the code and creates the user with the API key.
 *
 * The one value that changes anything is the exact string "off". It is an
 * emergency kill switch, not a setting: it restores the sign-up form as it was
 * before the gate existed (Google and Apple in create mode, `account.create`
 * from the browser) and makes POST /api/signup and POST /api/signup/check answer
 * 404. Anything else, including "", "on", "OFF", "false" and " off", leaves the
 * gate on. A typo must never be what opens public sign-up.
 *
 * Neither the flag nor the popup is what enforces the gate. Enforcement is the
 * project's Auth "Limit users" cap in the Appwrite console, which refuses every
 * public sign-up path (the browser `account.create` and OAuth alike) while our
 * server route creates users with the API key, which the cap does not apply to.
 * The popup is UX; the claim inside POST /api/signup is the server's check. The
 * flag moves the UI and the routes together. With the gate on and the cap not
 * lowered, a hand-made `account.create` call still gets through; with the cap
 * lowered and the kill switch off, nobody can sign up. See docs/access-codes.md.
 *
 * Because the gate is on by default, deploying before schema v29 (the
 * `access_codes` table) is applied makes sign-up fail closed: nobody can make an
 * account, which is safe. Apply the schema first.
 *
 * Build-time (NEXT_PUBLIC_), so flipping the kill switch is an env change plus a
 * redeploy. Read through a function rather than a constant so a test can stub
 * the env.
 */
export function accessCodeGateOn(): boolean {
  return process.env.NEXT_PUBLIC_ACCESS_CODE_GATE !== "off";
}
