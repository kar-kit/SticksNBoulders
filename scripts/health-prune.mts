/**
 * Deletes health data that has been held for 90 days (docs/health-consent-gate.md,
 * the hold limit): the operator's job, run daily once it is scheduled.
 *
 *   npm run health:prune                       # dry run: counts, writes nothing
 *   npm run health:prune -- --yes              # deletes
 *   npm run health:prune -- --user <userId>    # one athlete (dry run unless --yes)
 *
 * What goes: for each athlete whose latest health consent row is a withdrawal
 * 90 or more days old, their holds (a set's, a session's or a sick day's note
 * and a set's clip pointers), their weigh-ins, their own replies on clip
 * threads, and their clip, poster and proxy files.
 *
 * What stays (Joey, 8 Dec 2026): an athlete with no withdrawal row (never
 * agreed, or agreed to older wording) is never auto-deleted. Their health data
 * stays hidden from the coach and the prune skips them, printing a "kept, not
 * deleted" line per athlete and a total. An athlete who holds the consent is
 * never touched. Any athlete can delete what is held sooner with "Delete
 * what's held now" on Me, under Privacy.
 *
 * DELETES FROM THE LIVE INSTANCE WITH --yes, for good. Run it through the ops
 * wrapper (the admin-access log) and take a fresh backup first
 * (`npm run appwrite:backup`). A missing health_holds table (schema v30 not
 * applied) is no holds, not an error. Scheduled on forge by the systemd units
 * in deploy/systemd (docs/health-consent-gate.md, "Scheduling the prune"): a
 * dry run daily unless deleting is explicitly enabled there.
 */
import { Query, Users } from "node-appwrite";
import { ID } from "node-appwrite";
import { serverAppwriteConfig } from "../appwrite/env";
import { createServerClient } from "../appwrite/server-client";
import { adminHealthSyncStore } from "../appwrite/documents/health-sync-admin";
import { HOLD_DAYS, pruneHeldHealth, type HealthPruneStore } from "../appwrite/documents/health-prune";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
import { backupFreshness, maxDeletionsFrom } from "../appwrite/backup/prune-guard";
import { isToleratedMissingTable } from "./optional-tables";

dedupeSdkWarnings();

const args = process.argv.slice(2);
const yes = args.includes("--yes");
const userFlag = args.indexOf("--user");
const only = userFlag >= 0 ? args[userFlag + 1] : null;
if (userFlag >= 0 && !only) {
  console.error("--user needs a user id");
  process.exit(2);
}

const config = serverAppwriteConfig();
const client = createServerClient(config);
const live = adminHealthSyncStore(client, config, { newId: () => ID.unique(), now: () => new Date() });
// Before v30 is applied there is no health_holds table, so there are no holds.
const store: HealthPruneStore = {
  ...live,
  holdsPage: async (athleteId, after, limit) => {
    try {
      return await live.holdsPage(athleteId, after, limit);
    } catch (error) {
      if (isToleratedMissingTable("health_holds", error)) return [];
      throw error;
    }
  },
};

async function allUserIds(): Promise<string[]> {
  const users = new Users(client);
  const ids: string[] = [];
  for (let cursor: string | null = null; ; ) {
    const queries: string[] = [Query.limit(100), ...(cursor ? [Query.cursorAfter(cursor)] : [])];
    const page: { users: Array<{ $id: string }> } = await users.list({ queries });
    ids.push(...page.users.map((u) => u.$id));
    if (page.users.length < 100) break;
    cursor = page.users[page.users.length - 1].$id;
  }
  return ids;
}

console.log(`${yes ? "Pruning" : "Dry run:"} health data held ${HOLD_DAYS} days or more on ${config.endpoint}`);

