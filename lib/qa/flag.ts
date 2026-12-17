/**
 * The QA build ships dark, like the other build-time flags (lib/legal/flag.ts).
 *
 * With NEXT_PUBLIC_SNB_QA unset, which is how production runs, nothing changes:
 * no banner, the same title, the same install name. Only the exact string "1"
 * turns it on, and it is build-time, so it is an env change plus a rebuild.
 *
 * A QA build runs against a separate, synthetic Appwrite project. The banner,
 * the title and the install name exist so nobody mistakes it for the real app,
 * on a laptop tab or on an iPhone home screen.
 *
 * next.config.ts defines the variable (as "" when unset) so the bundler can
 * fold the inline comparison in app/layout.tsx and drop the banner from a
 * flag-off build. Everything else reads it through here, so a test can stub it.
 */
export function qaBuildOn(env?: Record<string, string | undefined>): boolean {
  // The literal process.env read is the one the bundler can replace; reading it
  // through a default parameter would not be.
  return (env ? env.NEXT_PUBLIC_SNB_QA : process.env.NEXT_PUBLIC_SNB_QA) === "1";
}

/** The first seven characters of the build id, or "unversioned" when there is none. */
export function qaBuildLabel(buildId: string | undefined): string {
  const id = (buildId ?? "").trim();
  return id === "" || id === "unversioned" ? "unversioned" : id.slice(0, 7);
}

export const QA_APP_NAME = "QA Sticks N Boulders";
export const QA_SHORT_NAME = "SnB QA";
