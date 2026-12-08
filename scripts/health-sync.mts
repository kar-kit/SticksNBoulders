/**
 * Brings every athlete's stored health data in line with their consent
 * (docs/health-consent-gate.md): the operator's one-shot for the day
 * NEXT_PUBLIC_CONSENT_FLOW goes on.
 *
 *   npm run health:sync                       # dry run: counts, writes nothing
 *   npm run health:sync -- --yes              # does it
 *   npm run health:sync -- --user <userId>    # one athlete (dry run unless --yes)
 *
 * Why it exists. Accounts that predate the gate have bodyweight, notes and
 * video stored with no consent record, and the app only moves them out of the
 * coach's view when that athlete next opens it online. This does it for
 * everyone at once, so the day the flag goes on is not the day each athlete
 * happens to open the app. It hides, and never deletes: weigh-ins lose the
 * circle's read, notes and clip pointers move into `health_holds`, clips lose
 * the circle's read. An athlete who holds the consent is left alone, and one
 * who has since granted it gets anything held brought back.
 *
 * WRITES TO THE LIVE INSTANCE WITH --yes. Run it through the ops wrapper (the
 * admin-access log) and take a fresh backup first (`npm run appwrite:backup`).
 * Never run with --yes before schema v30 is applied: the hold table must exist.
 * A dry run is read-only and safe against v29, though it will fail to list
 * `health_holds` for an athlete that has none (reported, not fatal).
 */
import { Query, Users } from "node-appwrite";
import { ID } from "node-appwrite";
import { serverAppwriteConfig } from "../appwrite/env";
import { createServerClient } from "../appwrite/server-client";
import { adminHealthSyncStore } from "../appwrite/documents/health-sync-admin";
import { planHealthSync, syncHealthVisibility } from "../appwrite/documents/health-sync";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";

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
const store = adminHealthSyncStore(client, config, { newId: () => ID.unique(), now: () => new Date() });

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

console.log(`${yes ? "Syncing" : "Dry run:"} health data visibility on ${config.endpoint}`);
const ids = only ? [only] : await allUserIds();
let failed = 0;
for (const id of ids) {
  try {
    if (!yes) {
      const plan = await planHealthSync(store, id);
      if (plan.bodyweight + plan.comments + plan.rows + plan.orphanHolds + plan.files === 0) continue;
      console.log(`  ${id}: consent ${plan.consentHeld ? "held" : "not held"}; ${plan.bodyweight} weigh-in(s), ${plan.comments} reply(ies), ${plan.rows} row(s) with a note or clip, ${plan.files} file(s), ${plan.orphanHolds} orphan hold(s)`);
      continue;
    }
    let result = await syncHealthVisibility(store, id, { budget: 500 });
    for (let pass = 0; pass < 20 && !result.complete && result.failures === 0; pass += 1) {
      result = await syncHealthVisibility(store, id, { budget: 500 });
    }
    if (result.bodyweight + result.comments + result.holds + result.orphans + result.kept + result.failures === 0) continue;
    console.log(`  ${id}: ${result.direction}; ${result.bodyweight} weigh-in(s), ${result.comments} reply(ies), ${result.holds} row(s), ${result.files} file(s), ${result.orphans} orphan(s), ${result.kept} kept for review, ${result.failures} failure(s)${result.complete ? "" : " (not complete)"}`);
    if (!result.complete) failed += 1;
  } catch (error) {
    failed += 1;
    console.error(`  ${id}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
console.log(yes ? `\nDone. ${failed} athlete(s) need another run or a look.` : "\nNothing written. Re-run with --yes to apply.");
process.exit(failed > 0 ? 1 : 0);