// Round-2 L4: an unattended run that deletes for good relies on last night's
// backup having happened, and on its own premises being right. Refuse to
// delete without a backup from the last 26 hours in SNB_BACKUP_DIR (where
// appwrite:backup writes; the systemd unit sets it), and stop after
// SNB_HEALTH_PRUNE_MAX_DELETIONS (default 200) in one run. A dry run deletes
// nothing, so it only reports both.
const backupRoot = process.env.SNB_BACKUP_DIR ?? ".appwrite-backup";
const freshness = await backupFreshness(backupRoot, new Date());
console.log(`  backup: ${freshness.message}`);
if (yes && !freshness.ok) {
  console.error("\nRefusing to delete: no backup from the last 26 hours covers what this would remove. Nothing was deleted.");
  console.error("Run npm run appwrite:backup (or find out why the 03:15 timer did not), then run this again.");
  process.exit(3);
}
const maxDeletions = maxDeletionsFrom(process.env);
let deletionsLeft = maxDeletions;
console.log(`  deletion cap: ${maxDeletions} per run (SNB_HEALTH_PRUNE_MAX_DELETIONS)`);
let capped = false;
const ids = only ? [only] : await allUserIds();
let failed = 0;
let keptAthletes = 0;
let keptItems = 0;
// Never-agreed data has no end date (docs/health-consent-gate.md, open item): print
// how long the oldest of it has been hidden, so a later limit has a number to start from.
let oldestKeptAt: string | null = null;
const daysSince = (iso: string) => Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
for (const id of ids) {
  if (yes && deletionsLeft <= 0) {
    capped = true;
    break;
  }
  try {
    let result = await pruneHeldHealth(store, id, { now: new Date(), dryRun: !yes, budget: Math.min(500, yes ? deletionsLeft : 500), countKept: true });
    let deleted = result.holds + result.bodyweight + result.comments + result.files;
    for (let pass = 0; yes && pass < 20 && !result.complete && !result.refused && result.failures === 0 && deletionsLeft - deleted > 0; pass += 1) {
      result = await pruneHeldHealth(store, id, { now: new Date(), budget: Math.min(500, deletionsLeft - deleted) });
      deleted += result.holds + result.bodyweight + result.comments + result.files;
    }
    if (yes) deletionsLeft -= deleted;
    if (result.kept) {
      if (result.keptItems > 0) {
        keptAthletes += 1;
        keptItems += result.keptItems;
        if (result.oldestKeptAt && (oldestKeptAt === null || result.oldestKeptAt < oldestKeptAt)) oldestKeptAt = result.oldestKeptAt;
        console.log(
          `  ${id}: kept, not deleted: ${result.keptItems} item(s) (no withdrawal row: never agreed or outdated consent)` +
            `${result.oldestKeptAt ? `; oldest hidden ${daysSince(result.oldestKeptAt)} day(s) ago` : ""}`,
        );
      }
      continue;
    }
    if (result.holds + result.bodyweight + result.comments + result.files + result.failures === 0) continue;
    const verb = yes ? "deleted" : "would delete";
    console.log(
      `  ${id}: ${verb} ${result.holds} hold(s), ${result.bodyweight} weigh-in(s), ${result.comments} reply(ies), ${result.files} file(s); ` +
        `${result.dueAt ? `withdrawal's ${HOLD_DAYS} days end ${result.dueAt}` : "no withdrawal row"}` +
        `${result.failures > 0 ? `; ${result.failures} failure(s)` : ""}${result.complete || !yes ? "" : " (not complete)"}`,
    );
    if (yes && !result.complete) failed += 1;
  } catch (error) {
    failed += 1;
    console.error(`  ${id}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
console.log(
  `\nkept, not deleted: ${keptAthletes} athlete(s), ${keptItems} item(s) (never agreed or outdated consent: hidden from the coach, not auto-deleted)`,
);
if (oldestKeptAt) {
  console.log(`oldest never-agreed item: hidden ${daysSince(oldestKeptAt)} day(s) ago, since ${oldestKeptAt.slice(0, 10)} or earlier (a floor: no limit is set on it; docs/health-consent-gate.md, open items)`);
}
if (capped) {
  failed += 1;
  console.error(
    `\nStopped at the deletion cap (${maxDeletions}). The athletes not reached keep their data until the next run; ` +
      "if this many deletions is not what you expected, look before raising SNB_HEALTH_PRUNE_MAX_DELETIONS.",
  );
}
console.log(yes ? `\nDone. ${failed} athlete(s) need another run or a look.` : "\nNothing deleted. Re-run with --yes to apply.");
process.exit(failed > 0 ? 1 : 0);
