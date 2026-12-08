/**
 * How long erased data can survive in backups, in the words the product uses
 * for it. ONE place (round 3, item 8): the Privacy Policy, the Terms and the
 * health switch copy all build their backup sentence from here, so when the
 * true figure is decided it changes in this file and nowhere else, and no page
 * can keep an older number.
 *
 * The value is a placeholder, and an honest one, not a promise. The mechanics
 * behind it (docs/backups.md, section 3a): the nightly dumps sit on forge for
 * 14 days; the weekly whole-server vzdump of forge includes forge's root disk,
 * which holds those dumps, so erased data can sit in a nightly dump until day
 * 14 and in a vzdump taken just before that for up to about day 28; and vault
 * replicates the nightly dumps and the vzdumps to its MainBackup pool, where
 * the snapshots are kept for three MONTHS today. [Unverified] by anything but
 * the reviewer's reading of the replication tasks. Both paths together reach
 * about six weeks before the vault replica retention is changed.
 *
 * TrueNAS replication retention: pending Joey's decision. When he cuts it
 * (he may go to 2 weeks), the user-facing figure changes here, in this one
 * constant, and the docs are updated with it. Do not write 30 days, 14 days or
 * any other figure into a page or a string: lib/legal/backup-window.test.ts
 * fails a page that does.
 */

/** The short phrase, to follow "gone", "leaves" or "expire". */
export const BACKUP_WINDOW_SHORT = "within about six weeks";

/** The long sentence, for a policy paragraph. Built from the short phrase. */
export const BACKUP_WINDOW_LONG = `Data we erase from the live service leaves the backups of your account ${BACKUP_WINDOW_SHORT}.`;

/** The sentence the health switch screens use, built the same way. */
export const BACKUPS_GONE_SENTENCE = `Backups of your account, and snapshots of our video storage, are gone ${BACKUP_WINDOW_SHORT}`;
