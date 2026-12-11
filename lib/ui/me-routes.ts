/**
 * Where the old anchors on `/me` now live.
 *
 * Me used to be one long page with `#email` (every email footer, via
 * /me/email) and `#best-lifts` (the Best lifts row). It is now short, with
 * sub-pages, so a link or bookmark that still carries one of those fragments
 * is sent to the right place. Returns `null` for any other hash, including an
 * empty one, so Me stays where it is.
 *
 * `#email` keeps its fragment so the notifications screen can scroll the
 * Email section into view (components/profile/hash-scroll.ts).
 */
export const ME_EMAIL_PATH = "/me/notifications#email";
export const ME_STATS_PATH = "/me/stats";

export function meHashTarget(hash: string): string | null {
  switch (hash.replace(/^#/, "")) {
    case "email":
      return ME_EMAIL_PATH;
    case "best-lifts":
      return ME_STATS_PATH;
    default:
      return null;
  }
}
