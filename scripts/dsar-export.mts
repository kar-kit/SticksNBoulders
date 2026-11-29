/**
 * Answers an access or portability request (UK GDPR Art. 15 and 20) for one
 * account. Read-only against the instance.
 *
 *   npm run dsar:export -- <userId>                 # ./dsar-<userId>-<UTC stamp>/
 *   npm run dsar:export -- <userId> --out <dir>     # somewhere else (must not exist)
 *
 * The folder is mode 700 and holds personal data: send it, then delete it.
 * What goes in it and why: scripts/dsar/export.ts. The procedure around it,
 * including the ID check that has to come first: docs/dsar-runbook.md.
 */
import { resolve } from "node:path";
import { createServerClient } from "../appwrite/server-client";
import { serverAppwriteConfig } from "../appwrite/env";
import { dedupeSdkWarnings } from "../appwrite/dedupe-sdk-warning";
import { parseExportArgs } from "./dsar/args";
import { appwriteDsarStore } from "./dsar/appwrite-store";
import { defaultExportDir, writeExport } from "./dsar/export";
import { DSAR_LOG_ENV, appendLogLine, subjectHash } from "./dsar/oplog";
import type { DsarReader } from "./dsar/store";

dedupeSdkWarnings();

const parsed = parseExportArgs(process.argv.slice(2));
if (!parsed.ok) {
  console.error(parsed.error);
  console.error("Usage: npm run dsar:export -- <userId> [--out <dir>]");
  process.exit(1);
}
const { userId, out } = parsed.value;
const logPath = process.env[DSAR_LOG_ENV];

const config = serverAppwriteConfig();
// Typed as the reader alone: this script has no way to call a mutation.
const reader: DsarReader = appwriteDsarStore(createServerClient(config), config);

const now = new Date();
const dir = resolve(out ?? defaultExportDir(userId, now));
console.log(`Exporting from ${config.endpoint}, project ${config.projectId}`);

const result = await writeExport(reader, userId, { outDir: dir, now: () => now });

if (!result.accountFound) console.log("  note: no account has this id; exported whatever rows still name it.");
for (const [table, n] of Object.entries(result.rows)) {
  if (n > 0) console.log(`  table    ${table.padEnd(22)} ${n} row(s)`);
}
const total = Object.values(result.rows).reduce((a, b) => a + b, 0);
console.log(`  rows     ${total} in all, ${result.authoredByOthers} written by someone else (flagged in the file)`);
console.log(`  csv      ${result.csv.sets} set(s) across ${result.csv.sessions} session(s)` +
  (result.csv.skipped > 0 ? `, ${result.csv.skipped} unreadable row(s) skipped` : ""));
const f = result.files;
console.log(`  files    ${f.copied} copied` +
  (f.incomplete ? `, ${f.incomplete} unfinished upload(s) listed` : "") +
  (f.vanished ? `, ${f.vanished} deleted mid-export` : "") +
  (f.short ? `, ${f.short} came back short (NOT included; re-run)` : "") +
  (f.missing ? `, ${f.missing} pointed at but absent` : "") +
  (f.foreign ? `, ${f.foreign} also stamped to someone else (ids only)` : ""));
console.log(`\nWrote ${dir}/ (mode 700). Review it, send it, then delete it.`);

if (logPath) {
  await appendLogLine(
    logPath,
    {
      at: now.toISOString(),
      action: "export",
      subject: subjectHash(userId),
      outcome: f.short > 0 ? "partial" : "complete",
      counts: { rows: total, authoredByOthers: result.authoredByOthers, files: f.copied, csvSets: result.csv.sets },
      flags: [],
      errors: f.short,
    },
    userId,
  );
  console.log(`Logged to ${DSAR_LOG_ENV}.`);
} else {
  console.log(`note: ${DSAR_LOG_ENV} is not set, so this export is not in the operator log.`);
}
process.exit(f.short > 0 ? 1 : 0);
