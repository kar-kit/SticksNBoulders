/**
 * Deletes health data that has been held for 90 days (docs/health-consent-gate.md,
 * the hold limit): the operator's job, run daily once it is scheduled.
 *
 *   npm run health:prune                       # dry run: counts, writes nothing
 *   npm run health:prune -- --yes              # deletes
 *   npm run health:prune -- --user <userId>    # one athlete (dry run unless --yes)
 *
 * What goes: for each athlete whose latest health consent row is a withdrawal
 * 90 or more days old, their holds (a set's or a session's note and clip
 * pointers), their weigh-ins, and their clip, poster and proxy files. For an
 * athlete with no withdrawal row (an account that predates the gate), only
 * what the sync withheld, once its own stamp is 90 days old. An athlete who
 * holds the consent is never touched. The athlete can do the same sooner with
 * "Delete what's held now" on Me, under Privacy.
 *
 * DELETES FROM THE LIVE INSTANCE WITH --yes, for good. Run it through the ops
 * wrapper (the admin-access log) and take a fresh backup first
 * (`npm run appwrite:backup`). A missing health_holds table (schema v30 not
 * applied) is no holds, not an error. Not scheduled by this repo: put it in
 * cron beside the backup (docs/backups.md) before the flag goes on, or nothing
 * is ever deleted at 90 days.
 */
import { Query, Users } from "node-appwrite";
import { ID } from "node-appwrite";
import { serverAppwriteConfig } from "../appwrite/env";
import { createServerClient } from "../appwrite/server-client";
import { adminHealthSyncStore } from "../appwrite/documents/health-sync-admin";
import { HOLD_DAYS, pruneHeldHealth, type HealthPruneStore } from "../appwrite/documents/health-prune";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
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
const ids = only ? [only] : await allUserIds();
let failed = 0;
for (const id of ids) {
  try {
    let result = await pruneHeldHealth(store, id, { now: new Date(), dryRun: !yes, budget: 500 });
    for (let pass = 0; yes && pass < 20 && !result.complete && !result.refused && result.failures === 0; pass += 1) {
      result = await pruneHeldHealth(store, id, { now: new Date(), budget: 500 });
    }
    if (result.holds + result.bodyweight + result.files + result.failures === 0) continue;
    const verb = yes ? "deleted" : "would delete";
    console.log(
      `  ${id}: ${verb} ${result.holds} hold(s), ${result.bodyweight} weigh-in(s), ${result.files} file(s); ` +
        `${result.dueAt ? `withdrawal's ${HOLD_DAYS} days end ${result.dueAt}` : "no withdrawal row"}` +
        `${result.failures > 0 ? `; ${result.failures} failure(s)` : ""}${result.complete || !yes ? "" : " (not complete)"}`,
    );
    if (yes && !result.complete) failed += 1;
  } catch (error) {
    failed += 1;
    console.error(`  ${id}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
console.log(yes ? `\nDone. ${failed} athlete(s) need another run or a look.` : "\nNothing deleted. Re-run with --yes to apply.");
process.exit(failed > 0 ? 1 : 0);
