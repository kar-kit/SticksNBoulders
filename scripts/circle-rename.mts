/**
 * Renames circle teams whose name carries an email address.
 *
 *   npm run circles:rename              # plans, reads only, writes nothing
 *   npm run circles:rename -- --yes     # renames
 *
 * A linked coach is a member of the athlete's circle and can read its name.
 * Circles created before this branch were named after the athlete, or their
 * email address when unnamed. New ones are named from the athlete id alone;
 * this fixes the old ones. Safe to re-run.
 *
 * The logic, and why it is safe to re-run, is in scripts/circle-rename-plan.ts.
 * docs/permission-audit.md, "Circle team names".
 */
import { Query, Teams } from "node-appwrite";
import { createServerClient } from "../appwrite/server-client";
import { serverAppwriteConfig } from "../appwrite/env";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
import { applyCircleRenames, planCircleRenames, type CircleRenameClient } from "./circle-rename-plan";

dedupeSdkWarnings();

const confirmed = process.argv.includes("--yes");

const config = serverAppwriteConfig();
const teams = new Teams(createServerClient(config));

console.log(`${confirmed ? "Renaming circles on" : "Dry run: planning circle renames on"} ${config.endpoint}`);
console.log(`  project ${config.projectId}\n`);

const client: CircleRenameClient = {
  async listTeams(cursor, limit) {
    const queries = [Query.orderAsc("$id"), Query.limit(limit)];
    if (cursor) queries.push(Query.cursorAfter(cursor));
    const page = await teams.list({ queries });
    return page.teams.map((team) => ({ $id: team.$id, name: team.name }));
  },
  async getTeam(teamId) {
    const team = await teams.get({ teamId });
    return { $id: team.$id, name: team.name };
  },
  updateName: (teamId, name) => teams.updateName({ teamId, name }),
};

const plans = await planCircleRenames(client);
// Ids only. The old names are the email addresses this exists to remove.
console.log(`${plans.length} circle(s) whose name carries an email`);
for (const plan of plans) console.log(`  ${plan.teamId} -> ${plan.to}`);

if (plans.length === 0) {
  console.log("Nothing to do.");
} else if (!confirmed) {
  console.log("\nNothing written. Re-run with -- --yes to apply.");
} else {
  const result = await applyCircleRenames(plans, client, (line) => console.log(line));
  console.log(`\n${result.renamed} renamed, ${result.changed} changed meanwhile, ${result.failed} failed.`);
  if (result.failed > 0) process.exitCode = 1;
}
