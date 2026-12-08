/**
 * Replays a dump into an instance.
 *
 *   npm run appwrite:restore -- .appwrite-backup/2026-09-14T03-00-00-000Z
 *   npm run appwrite:restore -- <dir> --yes
 *
 * Plans by default and writes nothing, the same contract as appwrite:reset.
 *
 * A dump's clips are read from `files/` beside the dump directory, and every
 * one is checked against the hash the dump recorded before anything is
 * written -- in the plan too, so a bad copy is found before `--yes`, not
 * during it.
 *
 * Run npm run appwrite:setup first: this restores rows, not the schema. The
 * schema is code and belongs to the setup script; a dump that also carried
 * table definitions would give the two a chance to disagree.
 */
import { resolve } from "node:path";
import { Functions, Query, TablesDB, Teams, Users } from "node-appwrite";
import { createServerClient } from "../appwrite/server-client";
import { serverAppwriteConfig } from "../appwrite/env";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
import { fileStoreFor, readBackup, verifyBlobs } from "../appwrite/backup/files";
import { describeRestore, restoreBackup, validateBackup } from "../appwrite/backup/restore";
import { restoreGateVerdict, type GateState } from "../appwrite/backup/restore-gate";
import { appwriteTarget, keepDatesFrom, RESTORE_KEEP_DATES } from "./backup-driver";

dedupeSdkWarnings();

const args = process.argv.slice(2);
const confirmed = args.includes("--yes");
const dir = args.find((a) => !a.startsWith("--"));

if (!dir) {
  console.error("Usage: npm run appwrite:restore -- <backup-dir> [--yes]");
  process.exit(1);
}

const config = serverAppwriteConfig();
const backup = await readBackup(dir);

console.log(`${confirmed ? "Restoring" : "Planning restore of"} ${dir}`);
console.log(`  taken ${backup.manifest.takenAt} from ${backup.manifest.endpoint}`);
console.log(`  into  ${config.endpoint}, project ${config.projectId}\n`);

if (backup.manifest.projectId !== config.projectId) {
  // Not fatal: restoring into a fresh project is a legitimate migration, and
  // is how this dump reaches Cloud in January. Worth saying out loud, though.
  console.log(`  note: this dump came from project ${backup.manifest.projectId}\n`);
}

console.log(describeRestore(backup).join("\n"));

const fileStore = fileStoreFor(resolve(dir));
const problems = validateBackup(backup);
if (backup.files.length > 0 && !problems.some((p) => p.severity === "blocking")) {
  console.log(`\nChecking ${backup.files.length} clip(s) in ${fileStore} against the dump's hashes...`);
  for (const message of await verifyBlobs(fileStore, backup.files)) {
    problems.push({ severity: "blocking", message });
  }
}
if (problems.length > 0) {
  console.log("");
  for (const problem of problems) {
    console.log(`  ${problem.severity === "blocking" ? "BLOCKING" : "warning "}  ${problem.message}`);
  }
}
if (problems.some((p) => p.severity === "blocking")) {
  console.error("\nThis backup cannot be restored. Nothing was written.");
  process.exit(1);
}

// Round-2 finding 5: a restore fires a create event for every row and file, and
// the validate-row Function with its health gate on can delete a withdrawn
// athlete's weigh-ins, replies and clips on those. Refuse unless it is off.
async function gateState(): Promise<GateState> {
  try {
    const { variables } = await new Functions(createServerClient(config)).listVariables({
      functionId: "validate-row",
      queries: [Query.limit(100)],
    });
    const value = variables.find((v) => v.key === "HEALTH_CONSENT_GATE")?.value;
    return value === "on" ? "on" : value === "off" ? "off" : "unset";
  } catch (error) {
    // The Function is not deployed: there is no gate.
    return (error as { code?: unknown } | null)?.code === 404 ? "unset" : "unknown";
  }
}
const gate = restoreGateVerdict(await gateState(), process.env);
console.log(`\n  health gate: ${gate.message}`);
if (!gate.allow) {
  if (confirmed) {
    console.error("\nRefusing to restore. Nothing was written.");
    process.exit(1);
  }
  console.log("  (this plan writes nothing; --yes would refuse)");
}

console.log(
  keepDatesFrom(process.env)
    ? `  dates: ${RESTORE_KEEP_DATES}=yes, so each row is sent with its dumped $createdAt and $updatedAt ([Unverified] that the server accepts them; npm run e2e:backup on the scratch project settles it)`
    : `  dates: rows are restored with new dates (set ${RESTORE_KEEP_DATES}=yes to send the dumped ones once e2e:backup has shown the server accepts them)`,
);

if (!confirmed) {
  console.log("\nNothing written. Re-run with --yes to apply.");
  console.log("Run npm run appwrite:setup first if the schema is not already there.");
  process.exit(0);
}

console.log("");
const client = createServerClient(config);
const target = appwriteTarget(new TablesDB(client), new Users(client), new Teams(client), {
  databaseId: config.databaseId,
  upload: { endpoint: config.endpoint, projectId: config.projectId, apiKey: config.apiKey },
  fileStore,
  keepDates: keepDatesFrom(process.env),
});

const report = await restoreBackup(target, backup, (step) => console.log(`  ${step}`));

console.log("");
const line = (label: string, t: { created: number; existed: number }) =>
  console.log(`  ${label.padEnd(22)} ${t.created} created, ${t.existed} already there`);
line("users", report.users);
line("teams", report.teams);
line("memberships", report.memberships);
line("files", report.files);
for (const [table, counts] of Object.entries(report.rows)) line(table, counts);

console.log("\nDone. Restored accounts have no password: their owners sign in");
console.log("through password reset or their OAuth provider. See docs/backups.md.");
