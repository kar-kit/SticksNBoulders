/**
 * Answers an erasure request (UK GDPR Art. 17) for one account.
 *
 *   npm run dsar:delete -- <userId>                                # dry run: prints, changes nothing
 *   npm run dsar:delete -- <userId> --yes --confirm-id <userId>    # erases
 *   ... --coach-ok                                                 # also when they coach linked athletes
 *
 * Dry run by default. `--yes` needs the id typed a second time, and refuses an
 * account that coaches linked athletes unless `--coach-ok` is given too. Safe
 * to re-run after any failure: it re-reads the instance and finishes the job.
 * Every `--yes` run appends one line to the file named by SNB_DSAR_LOG (no
 * raw id, no email), and refuses to start without it.
 *
 * What happens to each table and why, and the order: scripts/dsar/scope.ts,
 * scripts/dsar/erase.ts and docs/dsar-runbook.md.
 */
import { createServerClient } from "../appwrite/server-client";
import { serverAppwriteConfig } from "../appwrite/env";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
import { parseDeleteArgs } from "./dsar/args";
import { appwriteDsarStore } from "./dsar/appwrite-store";
import { applyErasure, nothingLeft, planErasure, refusal, summarise, type ApplyResult } from "./dsar/erase";
import { DSAR_LOG_ENV, appendLogLine, subjectHash } from "./dsar/oplog";

dedupeSdkWarnings();

const ANONYMISE_NOTE: Record<string, string> = {
  programs: "becomes the coach's template, notes cleared",
  program_blocks: "template, notes cleared",
  program_weeks: "template, notes cleared",
  program_days: "template, notes and date cleared",
  prescriptions: "template, notes cleared",
  reference_maxes: "another athlete's max; recorder overwritten with the placeholder",
  consents: "kept as evidence, id hashed, permissions emptied",
  access_codes: "Joey's record of who he let in; the person is replaced with the placeholder, a claimant's label cleared",
};

const parsed = parseDeleteArgs(process.argv.slice(2));
if (!parsed.ok) {
  console.error(parsed.error);
  console.error("Usage: npm run dsar:delete -- <userId> [--yes --confirm-id <userId>] [--coach-ok]");
  process.exit(1);
}
const { userId, yes, coachOk } = parsed.value;
const logPath = process.env[DSAR_LOG_ENV];
if (yes && !logPath) {
  console.error(`--yes needs ${DSAR_LOG_ENV} set to the operator log file, so the erasure is on record. Nothing was done.`);
  process.exit(1);
}

const config = serverAppwriteConfig();
const store = appwriteDsarStore(createServerClient(config), config);
console.log(`${yes ? "ERASING" : "Dry run against"} ${config.endpoint}, project ${config.projectId}\n`);

const plan = await planErasure(store, userId);
const summary = summarise(plan);

console.log(`  account  ${plan.accountExists ? "exists" : "not found (already deleted, or never existed)"}`);
for (const [table, n] of Object.entries(summary.tables)) {
  const parts = [
    n.delete ? `${n.delete} delete` : "",
    n.anonymise ? `${n.anonymise} anonymise (${ANONYMISE_NOTE[table] ?? "kept, person removed"})` : "",
    n.retain ? `${n.retain} retain` : "",
  ].filter(Boolean);
  console.log(`  table    ${table.padEnd(22)} ${parts.join(", ")}`);
}
for (const [bucket, n] of Object.entries(summary.buckets)) console.log(`  bucket   ${bucket.padEnd(22)} ${n} delete`);
console.log(`  teams    ${summary.memberships} membership(s) removed first; circle ${plan.circleExists ? "deleted last" : "absent"}`);
if (plan.foreignFiles.length > 0) {
  console.log(`  files    ${plan.foreignFiles.length} pointed at but stamped to someone else too: left alone`);
}
if (plan.exerciseReferences > 0) {
  console.log(
    `  note     ${plan.exerciseReferences} set(s)/line(s) of other people use one of their custom exercises; ` +
      `those will show no exercise name`,
  );
}
if (plan.coachedAthletes.length > 0) {
  console.log(`\n  Coaches ${plan.coachedAthletes.length} linked athlete(s):`);
  for (const a of plan.coachedAthletes) console.log(`    ${a.name ?? "(no name)"}  ${a.athleteId}`);
}

if (!plan.accountExists && nothingLeft(plan) && !plan.circleExists) {
  console.log("\nNothing to erase.");
  if (yes && logPath) {
    await appendLogLine(
      logPath,
      { at: new Date().toISOString(), action: "delete", subject: subjectHash(userId), outcome: "nothing-to-do", counts: {}, flags: coachOk ? ["coach-ok"] : [], errors: 0 },
      userId,
    );
  }
  process.exit(0);
}

const refused = refusal(plan, { yes, coachOk });
if (!yes) {
  console.log("\nDry run. Nothing was changed.");
  if (refused) console.log(`--yes would refuse: ${refused}`);
  process.exit(0);
}
if (refused) {
  console.error(`\nRefused. ${refused}`);
  process.exit(2);
}

console.log("\nErasing...");
const result: ApplyResult = await applyErasure(store, plan);
const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);

for (const [table, n] of Object.entries(result.rowsDeleted)) console.log(`  deleted     ${table.padEnd(22)} ${n}`);
for (const [table, n] of Object.entries(result.rowsAnonymised)) console.log(`  anonymised  ${table.padEnd(22)} ${n}`);
for (const [bucket, n] of Object.entries(result.filesDeleted)) console.log(`  deleted     ${bucket.padEnd(22)} ${n} file(s)`);
console.log(`  memberships ${result.membershipsRemoved} removed`);
console.log(`  circle      ${result.circleRemoved ? "deleted" : "not deleted (absent, or the run stopped first)"}`);
console.log(`  account     ${result.accountRemoved ? "deleted" : "not deleted (absent, or the run stopped first)"}`);
for (const error of result.errors) console.error(`  ERROR ${error}`);

const complete = result.stoppedAt === "done";
await appendLogLine(
  logPath as string,
  {
    at: new Date().toISOString(),
    action: "delete",
    subject: subjectHash(userId),
    outcome: complete ? "complete" : "partial",
    counts: {
      rowsDeleted: sum(result.rowsDeleted),
      rowsAnonymised: sum(result.rowsAnonymised),
      rowsRetained: result.rowsRetained,
      filesDeleted: sum(result.filesDeleted),
      membershipsRemoved: result.membershipsRemoved,
      coachedAthletes: plan.coachedAthletes.length,
      circleRemoved: result.circleRemoved,
      accountRemoved: result.accountRemoved,
    },
    flags: coachOk ? ["coach-ok"] : [],
    errors: result.errors.length,
  },
  userId,
);

if (!complete) {
  console.error(`\nStopped at "${result.stoppedAt}". Nothing after that point ran. Fix the error above and re-run the same command.`);
  process.exit(1);
}
if (plan.coachedAthletes.length > 0) {
  console.log("\nTell each athlete listed above that their coach's account is closed: the programs, comments and");
  console.log("reviews it wrote for them are gone, and their own training is untouched (docs/dsar-runbook.md).");
}
console.log("\nErased. Now run `npm run appwrite:backup` and check it passes its own validation (runbook step 6).");
